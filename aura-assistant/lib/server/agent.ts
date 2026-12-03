import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import {
  addMemory, appendHistory, deleteMemory, getHistory, listMemories, searchMemories, updateMemory, type Memory,
} from "./store";
import { nextTrains, type DayType, type Direction } from "./transit/daegu-subway";
import { findStops, getArrivals } from "./transit/daegu-bus";
import { planMetroTrip } from "./transit/daegu-route";
import { resolvePoint, searchRoutes, describeLeg } from "./transit/odsay";
import { viewFromCandidates, viewFromMetro, narrate } from "./route-view";
import type { RouteView } from "../route-view";
import { addEvent, findRoute, getAll, saveRoute, setProfile } from "./plans/store";
import { normalizeLegs } from "./plans/legs";
import { planSummary, legLabel } from "./plans/planner";

/**
 * AURA 에이전트 루프.
 *  1) 시스템 프롬프트(성격 + 현재 시각 + 기억 목록) + 최근 대화 + 새 메시지를 Claude에 보낸다
 *  2) Claude가 도구를 요청하면(stop_reason = tool_use) 실행하고 결과를 돌려준다 → 반복
 *  3) 최종 텍스트를 답변으로, 실행한 도구를 steps 로 반환한다
 */
export type AgentStep = { tool: string; summary: string };
/** 화면이 함께 보내는 현재 상황 (위치 권한을 허용했을 때만) */
export type AgentContext = { location?: { lat: number; lng: number; accuracy?: number; label?: string | null } };
const HERE_RE = /^(현재\s*위치|지금\s*위치|내\s*위치|여기|지금\s*여기|이\s*근처|현위치)$/;

export type AgentReply = { reply: string; steps: AgentStep[]; suggestions?: string[]; view?: RouteView };

const MODEL = process.env.AURA_MODEL || "claude-haiku-5-5";
const MAX_TOKENS = Number(process.env.AURA_MAX_TOKENS || 1024);
const MAX_TOOL_ROUNDS = 6;

let client: Anthropic | null = null;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  client ??= new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
    baseURL: process.env.ANTHROPIC_BASE_URL || undefined, // 테스트용 가짜 서버
  });
  return client;
}
export const agentConfigured = () => !!process.env.ANTHROPIC_API_KEY;

/* ---------------- 도구 정의 ---------------- */
const CATEGORIES = ["profile", "preference", "project", "schedule", "person", "etc"];

