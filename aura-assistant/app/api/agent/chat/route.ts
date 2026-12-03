import Anthropic from "@anthropic-ai/sdk";
import { agentConfigured, runAgent } from "@/lib/server/agent";

/**
 *   POST /api/agent/chat   { sessionId, message, location? }   location: 화면의 현재 위치 (권한 허용 시)
 *   → 200 { reply, steps, suggestions? }
 *   → 501 { error: "not_configured" }  ANTHROPIC_API_KEY 없음 → 화면은 데모 모드
 *   → 502 { error, message }           Claude API 오류
 */
export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!agentConfigured()) return Response.json({ error: "not_configured" }, { status: 501 });

  let body: { sessionId?: unknown; message?: unknown; location?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.slice(0, 64) : "";
  const message = typeof body.message === "string" ? body.message.trim().slice(0, 4000) : "";
  if (!sessionId || !message) return Response.json({ error: "bad_request" }, { status: 400 });

  try {
    const l = body.location as { lat?: unknown; lng?: unknown; accuracy?: unknown; label?: unknown } | undefined;
    const location = l && Number.isFinite(Number(l.lat)) && Number.isFinite(Number(l.lng))
      ? { lat: Number(l.lat), lng: Number(l.lng), accuracy: Number(l.accuracy) || undefined, label: typeof l.label === "string" ? l.label.slice(0, 80) : null }
      : undefined;
    return Response.json(await runAgent(sessionId, message, { location }));
  } catch (e) {
    const status = e instanceof Anthropic.APIError ? e.status : undefined;
    const msg =
      status === 401 ? "API 키가 올바르지 않아요."
      : status === 429 ? "요청이 너무 많거나 크레딧이 부족해요. Console에서 확인해 주세요."
      : status === 529 || status === 503 ? "Claude 서버가 혼잡해요. 잠시 후 다시 시도해 주세요."
      : (e as Error).message;
    console.error("[agent]", status ?? "", (e as Error).message);
    return Response.json({ error: "agent_error", message: msg }, { status: 502 });
  }
}

/** GET /api/agent/chat → 화면이 LIVE/DEMO 배지를 정하려고 확인 */
export async function GET() {
  return Response.json({ configured: agentConfigured() });
}
