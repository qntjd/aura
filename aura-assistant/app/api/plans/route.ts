import { getAll, setProfile, savePlace, saveRoute, addEvent, remove } from "@/lib/server/plans/store";
import { planEvent, hm } from "@/lib/server/plans/planner";
import { normalizeLegs } from "@/lib/server/plans/legs";

/**
 *   GET    /api/plans                         설정·장소·경로·일정(+계획 요약)
 *   POST   /api/plans  { action, data }       action: profile | place | route | event
 *   DELETE /api/plans?kind=route|event|place&id=...
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const d = await getAll();
  const events = d.events.map((e) => {
    const route = d.routes.find((r) => r.id === e.routeId);
    if (!route) return { ...e, plan: null };
    const p = planEvent(e, route, d.profile);
    return {
      ...e, routeName: route.name,
      plan: { wake: hm(p.wake), leave: hm(p.leave), arrive: hm(p.arrive), warnings: p.warnings, steps: p.steps.map((s) => ({ time: hm(s.start), title: s.title, detail: s.detail })) },
    };
  });
  return Response.json({ profile: d.profile, places: d.places, routes: d.routes, events });
}

const bad = (message: string) => Response.json({ error: "bad_request", message }, { status: 400 });

export async function POST(req: Request) {
  let b: { action?: string; data?: Record<string, unknown> };
  try { b = await req.json(); } catch { return bad("JSON 형식이 아니에요"); }
  const d = b.data ?? {};
  switch (b.action) {
    case "profile":
      return Response.json({ profile: await setProfile(d as never) });
    case "place": {
      const lat = Number(d.lat), lng = Number(d.lng), name = String(d.name ?? "").trim();
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) return bad("장소 이름과 좌표가 필요해요");
      return Response.json({ place: await savePlace(name, lat, lng) });
    }
    case "route": {
      const name = String(d.name ?? "").trim();
      if (!name || !Array.isArray(d.legs)) return bad("경로 이름과 구간이 필요해요");
      const r = await normalizeLegs(d.legs);
      if (r.error) return bad(r.error);
      return Response.json({ route: await saveRoute({ name, from: String(d.from ?? "집").trim() || "집", legs: r.legs! }) });
    }
    case "event": {
      const title = String(d.title ?? "").trim(), date = String(d.date ?? ""), arriveBy = String(d.arriveBy ?? "");
      const all = await getAll();
      const route = all.routes.find((r) => r.id === d.routeId || r.name === d.routeId);
      if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{1,2}:\d{2}$/.test(arriveBy) || !route) return bad("제목, 날짜, 도착 시각, 경로가 필요해요");
      const prep = d.prepMinutes === "" || d.prepMinutes == null ? undefined : Number(d.prepMinutes);
      const dayType = ["WEEKDAY", "SAT", "HOLIDAY"].includes(String(d.dayType)) ? (d.dayType as never) : undefined;
      return Response.json({ event: await addEvent({ title, date, arriveBy, routeId: route.id, prepMinutes: prep, dayType }) });
    }
    default:
      return bad("알 수 없는 action");
  }
}

export async function DELETE(req: Request) {
  const u = new URL(req.url);
  const kind = u.searchParams.get("kind");
  if (kind !== "route" && kind !== "event" && kind !== "place") return bad("kind 확인");
  return (await remove(kind, u.searchParams.get("id") ?? "")) ? Response.json({ ok: true }) : Response.json({ error: "not_found" }, { status: 404 });
}