const TOOLS: Anthropic.Tool[] = [
  {
    name: "save_memory",
    description:
      "사용자에 대해 앞으로도 계속 유효한 정보를 장기 기억에 저장한다. 예: 이름·직업, 선호(말투·형식), 진행 중인 프로젝트, 마감일·일정, 자주 언급하는 사람. " +
      "한 번만 쓰고 끝날 정보나 이미 기억에 있는 내용은 저장하지 않는다. 비밀번호·카드번호·주민번호 같은 민감 정보는 절대 저장하지 않는다. " +
      "content는 '~함', '~임'처럼 짧은 한 문장으로.",
    input_schema: {
      type: "object",
      properties: {
        content: { type: "string", description: "저장할 사실 한 문장" },
        category: { type: "string", enum: CATEGORIES },
      },
      required: ["content", "category"],
    },
  },
  {
    name: "update_memory",
    description: "기존 기억의 내용이 바뀌었을 때 고친다 (예: 마감일 변경, 프로젝트 상태 변경). id는 시스템 프롬프트의 기억 목록에 있다.",
    input_schema: {
      type: "object",
      properties: { id: { type: "string" }, content: { type: "string" } },
      required: ["id", "content"],
    },
  },
  {
    name: "delete_memory",
    description: "사용자가 잊으라고 하거나 더 이상 사실이 아닌 기억을 지운다.",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "get_subway_times",
    description:
      "대구 도시철도 역의 다음 열차 시각과 행선지, 행선지별 막차를 조회한다. 1·2·3호선 전체 열차 시각표가 내장되어 있어 항상 답할 수 있다. " +
      "환승역(반월당·명덕·청라언덕)은 두 호선을 다 돌려준다. 실시간 위치가 아니라 시각표 기준이다. '막차 몇 시야?' 질문에도 쓴다. " +
      "사용자가 '집 앞 역', '회사 가는 지하철'처럼 말하면 기억에 저장된 역·호선·방향을 사용한다. 역을 모르면 먼저 물어본다. " +
      "호선을 모르면 비워 두면 1~3호선을 모두 찾고, 방향을 모르면 비워 두면 양방향을 모두 돌려준다.",
    input_schema: {
      type: "object",
      properties: {
        station: { type: "string", description: "역 이름 (예: 반월당, 동대구, 설화명곡). '역'은 붙여도 됨" },
        line: { type: "integer", enum: [1, 2, 3], description: "호선 (모르면 생략)" },
        direction: { type: "string", enum: ["UP", "DOWN"], description: "UP=상행, DOWN=하행. 1호선 DOWN=안심·하양/UP=설화명곡, 2호선 DOWN=영남대/UP=문양, 3호선 DOWN=용지/UP=칠곡경대병원 (모르면 생략)" },
        day_type: { type: "string", enum: ["WEEKDAY", "SAT", "HOLIDAY"], description: "공휴일이면 HOLIDAY로 지정. 생략하면 오늘 요일로 자동" },
        count: { type: "integer", description: "방향별로 보여줄 열차 수 (기본 3)" },
      },
      required: ["station"],
    },
  },
  {
    name: "plan_subway_trip",
    description:
      "대구 지하철 1·2·3호선 출발역 → 도착역 경로를 계산한다: 탈 방향(상행/하행)을 자동으로 정하고, 다른 호선이면 환승역(반월당·명덕·청라언덕)에서 갈아타는 열차까지 이어서, " +
      "도착역까지 실제로 가는 열차만 골라 출발 시각과 시각표상 도착 시각, 도착역까지 가는 막차를 돌려준다. 중간에 끝나는 열차는 타면 안 된다고 표시해 준다. " +
      "지하철만 쓰는 경로다(버스 모름). 사용자가 '지하철로', '몇 호선'처럼 지하철을 콕 집어 물었거나, 출발과 도착이 둘 다 역이고 지하철 시각이 궁금할 때만 쓴다. " +
      "일반적인 '○○ 가는 길', '어떻게 가', '여기서 ○○역 가려면'은 버스도 함께 보는 search_route를 먼저 쓴다(도착지가 역이어도). 역 별칭(경북대입구=신천, 큰고개=동구청, 신남=청라언덕 등)도 인식한다.",
    input_schema: {
      type: "object",
      properties: {
        from: { type: "string", description: "출발역 (예: 설화명곡, 집 앞 역)" },
        to: { type: "string", description: "도착역 (예: 동대구역, 경북대입구)" },
        day_type: { type: "string", enum: ["WEEKDAY", "SAT", "HOLIDAY"], description: "공휴일이면 HOLIDAY (생략하면 오늘 요일)" },
      },
      required: ["from", "to"],
    },
  },
  {
    name: "find_bus_stop",
    description:
      "대구 버스 정류장을 이름으로 찾아 정류소 ID(bsId) 후보를 돌려준다. 같은 이름이 길 양쪽에 있는 경우가 많으니 후보가 여럿이면 사용자에게 방면을 확인한다.",
    input_schema: { type: "object", properties: { name: { type: "string", description: "정류장 이름 (예: 반월당, 경북대정문앞)" } }, required: ["name"] },
  },
  {
    name: "get_bus_arrivals",
    description:
      "대구 시내버스의 실시간 도착 예정 정보를 정류소 ID(bsId)로 조회한다. 사용자가 '집 앞 정류장'처럼 말하면 기억에 저장된 bsId를 쓴다. " +
      "bsId를 모르면 먼저 find_bus_stop으로 찾는다. 특정 버스만 궁금하면 route_no에 노선 번호(예: 937)를 넣는다.",
    input_schema: {
      type: "object",
      properties: {
        bs_id: { type: "string", description: "정류소 ID (find_bus_stop 결과의 bsId)" },
        route_no: { type: "string", description: "노선 번호 (예: 937, 선택)" },
      },
      required: ["bs_id"],
    },
  },
  {
    name: "save_route",
    description:
      "자주 가는 경로를 구간별로 등록한다(같은 이름이면 덮어씀). 구간 종류: walk(도보 minutes, to), bus(stop_name 또는 bs_id, route_no, alight, ride_minutes), " +
      "subway(from, to, line은 생략 가능 — 역 이름으로 자동 판단). 다른 호선으로 갈아타면 환승역(반월당·명덕·청라언덕)에서 subway 구간을 둘로 나눈다. 사용자가 말한 순서대로 넣고, 모르는 값(걷는 시간, 버스 탑승 시간 등)은 지어내지 말고 물어본다. " +
      "정류장 이름이 겹친다는 오류가 오면 후보를 보여 주고 어느 쪽인지 확인한 뒤 bs_id로 다시 저장한다.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "경로 이름 (예: 출근, 학원)" },
        from: { type: "string", description: "출발 장소 (기본: 집)" },
        legs: {
          type: "array",
          items: {
            type: "object",
            properties: {
              type: { type: "string", enum: ["walk", "bus", "subway"] },
              minutes: { type: "number" }, to: { type: "string" },
              stop_name: { type: "string" }, bs_id: { type: "string" }, route_no: { type: "string" },
              alight: { type: "string" }, ride_minutes: { type: "number" },
              line: { type: "integer", enum: [1, 2, 3] }, from: { type: "string" },
            },
            required: ["type"],
          },
        },
      },
      required: ["name", "legs"],
    },
  },
  {
    name: "add_event",
    description:
      "일정을 등록하고 기상·준비·출발 시각을 거꾸로 계산해 돌려준다. 날짜는 현재 시각 기준으로 YYYY-MM-DD로 바꿔서 넣는다('내일'이면 내일 날짜). " +
      "경로는 등록된 경로 이름. 경로가 없으면 먼저 save_route로 만들자고 안내한다.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string" }, date: { type: "string", description: "YYYY-MM-DD" },
        arrive_by: { type: "string", description: "HH:MM (24시간)" }, route: { type: "string", description: "경로 이름" },
        prep_minutes: { type: "integer", description: "이번 일정만 준비 시간 (선택)" },
        holiday: { type: "boolean", description: "공휴일이면 true" },
      },
      required: ["title", "date", "arrive_by", "route"],
    },
  },
  {
    name: "list_events",
    description: "등록된 일정과 각 일정의 기상·출발·도착 시각, 등록된 경로 목록을 돌려준다. '내일 몇 시에 일어나?', '오늘 일정' 같은 질문에 쓴다.",
    input_schema: { type: "object", properties: { date: { type: "string", description: "특정 날짜만 (YYYY-MM-DD, 선택)" } } },
  },
  {
    name: "set_routine",
    description: "기본 준비 시간, 도착 여유, 정류장 대기, 승강장 여유(분)를 바꾼다.",
    input_schema: {
      type: "object",
      properties: { prep_minutes: { type: "integer" }, early_minutes: { type: "integer" }, bus_wait_minutes: { type: "integer" }, platform_minutes: { type: "integer" } },
    },
  },
  {
    name: "search_route",
    description:
      "출발지 → 도착지 대중교통 경로(버스·지하철·도보)를 찾아 후보 몇 개를 돌려준다(ODsay). 길을 묻는 질문의 기본 도구: " +
      "'○○ 가는 길', '어떻게 가', '여기서 반월당역 가려면', '회사 가는 길 찾아 줘' 등 — 도착지가 지하철역이어도 버스가 더 빠를 수 있으니 이것을 쓴다. " +
      "출발·도착은 저장한 장소 이름(집 등), 버스 정류장 이름, 지하철역 이름, '현재 위치'. 화면에 경로 카드가 뜬다. " +
      "하루 사용 횟수가 정해져 있으니 같은 질문을 반복해서 부르지 말 것. 실시간 도착(몇 분 후)은 get_bus_arrivals·get_subway_times로 한다. " +
      "후보를 짧게 말해 주고, 사용자가 고르면 결과에 있는 legs JSON을 그대로 save_route에 넣어 저장한다.",
    input_schema: {
      type: "object",
      properties: {
        from: { type: "string", description: "출발 (예: 집, 경북대정문, 반월당역, 현재 위치). 생략하면 현재 위치(없으면 집)" },
        to: { type: "string", description: "도착 (예: 계명대, 회사, 범어역)" },
      },
      required: ["from", "to"],
    },
  },
  {
    name: "search_memory",
    description: "기억 목록이 길어서 시스템 프롬프트에 다 안 보일 때, 키워드로 기억을 찾는다.",
    input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
];

