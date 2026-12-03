import { getAll } from "@/lib/server/plans/store";
import { nearestStop } from "@/lib/server/transit/daegu-bus";
import { regionName } from "@/lib/server/transit/kakao";

/**
 *   GET /api/where?lat=..&lng=..  → { label, kind: "place" | "region" | "stop" | null, distance }
 * 화면 위쪽 위치 표시용: 저장한 장소(200m 안) → 동네 이름(카카오, "북구 산격동") → 가까운 버스 정류장(600m 안) 순서.
 * 좌표는 저장하지 않는다.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const meters = (aLat: number, aLng: number, bLat: number, bLng: number) =>
  Math.hypot((aLng - bLng) * Math.cos((aLat * Math.PI) / 180), aLat - bLat) * 111_320;

export async function GET(req: Request) {
  const u = new URL(req.url);
  const lat = Number(u.searchParams.get("lat")), lng = Number(u.searchParams.get("lng"));
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return Response.json({ error: "좌표 필요" }, { status: 400 });

  const places = (await getAll()).places
    .map((p) => ({ p, m: meters(lat, lng, p.lat, p.lng) }))
    .sort((a, b) => a.m - b.m);
  if (places[0] && places[0].m <= 200) return Response.json({ label: places[0].p.name, kind: "place", distance: Math.round(places[0].m) });

  const region = await regionName(lat, lng).catch(() => null); // 카카오: "북구 산격동"
  if (region) return Response.json({ label: region, kind: "region", distance: null });

  const s = await nearestStop(lat, lng).catch(() => null);
  if (s && s.m <= 600) return Response.json({ label: `${s.stop.bsNm} 근처`, kind: "stop", distance: Math.round(s.m) });
  return Response.json({ label: null, kind: null, distance: null });
}
