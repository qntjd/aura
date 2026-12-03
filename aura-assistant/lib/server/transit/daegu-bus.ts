import "server-only";
import { promises as fs } from "fs";
import path from "path";

/**
 * 대구광역시 버스정보시스템 (공공데이터포털 15139134) — 정류소별 버스 도착예정정보
 *   GET {DAEGU_BUS_BASE_URL}/getRealtime02?serviceKey=...&bsId=정류소ID[&routeNo=노선ID]
 *   응답(XML 기본): header{resultCode,resultMsg,success}
 *                  body.items[]{ routeNo, arrList[]{ routeNo, routeId, moveDir, arrState, arrTime, bsGap, bsNm, vhcNo2, ... } }
 *
 * 버스 운영 시간이 아니면 데이터가 비어 있을 수 있다.
 * arrTime 의 단위(초/분)는 명세에 없어서 실제 응답을 보고 확정한다 → 지금은 arrState(“전”, “3분” 등)를 우선 쓰고 arrTime은 원값을 함께 넘긴다.
 */

const BASE = (process.env.DAEGU_BUS_BASE_URL || "https://apis.data.go.kr/6270000/dbmsapi02").replace(/\/$/, "");
const KEY = process.env.DATA_GO_KR_KEY ?? "";

export const busConfigured = () => !!(BASE && KEY);

export type Arrival = {
  routeNo: string; routeId: string; moveDir: string; arrState: string;
  arrTime: number | null; bsGap: number | null; prevBsGap: number | null; nowAt: string; vehicle: string;
};

/* ---------------- 응답 파싱 (XML 또는 JSON) ---------------- */
function tag(xml: string, name: string) {
  const m = xml.match(new RegExp(`<${name}>\\s*(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?\\s*</${name}>`, "i"));
  return m?.[1]?.trim() ?? "";
}
const num = (s: unknown) => {
  const n = Number(s);
  return s === "" || s == null || Number.isNaN(n) ? null : n;
};

function fromRecord(r: Record<string, unknown>): Arrival {
  return {
    routeNo: String(r.routeNo ?? ""), routeId: String(r.routeId ?? ""), moveDir: String(r.moveDir ?? ""),
    arrState: String(r.arrState ?? ""), arrTime: num(r.arrTime), bsGap: num(r.bsGap), prevBsGap: num(r.prevBsGap),
    nowAt: String(r.bsNm ?? ""), vehicle: String(r.vhcNo2 ?? ""),
  };
}

export function parseRealtime(body: string): { ok: boolean; code: string; message: string; arrivals: Arrival[] } {
  const text = body.trim();
  if (text.startsWith("{")) {
    try {
      const j = JSON.parse(text);
      const items = j?.body?.items;
      const list = (Array.isArray(items) ? items : items ? [items] : []).flatMap((it: { arrList?: unknown }) => {
        const a = it?.arrList;
        return Array.isArray(a) ? a : a ? [a] : [];
      });
      return { ok: true, code: String(j?.header?.resultCode ?? ""), message: String(j?.header?.resultMsg ?? ""), arrivals: list.map(fromRecord) };
    } catch {
      return { ok: false, code: "", message: "응답 해석 실패", arrivals: [] };
    }
  }
  const code = tag(text, "resultCode");
  const message = tag(text, "resultMsg") || tag(text, "returnAuthMsg") || tag(text, "errMsg");
  const blocks = text.match(/<arrList>[\s\S]*?<\/arrList>/gi) ?? [];
  const fields = ["routeNo", "routeId", "moveDir", "arrState", "arrTime", "bsGap", "prevBsGap", "bsNm", "vhcNo2"];
  const arrivals = blocks.map((b) => fromRecord(Object.fromEntries(fields.map((f) => [f, tag(b, f)]))));
  return { ok: !!code || arrivals.length > 0, code, message, arrivals };
}

/* ---------------- 기초종합 정보 (정류소·노선 목록) ----------------
 * getBasic02 는 데이터가 크고 하루 한 번 갱신되므로, 하루 한 번만 받아 data/daegu-bus-basic.json 에 저장해 쓴다.
 * 노드·링크는 쓰지 않아서 정류소(bs)와 노선(route)만 남긴다.
 */
export type BusStop = { bsId: string; bsNm: string; wincId: string; x: number | null; y: number | null };
export type BusRoute = { routeId: string; routeNo: string; stNm: string; edNm: string };
type Basic = { fetchedAt: number; stops: BusStop[]; routes: BusRoute[] };

const BASIC_FILE = path.join(process.cwd(), "data", "daegu-bus-basic.json");
const DAY_MS = 24 * 60 * 60 * 1000;
let basicMem: Basic | null = null;
let basicLoading: Promise<Basic | null> | null = null;

const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? v : v ? [v] : []) as T[];