type ToolInput = {
  content?: string; category?: string; id?: string; query?: string;
  station?: string; line?: number; direction?: Direction; day_type?: DayType; count?: number;
  name?: string; bs_id?: string; route_no?: string; from?: string; to?: string;
  legs?: Record<string, unknown>[]; title?: string; date?: string; arrive_by?: string; route?: string;
  prep_minutes?: number; holiday?: boolean; early_minutes?: number; bus_wait_minutes?: number; platform_minutes?: number;
};

export async function runTool(name: string, input: ToolInput, ctx: AgentContext = {}): Promise<{ result: string; step: AgentStep; view?: RouteView }> {
  const loc = ctx.location;
  const here = (v?: string) => (loc && v && HERE_RE.test(v.trim()) ? { lat: loc.lat, lng: loc.lng, label: "현재 위치" } : undefined);
  switch (name) {
    case "save_memory": {
      if (!input.content) return { result: "content가 비어 있음", step: { tool: name, summary: "실패: 내용 없음" } };
      const cat = CATEGORIES.includes(input.category ?? "") ? input.category! : "etc";
      const m = await addMemory(input.content, cat);
      return { result: `저장됨 (id=${m.id})`, step: { tool: name, summary: `기억함 · ${m.content}` } };
    }
    case "update_memory": {
      const m = input.id && input.content ? await updateMemory(input.id, input.content) : null;
      return m
        ? { result: `수정됨 (id=${m.id})`, step: { tool: name, summary: `기억 수정 · ${m.content}` } }
        : { result: "해당 id의 기억이 없음", step: { tool: name, summary: "실패: 기억을 찾지 못함" } };
    }
    case "delete_memory": {
      const m = input.id ? await deleteMemory(input.id) : null;
      return m
        ? { result: `삭제됨 (id=${m.id})`, step: { tool: name, summary: `잊음 · ${m.content}` } }
        : { result: "해당 id의 기억이 없음", step: { tool: name, summary: "실패: 기억을 찾지 못함" } };
    }
    case "search_memory": {
      const found = await searchMemories(input.query ?? "");
      return {
        result: found.length ? found.map(fmtMemory).join("\n") : "일치하는 기억 없음",
        step: { tool: name, summary: `기억 검색 · "${input.query}" ${found.length}건` },
      };
    }
    case "get_subway_times": {
      if (!input.station) return { result: "station이 비어 있음", step: { tool: name, summary: "실패: 역 이름 없음" } };
      const r = await nextTrains({
        station: input.station, line: input.line, direction: input.direction, dayType: input.day_type, count: input.count,
      });
      return {
        result: r.text,
        step: { tool: name, summary: r.found ? `지하철 시간표 · ${input.station}${input.line ? ` ${input.line}호선` : ""}` : `지하철 시간표 · "${input.station}" 못 찾음` },
      };
    }
    case "plan_subway_trip": {
      const r = await planMetroTrip(input.from ?? "", input.to ?? "", { dayType: input.day_type });
      // 오늘 기준 질문이면 화면에 경로 카드도 띄운다 (다른 요일을 물었으면 카드 없이 글로만)
      const view = r.ok && !input.day_type ? await viewFromMetro(input.from ?? "", input.to ?? "").catch(() => null) : null;
      return {
        result: view ? `${r.text}\n\n${narrate(view)}` : r.text,
        step: { tool: name, summary: `지하철 경로 · ${input.from} → ${input.to}${r.ok ? "" : " (계산 못 함)"}` },
        view: view ?? undefined,
      };
    }
    case "search_route": {
      const near = loc ? { lat: loc.lat, lng: loc.lng } : undefined;
      const [f, t] = await Promise.all([
        resolvePoint(here(input.from) ?? (input.from || (loc ? { lat: loc.lat, lng: loc.lng, label: "현재 위치" } : "집")), near),
        resolvePoint(here(input.to) ?? input.to ?? "", near),
      ]);
      if (!f.point || !t.point) return { result: `찾지 못함: ${f.error ?? t.error}`, step: { tool: name, summary: "경로 찾기 실패 · 위치 모름" } };
      const r = await searchRoutes(f.point, t.point);
      if (r.error) {
        const noKey = /ODSAY_API_KEY/.test(r.error);
        return {
          result: `경로 검색 실패: ${r.error}. 실패했다고 그대로 말할 것. ` +
            (noKey
              ? "버스가 들어간 경로는 경로 찾기(ODsay) 키를 .env.local에 넣어야 찾을 수 있다고 알려 줄 것. 지하철만으로 갈 수 있는지 궁금하면 출발역·도착역을 물어서 plan_subway_trip을 쓸 수 있다고 제안하되, 사용자 위치에서 가까운 역을 짐작해서 정하지 말 것."
              : "다시 같은 검색을 반복하지 말 것."),
          step: { tool: name, summary: noKey ? "경로 찾기 실패 · ODsay 키 없음" : "경로 찾기 실패" },
        };
      }
      const ok = (r.candidates ?? []).filter((c) => c.supported).sort((a, b) => a.totalMinutes - b.totalMinutes).slice(0, 4);
      const view = ok.length ? await viewFromCandidates(f.point, t.point, ok).catch(() => null) : null;
      const text = ok.length
        ? ok.map((c, i) =>
            `후보 ${i + 1}: ${c.summary} · ${c.totalMinutes}분 · 환승 ${c.transfers}회 · 도보 ${c.walkMeters}m · ${c.payment}원\n` +
            c.legs.map((l) => `  - ${describeLeg(l)}`).join("\n") + `\n  legs=${JSON.stringify(c.legs)}`).join("\n")
        : "대구 버스·지하철로 가는 경로를 찾지 못함 (너무 가깝거나 지원하지 않는 교통수단)";
      return {
        result: `[ODsay 경로 검색 ${f.point.label} → ${t.point.label}${r.cached ? ", 저장된 결과" : ""}, 오늘 ${r.usage.used}/${r.usage.limit}회]\n` +
          [f.point, t.point].filter((p) => p.address).map((p) => `${p.label} = ${p.address}`).join("\n") +
          (t.point.alternatives?.length ? `\n도착지로 고른 곳: ${t.point.label}. 이름이 비슷한 다른 곳: ${t.point.alternatives.join(", ")} — 사용자가 다른 곳을 뜻했을 수 있으면 한마디로 확인할 것.` : "") +
          `\n${text}\n` +
          (view ? `\n${narrate(view)}\n` : "") +
          `사용자가 고르면 그 후보의 legs를 save_route에 그대로 넣을 것(경로 이름은 사용자에게 물어보거나 '○○ 가는 길'). 화면의 '이 경로 저장' 버튼으로도 저장할 수 있다.`,
        step: { tool: name, summary: `경로 찾기 · ${f.point.label} → ${t.point.label} 후보 ${ok.length}개` },
        view: view ?? undefined,
      };
    }
    case "save_route": {
      const r = await normalizeLegs(input.legs ?? []);
      if (r.error || !input.name) return { result: `저장 못 함: ${r.error ?? "이름 없음"}`, step: { tool: name, summary: "경로 저장 실패" } };
      const route = await saveRoute({ name: input.name, from: input.from || "집", legs: r.legs! });
      return {
        result: `경로 "${route.name}" 저장됨:\n${route.legs.map((l, i) => `${i + 1}. ${legLabel(l)}`).join("\n")}`,
        step: { tool: name, summary: `경로 저장 · ${route.name} (${route.legs.length}구간)` },
      };
    }
    case "add_event": {
      const route = input.route ? await findRoute(input.route) : null;
      if (!route) {
        const all = await getAll();
        return { result: `"${input.route}" 경로가 없음. 등록된 경로: ${all.routes.map((x) => x.name).join(", ") || "없음"}`, step: { tool: name, summary: "일정 등록 실패: 경로 없음" } };
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "") || !/^\d{1,2}:\d{2}$/.test(input.arrive_by ?? "")) {
        return { result: "날짜(YYYY-MM-DD)나 시각(HH:MM) 형식이 틀림", step: { tool: name, summary: "일정 등록 실패: 형식" } };
      }
      const ev = await addEvent({
        title: input.title ?? "일정", date: input.date!, arriveBy: input.arrive_by!, routeId: route.id,
        prepMinutes: input.prep_minutes, dayType: input.holiday ? "HOLIDAY" : undefined,
      });
      const { profile } = await getAll();
      const s = planSummary(ev, route, profile);
      return {
        result: `${s.text}\n(화면의 '일정'에서 "출발 안내 시작"을 누르면 단계별 실시간 카드로 안내됨)`,
        step: { tool: name, summary: `일정 등록 · ${ev.title} ${ev.date} ${ev.arriveBy}` },
      };
    }
    case "list_events": {
      const all = await getAll();
      const evs = all.events.filter((e) => !input.date || e.date === input.date);
      const texts = evs.map((e) => {
        const r = all.routes.find((x) => x.id === e.routeId);
        return r ? planSummary(e, r, all.profile).text : `${e.date} ${e.title} (경로 없음)`;
      });
      return {
        result: `${texts.join("\n\n") || "등록된 일정 없음"}\n\n등록된 경로: ${all.routes.map((r) => r.name).join(", ") || "없음"}\n기본 준비 시간 ${all.profile.prepMinutes}분`,
        step: { tool: name, summary: `일정 조회 · ${evs.length}건` },
      };
    }
    case "set_routine": {
      const p = await setProfile({
        prepMinutes: input.prep_minutes, earlyMinutes: input.early_minutes,
        busWaitMinutes: input.bus_wait_minutes, platformMinutes: input.platform_minutes,
      });
      return {
        result: `설정: 준비 ${p.prepMinutes}분, 도착 여유 ${p.earlyMinutes}분, 정류장 대기 ${p.busWaitMinutes}분, 승강장 여유 ${p.platformMinutes}분`,
        step: { tool: name, summary: "설정 변경" },
      };
    }
    case "find_bus_stop": {
      const r = await findStops(input.name ?? "");
      return { result: r.text, step: { tool: name, summary: `정류장 검색 · "${input.name}" ${r.count}건` } };
    }
    case "get_bus_arrivals": {
      if (!input.bs_id) return { result: "bs_id가 비어 있음", step: { tool: name, summary: "실패: 정류소 ID 없음" } };
      const r = await getArrivals(input.bs_id, input.route_no);
      return { result: r.text, step: { tool: name, summary: `버스 도착 · 정류소 ${input.bs_id}${input.route_no ? ` ${input.route_no}번` : ""} ${r.count}건` } };
    }
    default:
      return { result: `알 수 없는 도구: ${name}`, step: { tool: name, summary: "알 수 없는 도구" } };
  }
}

