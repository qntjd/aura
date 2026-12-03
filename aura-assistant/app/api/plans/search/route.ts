import { resolvePoint, searchRoutes, usageToday, odsayConfigured } from "@/lib/server/transit/odsay";

/**
 *   GET  /api/plans/search                          { configured, used, limit }  (오늘 ODsay 사용량)
 *   POST /api/plans/search { from, to }             from/to: 장소·정류장·역 이름 또는 { lat, lng, label }
 *        → { from, to, candidates[], cached, usage }
 * 후보를 고르면 화면이 POST /api/plans { action: "route", data: { name, from, legs } } 로 저장한다.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({ configured: odsayConfigured(), ...(await usageToday()) });
}

export async function POST(req: Request) {
  let b: { from?: unknown; to?: unknown };
  try { b = await req.json(); } catch { return Response.json({ error: "JSON 형식이 아니에요" }, { status: 400 }); }
  const asInput = (v: unknown) => (v && typeof v === "object" ? (v as { lat: number; lng: number; label?: string }) : String(v ?? ""));
  const fi = asInput(b.from);
  const near = typeof fi === "object" ? { lat: fi.lat, lng: fi.lng } : undefined; // 출발이 현재 위치면 그 근처 결과 우선
  const f = await resolvePoint(fi, near);
  const t = await resolvePoint(asInput(b.to), near ?? (f.point ? { lat: f.point.lat, lng: f.point.lng } : undefined));
  if (!f.point || !t.point) return Response.json({ error: f.error ?? t.error }, { status: 400 });
  const r = await searchRoutes(f.point, t.point);
  if (r.error) return Response.json({ error: r.error, usage: r.usage }, { status: 502 });
  return Response.json({ from: f.point, to: t.point, candidates: r.candidates, cached: r.cached, usage: r.usage });
}