export function parseBasic(json: unknown): Omit<Basic, "fetchedAt"> | null {
  const items = (json as { body?: { items?: unknown } })?.body?.items;
  if (!items) return null;
  // items 가 객체 하나({bs:[],route:[]})일 수도, 배열일 수도 있다
  const groups = arr<Record<string, unknown>>(items);
  const stops = groups.flatMap((g) => arr<Record<string, unknown>>(g.bs)).map((b) => ({
    bsId: String(b.bsId ?? ""), bsNm: String(b.bsNm ?? ""), wincId: String(b.wincId ?? ""), x: num(b.xPos), y: num(b.yPos),
  })).filter((b) => b.bsId && b.bsNm);
  const routes = groups.flatMap((g) => arr<Record<string, unknown>>(g.route)).map((r) => ({
    routeId: String(r.routeId ?? ""), routeNo: String(r.routeNo ?? ""), stNm: String(r.stNm ?? ""), edNm: String(r.edNm ?? ""),
  })).filter((r) => r.routeId);
  return stops.length ? { stops, routes } : null;
}

async function loadBasic(): Promise<Basic | null> {
  if (basicMem && Date.now() - basicMem.fetchedAt < DAY_MS) return basicMem;
  basicLoading ??= (async () => {
    try {
      const saved = JSON.parse(await fs.readFile(BASIC_FILE, "utf8")) as Basic;
      if (Date.now() - saved.fetchedAt < DAY_MS) return (basicMem = saved);
    } catch { /* 저장본 없음 */ }
    if (!busConfigured()) return basicMem;
    try {
      const res = await fetch(`${BASE}/getBasic02?serviceKey=${KEY}`, { signal: AbortSignal.timeout(30000), cache: "no-store" });
      const parsed = res.ok ? parseBasic(await res.json()) : null;
      if (!parsed) return basicMem; // 실패하면 예전 것이라도 쓴다
      basicMem = { fetchedAt: Date.now(), ...parsed };
      await fs.mkdir(path.dirname(BASIC_FILE), { recursive: true });
      await fs.writeFile(BASIC_FILE, JSON.stringify(basicMem));
      return basicMem;
    } catch (e) {
      console.error("[bus basic]", (e as Error).message);
      return basicMem;
    } finally {
      basicLoading = null;
    }
  })();
  return basicLoading;
}

const norm = (s: string) => s.replace(/\s+/g, "").replace(/(정류장|정류소|버스정류장)$/, "").toLowerCase();

/** 정류장 이름으로 찾기. 같은 이름이 길 건너 양쪽에 있는 경우가 많아 여러 개를 돌려준다 */
export async function findStops(name: string) {
  const basic = await loadBasic();
  if (!basic) return { text: busConfigured() ? "정류소 목록을 받아오지 못함" : "버스 API가 아직 설정되지 않음", count: 0 };
  const q = norm(name);
  const exact = basic.stops.filter((s) => norm(s.bsNm) === q);
  const partial = basic.stops.filter((s) => norm(s.bsNm).includes(q) && !exact.includes(s));
  const found = [...exact, ...partial].slice(0, 10);
  if (!found.length) return { text: `"${name}" 이름의 정류소를 찾지 못함. 다른 이름이나 근처 건물 이름으로 다시 물어볼 것.`, count: 0 };
  return {
    text:
      `"${name}" 정류소 후보 ${found.length}개 (같은 이름이 길 양쪽에 있을 수 있음):\n` +
      found.map((s) => `- ${s.bsNm} | bsId=${s.bsId}${s.wincId ? ` | 정류소번호 ${s.wincId}` : ""}${s.x != null ? ` | 좌표 ${s.x},${s.y}` : ""}`).join("\n") +
      `\n여러 개면 사용자에게 어느 쪽(방면)인지 확인하고, 정해지면 save_memory로 bsId를 기억할 것.`,
    count: found.length,
  };
}

/** "937" 같은 노선 번호 → getRealtime02 에 넣을 노선 ID */
async function toRouteId(routeNo: string) {
  const basic = await loadBasic();
  const hit = basic?.routes.find((r) => r.routeNo === routeNo || r.routeId === routeNo);
  return hit?.routeId ?? routeNo;
}

/** 정류소 ID로 정류소 정보(이름·좌표) — 실시간 카드에서 정류장까지 거리 계산용 */
export async function stopById(bsId: string) {
  const basic = await loadBasic();
  return basic?.stops.find((s) => s.bsId === bsId) ?? null;
}

/** 좌표에서 가장 가까운 정류장 (기초 정보가 있을 때만). BIS 좌표는 xPos=경도, yPos=위도 */
export async function nearestStop(lat: number, lng: number) {
  const basic = await loadBasic();
  if (!basic) return null;
  let best: { stop: BusStop; m: number } | null = null;
  const k = Math.cos((lat * Math.PI) / 180);
  for (const s of basic.stops) {
    if (s.x == null || s.y == null) continue;
    const [sx, sy] = s.x > 90 ? [s.x, s.y] : [s.y, s.x];
    const m = Math.hypot((sx - lng) * k, sy - lat) * 111_320;
    if (!best || m < best.m) best = { stop: s, m };
  }
  return best;
}

