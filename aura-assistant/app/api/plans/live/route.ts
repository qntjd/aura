import { getEvent } from "@/lib/server/plans/store";
import { liveTrip } from "@/lib/server/plans/live";

/** GET /api/plans/live?event=ID&step=N&boardedAt=epochMs&lat=..&lng=.. → 실시간 카드 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const { ev, route, profile, places } = await getEvent(q.get("event") ?? "");
  if (!ev || !route) return Response.json({ error: "not_found" }, { status: 404 });
  const num = (k: string) => (q.get(k) == null || q.get(k) === "" ? null : Number(q.get(k)));
  const nowParam = q.get("now"); // 테스트용 시각 고정
  return Response.json(
    await liveTrip(ev, route, profile, places, {
      step: num("step"), boardedAt: num("boardedAt"), lat: num("lat"), lng: num("lng"),
      now: nowParam ? new Date(nowParam) : undefined,
    }),
  );
}
