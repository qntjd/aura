import "server-only";

/**
 * 카카오 로컬 API (REST 키, 서버에서만 사용).
 *   키워드 장소 검색  GET /v2/local/search/keyword.json?query=&x=경도&y=위도&radius=&sort=
 *   주소 검색        GET /v2/local/search/address.json?query=
 *   좌표 → 행정구역   GET /v2/local/geo/coord2regioncode.json?x=&y=
 *   헤더: Authorization: KakaoAK {REST_API_KEY}
 * 무료 쿼터는 카카오맵을 처음 켠 앱(SafeHome 앱)과 함께 쓴다 (장소 검색 하루 10만 회).
 * 같은 질의는 하루 동안 메모리에 저장해 호출을 줄인다.
 */
const BASE = process.env.KAKAO_LOCAL_BASE || "https://dapi.kakao.com";
const DAEGU = { lat: 35.8714, lng: 128.6014 }; // 위치를 모를 때 검색 기준 (대구 중심)
const DAY = 86400e3;

export const kakaoConfigured = () => !!process.env.KAKAO_REST_KEY;

export type KPlace = { name: string; address: string; lat: number; lng: number; category: string; group?: string; distance?: number };

const cache = new Map<string, { at: number; v: unknown }>();
let lastError: string | null = null;
export const kakaoLastError = () => lastError;

async function call<T>(path: string, params: Record<string, string | number>): Promise<T | null> {
  const key = process.env.KAKAO_REST_KEY;
  if (!key) return null;
  const q = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const url = `${BASE}${path}?${q}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < DAY) return hit.v as T;
  try {
    const res = await fetch(url, { headers: { Authorization: `KakaoAK ${key}` }, signal: AbortSignal.timeout(6000), cache: "no-store" });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      lastError =
        res.status === 401 ? "카카오 REST 키 인증 실패 (KAKAO_REST_KEY 확인)" :
        res.status === 403 ? "카카오맵이 꺼져 있거나 권한 없음 (앱 관리 → 카카오맵 → 사용 설정 ON 확인)" :
        res.status === 429 ? "카카오 무료 쿼터 초과" : `카카오 오류 HTTP ${res.status}`;
      console.error(`[kakao] ${res.status} ${body.slice(0, 200)}`);
      return null;
    }
    const v = (await res.json()) as T;
    lastError = null;
    cache.set(url, { at: Date.now(), v });
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
    return v;
  } catch (e) {
    lastError = `카카오 연결 실패 (${(e as Error).message})`;
    return null;
  }
}

type Doc = Record<string, string>;

/** 키워드로 장소 찾기. near(현재 위치)가 있으면 그 근처(20km) 결과를 정확도순으로 */
export async function searchPlaces(query: string, near?: { lat: number; lng: number }, size = 5): Promise<KPlace[]> {
  const c = near ?? DAEGU;
  const j = await call<{ documents?: Doc[] }>("/v2/local/search/keyword.json", {
    query, x: c.lng, y: c.lat, radius: 20000, sort: "accuracy", size,
  });
  return (j?.documents ?? []).map((d) => ({
    name: d.place_name, address: d.road_address_name || d.address_name, lat: Number(d.y), lng: Number(d.x),
    category: (d.category_name ?? "").split(" > ").slice(-1)[0] ?? "", group: d.category_group_code || undefined,
    distance: d.distance ? Number(d.distance) : undefined,
  })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
}

/** 주소로 좌표 찾기 ("대구 북구 대학로 80") */
export async function searchAddress(query: string): Promise<KPlace | null> {
  const j = await call<{ documents?: Doc[] }>("/v2/local/search/address.json", { query, size: 1 });
  const d = j?.documents?.[0];
  if (!d) return null;
  return { name: d.address_name, address: d.address_name, lat: Number(d.y), lng: Number(d.x), category: "주소" };
}

/** 좌표 → "북구 산격동" (행정동 기준) */
export async function regionName(lat: number, lng: number): Promise<string | null> {
  const j = await call<{ documents?: Doc[] }>("/v2/local/geo/coord2regioncode.json", { x: lng.toFixed(5), y: lat.toFixed(5) });
  const d = j?.documents?.find((x) => x.region_type === "H") ?? j?.documents?.[0];
  if (!d) return null;
  return [d.region_2depth_name, d.region_3depth_name].filter(Boolean).join(" ") || null;
}

/** 지하철역 좌표 [위도, 경도] — "반월당역" 전국 검색에서 지하철역 분류(SW8) 중 "대구N호선" (하양·문양처럼 먼 역도 잡히게 반경 없이) */
export async function stationPoint(name: string, line?: number): Promise<[number, number] | null> {
  const j = await call<{ documents?: Doc[] }>("/v2/local/search/keyword.json", { query: `${name}역`, category_group_code: "SW8", size: 15 });
  const docs = (j?.documents ?? []).filter((d) => /대구/.test(`${d.place_name} ${d.category_name} ${d.address_name}`) && d.place_name.replace(/\s+/g, "").startsWith(`${name}역`));
  const pick = (line && docs.find((d) => d.place_name.includes(`${line}호선`))) || docs[0];
  return pick ? [Number(pick.y), Number(pick.x)] : null;
}