/** 정류장 이름 → 정확히 한 곳이면 그 정류소 (경로 등록용) */
export async function resolveStop(name: string) {
  const basic = await loadBasic();
  if (!basic) return { stop: null, candidates: [] as BusStop[] };
  const q = norm(name);
  const exact = basic.stops.filter((s) => norm(s.bsNm) === q);
  return { stop: exact.length === 1 ? exact[0] : null, candidates: exact.length ? exact : basic.stops.filter((s) => norm(s.bsNm).includes(q)).slice(0, 8) };
}

/** 도착까지 남은 분 (arrState 우선: "3분", "전", "전전", "도착"…). 모르면 null */
export function etaMinutes(a: Arrival): number | null {
  const m = a.arrState.match(/(\d+)\s*분/);
  if (m) return Number(m[1]);
  if (/^전$|도착|진입|곧/.test(a.arrState)) return 1;
  if (/전전/.test(a.arrState)) return 3;
  if (a.arrTime != null) return a.arrTime > 90 ? Math.round(a.arrTime / 60) : a.arrTime; // 단위 미확정 → 큰 값은 초로 봄
  return null;
}

/* ---------------- 조회 ---------------- */
export type ArrivalResult = { ok: true; arrivals: Arrival[] } | { ok: false; error: string; empty?: boolean };

/** 구조화된 도착 정보 (실시간 카드·대화 도구 공용) */
export async function fetchArrivals(bsId: string, routeNo?: string): Promise<ArrivalResult> {
  if (!busConfigured()) return { ok: false, error: "버스 API가 아직 설정되지 않음 (DATA_GO_KR_KEY 필요)" };
  // serviceKey 는 공공데이터포털 "일반 인증키" 를 그대로 붙인다 (다시 인코딩하면 키 오류가 난다)
  const params = new URLSearchParams({ bsId });
  if (routeNo) params.set("routeNo", await toRouteId(routeNo)); // 파라미터 이름은 routeNo지만 값은 노선 ID
  const url = `${BASE}/getRealtime02?serviceKey=${KEY}&${params}`;

  let body = "";
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000), cache: "no-store" });
    body = await res.text();
    if (!res.ok) return { ok: false, error: `버스 API 오류 HTTP ${res.status}: ${body.slice(0, 200)}` };
  } catch (e) {
    return { ok: false, error: `버스 API 연결 실패: ${(e as Error).message}` };
  }
  const authErr = tag(body, "returnAuthMsg");
  if (authErr) {
    console.error("[bus] 인증 오류", authErr);
    return { ok: false, error: `버스 API 인증키 오류(${authErr}). 공공데이터포털 인증키·활용신청 승인 여부를 확인해야 함` };
  }
  const r = parseRealtime(body);
  if (!r.ok) return { ok: false, error: `버스 API 응답을 해석하지 못함: ${body.slice(0, 200)}` };
  if (r.code && !["0000", "00", "0"].includes(r.code) && !r.arrivals.length) return { ok: false, error: `버스 API 오류 ${r.code}: ${r.message}` };
  if (!r.arrivals.length) return { ok: false, empty: true, error: "지금 도착 예정인 버스 정보가 없음 (운행 시간이 아니거나 노선이 없을 수 있음)" };
  const filtered = routeNo ? r.arrivals.filter((a) => !a.routeNo || a.routeNo === routeNo || a.routeId === routeNo || a.routeNo.startsWith(routeNo)) : r.arrivals;
  const list = (filtered.length ? filtered : r.arrivals).sort((a, b) => (etaMinutes(a) ?? 1e9) - (etaMinutes(b) ?? 1e9));
  return { ok: true, arrivals: list };
}

export async function getArrivals(bsId: string, routeNo?: string) {
  const r = await fetchArrivals(bsId, routeNo);
  if (!r.ok) return { text: `정류소 ${bsId}: ${r.error}${r.empty ? "" : ". 사용자에게 지금은 버스 정보를 가져올 수 없다고 말할 것."}`, count: 0 };
  const lines = r.arrivals.slice(0, 12).map((a) => {
    const eta = etaMinutes(a);
    const parts = [
      `${a.routeNo || a.routeId}번`,
      a.moveDir && `(${a.moveDir} 방면)`,
      eta != null && `약 ${eta}분 후`,
      a.arrState && `상태: ${a.arrState}`,
      a.bsGap != null && `${a.bsGap}정거장 전`,
      a.nowAt && `현재 ${a.nowAt} 부근`,
    ].filter(Boolean);
    return "- " + parts.join(", ");
  });
  return { text: `[대구 버스 실시간 도착 정보, 정류소 ${bsId}]\n${lines.join("\n")}`, count: r.arrivals.length };
}