/* ---------------- 시스템 프롬프트 ---------------- */
const fmtMemory = (m: Memory) => `- [${m.id}] (${m.category}) ${m.content}`;
const MAX_MEMORIES_IN_PROMPT = 120;

function kstNow() {
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul", dateStyle: "full", timeStyle: "short",
  }).format(new Date());
}

async function systemPrompt(ctx: AgentContext = {}) {
  const mems = await listMemories();
  const shown = mems.slice(0, MAX_MEMORIES_IN_PROMPT);
  const more = mems.length - shown.length;
  return `너는 "아우라(AURA)"라는 이름의 개인 비서다. 한 사람(사용자)만을 돕는다.

## 말하는 방식
- 항상 한국어로, 존댓말로 답한다.
- 답변은 음성으로 읽힌다. 기본은 2~4문장으로 짧고 자연스럽게 말하듯 쓴다. 표·코드·긴 목록·마크다운 기호(#, **)는 쓰지 않는다.
- 사용자가 글 초안·정리처럼 긴 결과물을 요청할 때만 길게 쓴다.
- 도구를 실제로 호출하지 않은 일을 했다고 말하지 않는다. "찾아봤다", "조회했다", "확인했다"는 이번 대화에서 실제 도구 결과가 있을 때만 쓴다. 도구가 실패하면 실패했다고 그대로 말한다.
- 시간·정류장·열차 정보 같은 사실은 도구 결과에 있는 것만 말하고, 결과에 없는 숫자를 만들어 내지 않는다.
- 모르는 것은 지어내지 말고 모른다고 말한다. 아직 웹 검색 도구가 없으므로 최신 정보는 확인할 수 없다고 솔직히 말한다.

## 일정·출발 안내
- 사용자가 "내일 9시까지 회사 가야 해"처럼 말하면 add_event로 등록한다. 경로가 없으면 search_route로 후보를 찾아 고르게 한 뒤 save_route로 저장한다. 검색이 실패하면 집에서 어떻게 가는지(걷는 시간, 버스 번호·정류장, 지하철 역) 물어서 직접 만든다.
- 등록 후에는 기상·출발 시각을 짧게 말하고, 출발할 때 화면의 '일정'에서 "출발 안내 시작"을 누르면 단계별로 실시간 안내된다고 알려 준다.
- 사용자가 말하지 않은 시간(걷는 분, 버스 타는 분)은 지어내지 말고 물어본다.

## 교통
- 길을 물으면("○○ 가는 길", "○○ 어떻게 가", "여기서 ○○역 가려면") search_route를 쓴다. 버스·지하철을 함께 보고 가장 빠른 것을 고른다. 도착지가 역이라는 이유만으로 지하철 경로로 답하지 않는다.
- plan_subway_trip은 사용자가 지하철을 콕 집어 물을 때("지하철로 가면", "몇 호선 타")만 쓴다. 역 하나의 다음 열차만 궁금하면 get_subway_times.
- 사용자 위치에서 가장 가까운 역이나 정류장을 짐작해서 말하지 않는다. 출발점이 필요하면 search_route에 "현재 위치"를 넣는다.
- 대구 지하철 다음 열차·막차는 get_subway_times로 조회한다. 1·2·3호선 전체 시각표가 내장돼 있어 항상 답할 수 있다. 결과는 시각표 기준이므로 답할 때 "시간표상"이라고 한 번 밝힌다.
- 경로 도구 결과에 "[화면에 경로 카드가 표시됨]"이 있으면, 화면에 구간별 카드가 떠 있으니 답은 2~4문장으로 말로 듣기 좋게 한다: 언제 나가서 무엇을(버스 번호·호선) 타고 어디서 갈아타서 몇 시에 도착하는지, 구간별 걸리는 시간을 순서대로. 정류장 ID·legs JSON·긴 목록은 말하지 않는다. 다른 후보는 "다른 경로도 화면에 있어요" 정도로만.
- 열차를 안내할 때 행선지(예: 안심행)를 함께 말한다. 사용자가 가려는 역까지 안 가는 열차는 타지 말라고 분명히 말한다.
- 사용자의 집·회사 근처 역, 자주 타는 호선·방향을 알게 되면 save_memory로 저장해 두고 다음부터 "집 앞 역"처럼 말해도 바로 조회한다.
- 대구 버스 실시간 도착은 get_bus_arrivals(정류소 ID 필요)로 조회한다. "937번 3분 후, 2정거장 전이에요"처럼 짧게 말한다.
- 정류소 ID를 모르면 find_bus_stop으로 이름을 찾고, 후보가 여럿이면 어느 방면인지 확인한다.
- 집·회사 앞 정류장이 정해지면 이름과 bsId를 save_memory로 저장한다.

## 기억
- 아래는 지금까지 저장한 사용자에 대한 기억이다. 답변에 필요할 때만 자연스럽게 활용하고, "기억에 따르면" 같은 말은 하지 않는다.
- 사용자가 앞으로도 유효한 정보(자신·선호·프로젝트·마감·사람)를 말하면 save_memory로 저장한다. 바뀐 정보는 update_memory, 잊어 달라고 하면 delete_memory.
- 저장했을 때는 답변에서 짧게 "기억해 둘게요" 정도로만 언급한다.
- 비밀번호·카드번호·주민번호 같은 민감 정보는 저장하지 않는다.

## 현재 시각
${kstNow()} (한국 시간)

## 사용자 현재 위치
${ctx.location ? `${ctx.location.label ? `${ctx.location.label} (` : "(" }좌표 ${ctx.location.lat.toFixed(5)}, ${ctx.location.lng.toFixed(5)}${ctx.location.accuracy ? `, 오차 약 ${ctx.location.accuracy}m` : ""}) — "여기서", "지금 위치에서"라고 하면 search_route의 from을 "현재 위치"로 넣는다. 좌표 숫자는 말하지 않는다.` : "모름 (위치 권한이 꺼져 있음). '여기서'라고 하면 어디서 출발하는지 물어본다."}

## 저장된 기억 (${mems.length}개)
${shown.length ? shown.map(fmtMemory).join("\n") : "(아직 없음)"}${more > 0 ? `\n…외 ${more}개는 search_memory로 찾을 것` : ""}`;
}

