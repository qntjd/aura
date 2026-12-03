import type { RouteView } from "./route-view";
export type AgentStep = { tool: string; summary: string };
export type AgentReply = { reply: string; steps?: AgentStep[]; suggestions?: string[]; view?: RouteView };
export type Memory = { id: string; content: string; category: string; createdAt: string; updatedAt: string };

const BASE = (process.env.NEXT_PUBLIC_AGENT_API ?? "").replace(/\/$/, "");


export type AgentMode = "unknown" | "live" | "demo";
let mode: AgentMode = "unknown";
let reason = "";
const listeners = new Set<() => void>();
const setMode = (m: AgentMode, why = "") => {
  if (mode === m && reason === why) return;
  mode = m;
  reason = why;
  listeners.forEach((l) => l());
};
export const getAgentMode = () => mode;

export const getAgentReason = () => reason;
export const agentTarget = BASE || "(이 Next.js 서버)";

export function subscribeAgentMode(l: () => void) {
  listeners.add(l);
  if (mode === "unknown") probe();
  if (listeners.size === 1 && typeof window !== "undefined") window.addEventListener("focus", onFocus);
  return () => {
    listeners.delete(l);
    if (!listeners.size && typeof window !== "undefined") window.removeEventListener("focus", onFocus);
  };
}
const onFocus = () => { if (mode !== "live") probe(); };

let probing: Promise<void> | null = null;
export function probe() {
  probing ??= (async () => {
    try {
      const r = await fetch(`${BASE}/api/agent/chat`, { cache: "no-store" });
      const j = (await r.json()) as { configured?: boolean };
      if (r.ok && j.configured) setMode("live");
      else setMode("demo", BASE ? `서버(${BASE})에 API 키가 없어요. aura-server/.env를 확인하세요.` : "ANTHROPIC_API_KEY가 없어요. .env.local을 확인하세요.");
    } catch {
      setMode("demo", `서버(${BASE || "Next.js"})에 연결할 수 없어요. 서버가 켜져 있는지, CORS 주소가 맞는지 확인하세요.`);
    } finally {
      probing = null;
    }
  })();
  return probing;
}

export async function sendToAgent(
  sessionId: string,
  message: string,
  onStep: (s: AgentStep) => void,
  ctx: { location?: { lat: number; lng: number; accuracy?: number; label?: string | null } } = {},
): Promise<AgentReply> {
  if (mode !== "live") await probe();
  if (mode === "live") {
    const res = await fetch(`${BASE}/api/agent/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, message, ...ctx }),
    }).catch(() => null);
    if (res && res.status !== 501) {
      const data = (await res.json().catch(() => ({}))) as AgentReply & { message?: string };
      if (!res.ok) throw new Error(data.message ?? `에이전트 서버 응답 ${res.status}`);
      setMode("live");
      data.steps?.forEach(onStep);
      return data;
    }
    if (!res) throw new Error("에이전트 서버에 연결할 수 없어요. 서버가 켜져 있는지 확인해 주세요.");
    setMode("demo", "서버에 API 키가 없어요.");
  }
  return demoAgent(message, onStep);
}

export async function fetchMemories(): Promise<Memory[]> {
  const r = await fetch(`${BASE}/api/memories`, { cache: "no-store" });
  if (!r.ok) return [];
  return ((await r.json()) as { memories: Memory[] }).memories ?? [];
}

export async function removeMemory(id: string) {
  const r = await fetch(`${BASE}/api/memories/${encodeURIComponent(id)}`, { method: "DELETE" });
  return r.ok;
}


const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const demo = {
  stage: "topic" as "topic" | "keywords" | "draft" | "confirm",
  topic: "",
  picked: "",
};

export async function demoAgent(msg: string, onStep: (s: AgentStep) => void): Promise<AgentReply> {
  const text = msg.trim();
  const step = async (tool: string, summary: string, ms = 650) => {
    await wait(ms);
    onStep({ tool, summary });
  };

  if (/처음|초기화|리셋|새로/.test(text)) {
    demo.stage = "topic";
    await wait(400);
    return { reply: "좋아요, 처음부터 다시 할게요. 어떤 주제로 글을 쓰고 싶으세요?" };
  }

  if (demo.stage === "topic" || /(주제|글).*(쓰|써|작성)/.test(text)) {
    demo.topic = text
      .replace(/(관련해서|관련|에 대해서|에 대해|으로|로)?\s*(블로그)?\s*(글|포스팅)?\s*(하나|좀)?\s*(쓰고 싶어|써줘|써 줘|작성해줘|작성해 줘|쓸래|써볼까).*$/, "")
      .replace(/^(요즘|최근)\s*/, "")
      .trim() || "청년 지원금";
    await step("search_web", `"${demo.topic}" 최근 글 12건 수집`);
    await step("fetch_page", "본문 8건 읽고 요약");
    await step("get_trend", "키워드 3개 검색량 비교");
    demo.stage = "keywords";
    const k = [`${demo.topic} 신청 방법`, `${demo.topic} 자격 조건`, `${demo.topic} 2026 달라진 점`];
    return {
      reply:
        `검색해 보니 "${demo.topic}"은(는) 이런 방향이 많이 다뤄지고 있어요.\n\n` +
        `1. ${k[0]} — 검색량 가장 높음 (데모 수치 100)\n` +
        `2. ${k[1]} — 꾸준함 (데모 수치 64)\n` +
        `3. ${k[2]} — 최근 급상승 (데모 수치 41)\n\n` +
        `1번이 유입에는 가장 유리해 보여요. 어떤 걸로 갈까요?`,
      suggestions: ["1번으로 가자", "2번, 표 위주로", "3번으로 써줘"],
    };
  }

  if (demo.stage === "keywords") {
    const n = text.match(/[123]/)?.[0] ?? "1";
    demo.picked = [`${demo.topic} 신청 방법`, `${demo.topic} 자격 조건`, `${demo.topic} 2026 달라진 점`][Number(n) - 1];
    await step("draft_post", `"${demo.picked}" 목차 구성`, 800);
    await step("draft_post", "초안 1,800자 작성", 900);
    demo.stage = "draft";
    return {
      reply:
        `초안을 만들었어요.\n\n` +
        `제목 후보\n· ${demo.picked}, 5분이면 끝나는 정리\n· 놓치면 손해, ${demo.picked} 총정리\n· ${demo.picked} 직접 해보고 정리했어요\n\n` +
        `목차: 한눈에 요약 → 대상 확인 → 단계별 방법 → 자주 묻는 질문 → 마무리\n\n` +
        `고칠 부분을 말해 주시거나, 괜찮으면 "올려"라고 해 주세요.`,
      suggestions: ["도입부 더 짧게", "말투 좀 더 친근하게", "이대로 올려"],
    };
  }

  if (demo.stage === "draft" && !/올려|게시|업로드|발행/.test(text)) {
    await step("revise_post", `요청 반영: ${text.slice(0, 24)}`, 900);
    return {
      reply: "반영했어요. 바뀐 부분은 도입부 3문장과 소제목 말투예요. 더 고칠 곳이 있을까요?",
      suggestions: ["좋아, 올려", "제목 2번으로 바꿔"],
    };
  }

  if (demo.stage === "draft" || demo.stage === "confirm") {
    if (demo.stage === "draft") {
      demo.stage = "confirm";
      await wait(500);
      return {
        reply: `"${demo.picked}" 글을 네이버 블로그 "이슈/정보" 카테고리에 게시할 준비가 됐어요. 정말 올릴까요?`,
        suggestions: ["응, 게시해", "아직 아니야"],
      };
    }
    if (/아니|취소|잠깐/.test(text)) {
      demo.stage = "draft";
      return { reply: "알겠어요, 게시하지 않았어요. 더 다듬을 부분을 말해 주세요." };
    }
    await step("publish_post", "글쓰기 화면에 제목·본문 채움 (데모)", 1100);
    demo.stage = "topic";
    return {
      reply: "글쓰기 화면에 내용을 채워 뒀어요. 마지막 발행 버튼만 확인하고 눌러 주세요. 다음 주제도 있으면 말씀해 주세요.",
    };
  }

  await wait(400);
  return { reply: "어떤 주제로 글을 써볼까요?" };
}