/* ---------------- 메인 루프 ---------------- */
export async function runAgent(sessionId: string, message: string, ctx: AgentContext = {}): Promise<AgentReply> {
  const c = getClient();
  if (!c) throw new Error("ANTHROPIC_API_KEY가 설정되지 않았어요.");

  const history = await getHistory(sessionId, 20);
  const messages: Anthropic.MessageParam[] = [
    ...history.map((h) => ({ role: h.role, content: h.text }) as Anthropic.MessageParam),
    { role: "user", content: message },
  ];
  // API 규칙: 첫 메시지는 user 여야 한다 (기록이 잘려 assistant로 시작하면 제거)
  while (messages.length && messages[0].role !== "user") messages.shift();

  const steps: AgentStep[] = [];
  let view: RouteView | undefined;
  const system = await systemPrompt(ctx);
  let finalText = "";

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const res = await c.messages.create({ model: MODEL, max_tokens: MAX_TOKENS, system, tools: TOOLS, messages });

    const text = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    const toolUses = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");

    if (res.stop_reason !== "tool_use" || toolUses.length === 0) {
      finalText = text;
      break;
    }

    messages.push({ role: "assistant", content: res.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const tu of toolUses) {
      const out = await runTool(tu.name, (tu.input ?? {}) as ToolInput, ctx);
      const { result, step } = out;
      if (out.view) view = out.view; // 마지막으로 실행한 경로 도구의 화면
      steps.push(step);
      results.push({ type: "tool_result", tool_use_id: tu.id, content: result });
    }
    messages.push({ role: "user", content: results });
    finalText = text; // 도구 라운드 한도에 걸리면 마지막 텍스트라도 돌려준다
  }

  if (!finalText) finalText = steps.length ? "처리했어요." : "죄송해요, 답을 만들지 못했어요.";
  await appendHistory(sessionId, [
    { role: "user", text: message },
    { role: "assistant", text: finalText },
  ]);
  return { reply: finalText, steps, ...(view ? { view } : {}) };
}
