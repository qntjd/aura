import "server-only";
import { promises as fs } from "fs";
import path from "path";
import { getAll } from "../plans/store";
import { resolveStop } from "./daegu-bus";
import { findStations } from "./daegu-metro";
import { kakaoConfigured, kakaoLastError, searchAddress, searchPlaces } from "./kakao";
import type { Leg } from "../plans/types";
import type { RouteShape } from "../../route-view";

/**
 * ODsay LAB 대중교통 길찾기 (searchPubTransPathT) → AURA 경로 구간으로 변환.
 *   GET https://api.odsay.com/v1/api/searchPubTransPathT?SX=경도&SY=위도&EX=&EY=&apiKey=
 *   subPath[].trafficType: 1 지하철, 2 버스, 3 도보
 *   버스 정류장 localStationID "DGB7021025700" → 대구 BIS 정류소 ID "7021025700" (실시간 도착 조회에 그대로 사용)
 *   지하철 lane[0].name "대구 2호선" → 2호선 (역 이름은 내장 시각표 역과 맞춰 검증)
 *
 * 무료 플랜이 하루 30회라서
 *  - 같은 출발·도착(약 10m 단위)은 7일 동안 저장해 둔 결과를 쓴다 (data/odsay-cache.json)
 *  - 오늘 쓴 횟수를 세고(data/odsay-usage.json) 한도에 가까우면 막는다
 * 실시간 안내에는 쓰지 않는다 (그건 버스 API·지하철 시각표).
 */
const URL_ = process.env.ODSAY_URL || "https://api.odsay.com/v1/api/searchPubTransPathT";
const DAILY_LIMIT = Number(process.env.ODSAY_DAILY_LIMIT || 30);
const CACHE_DAYS = 7;
const DIR = path.join(process.cwd(), "data");
const CACHE_FILE = path.join(DIR, "odsay-cache.json");
const USAGE_FILE = path.join(DIR, "odsay-usage.json");

export const odsayConfigured = () => !!process.env.ODSAY_API_KEY;

export type Candidate = {
  totalMinutes: number;
  payment: number;
  transfers: number;
  walkMeters: number;
  summary: string; // "523번 → (도보) · 61분"
  legs: Leg[];
  supported: boolean; // 대구 버스·1~3호선만으로 된 경로인지 (아니면 저장 불가)
  note?: string;
  shape: RouteShape[]; // legs 와 같은 순서의 지도 모양
};
export type Point = { lat: number; lng: number; label: string; address?: string; alternatives?: string[] };

/* ---------------- 저장소 ---------------- */
async function readJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await fs.readFile(file, "utf8")) as T; } catch { return fallback; }
}
async function writeJson(file: string, v: unknown) {
  await fs.mkdir(DIR, { recursive: true });
  await fs.writeFile(file, JSON.stringify(v));
}
const kstDate = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

export async function usageToday() {
  const u = await readJson<{ date: string; count: number }>(USAGE_FILE, { date: "", count: 0 });
  return { used: u.date === kstDate() ? u.count : 0, limit: DAILY_LIMIT };
}
async function countCall() {
  const { used } = await usageToday();
  await writeJson(USAGE_FILE, { date: kstDate(), count: used + 1 });
}

/* ---------------- 이름 → 좌표 ---------------- */
/**
 * 저장한 장소 → 카카오 장소 검색(지하철역이면 역 자체, 현재 위치 근처 우선) → 주소 검색 → 버스 정류장 이름 순서.
 * near: 현재 위치(있으면 그 근처 결과가 먼저 나온다)
 */
export async function resolvePoint(
  input: string | { lat: number; lng: number; label?: string },
  near?: { lat: number; lng: number },
): Promise<{ point?: Point; error?: string }> {
  if (typeof input === "object") {
    if (!Number.isFinite(input.lat) || !Number.isFinite(input.lng)) return { error: "좌표가 올바르지 않아요" };
    return { point: { lat: input.lat, lng: input.lng, label: input.label || "현재 위치" } };
  }
  const name = input.trim();
  if (!name) return { error: "출발지와 도착지를 입력해 주세요" };
  const places = (await getAll()).places;
  const place = places.find((p) => p.name === name) ?? places.find((p) => p.name.replace(/\s+/g, "") === name.replace(/\s+/g, ""));
  if (place) return { point: { lat: place.lat, lng: place.lng, label: place.name } };

  const station = findStations(name)[0]?.station.name;
  // "계명대"(대학교)와 "계명대역"(2호선)처럼 역 이름과 같은 장소가 많아서, 사용자가 "역"이라고 말했을 때만 역으로 본다
  const saidStation = !!station && /(역|호선)$/.test(name.replace(/\s+/g, ""));
  if (kakaoConfigured()) {
    // 지하철역: "반월당역"으로 찾아 지하철역 분류(SW8)를 우선
    const list = await searchPlaces(saidStation ? `${station}역` : name, near);
    const pick = (saidStation && list.find((p) => p.group === "SW8")) || list[0];
    if (pick) {
      const others = saidStation ? [] : list.filter((p) => p !== pick).slice(0, 3); // 이름이 비슷한 다른 곳 (AURA가 확인용으로 언급)
      return {
        point: {
          lat: pick.lat, lng: pick.lng, label: saidStation ? `${station}역` : pick.name,
          address: pick.address, alternatives: others.map((o) => `${o.name}(${o.address})`),
        },
      };
    }
    if (/\d/.test(name) && /(로|길|동|읍|면|리)\s*\d/.test(name)) {
      const a = await searchAddress(name);
      if (a) return { point: { lat: a.lat, lng: a.lng, label: a.name, address: a.address } };
    }
  }

  // 카카오 키가 없거나 결과가 없으면: 버스 정류장 이름(역이면 "○○역" 정류장)
  const tries = station ? [`${station}역`, station, name] : [name, `${name}역`];
  for (const q of tries) {
    const r = await resolveStop(q);
    const s = r.stop ?? r.candidates.find((c) => c.x != null && c.y != null);
    if (s && s.x != null && s.y != null) {
      const [lng, lat] = s.x > 90 ? [s.x, s.y] : [s.y, s.x]; // BIS 좌표: xPos=경도, yPos=위도
      return { point: { lat, lng, label: station ? `${station}역` : s.bsNm } };
    }
  }
  const why = kakaoConfigured() ? (kakaoLastError() ? ` (${kakaoLastError()})` : "") : " (카카오 장소 검색 키가 없어 정류장·역 이름만 찾을 수 있어요)";
  return { error: `"${name}" 위치를 찾지 못했어요${why}. 장소 이름을 더 자세히 말하거나, 일정 화면 '장소'에 저장해 주세요` };
}

/* ---------------- 응답 변환 ---------------- */
type Sub = Record<string, unknown> & { trafficType: number; sectionTime?: number; lane?: Record<string, unknown>[] };
const str = (v: unknown) => (v == null ? "" : String(v));

const num = (v: unknown) => Number(v);
const pt = (y: unknown, x: unknown): [number, number] | null => (Number.isFinite(num(y)) && Number.isFinite(num(x)) && num(y) ? [num(y), num(x)] : null);
/** 버스·지하철 구간의 지나는 정류장 좌표 (없으면 출발·도착 좌표) */
function ridePoints(s: Sub): [number, number][] {
  const st = ((s.passStopList as { stations?: Record<string, unknown>[] })?.stations ?? []).map((x) => pt(x.y, x.x)).filter((x): x is [number, number] => !!x);
  if (st.length >= 2) return st;
  return [pt(s.startY, s.startX), pt(s.endY, s.endX)].filter((x): x is [number, number] => !!x);
}

export function toCandidates(json: unknown, destLabel: string, from?: { lat: number; lng: number }, to?: { lat: number; lng: number }): Candidate[] {
  const paths = ((json as { result?: { path?: unknown[] } })?.result?.path ?? []) as {
    info: Record<string, number>; subPath: Sub[];
  }[];
  return paths.map((p) => {
    const subs = p.subPath ?? [];
    const legs: Leg[] = [];
    const shape: RouteShape[] = [];
    const notes: string[] = [];
    // 도보 구간: 앞 구간 끝(없으면 출발지) → 다음 구간 시작(없으면 도착지)
    const endOf = (k: number): [number, number] | null => {
      for (let j = k - 1; j >= 0; j--) if (subs[j].trafficType !== 3) { const r = ridePoints(subs[j]); return r[r.length - 1] ?? null; }
      return from ? [from.lat, from.lng] : null;
    };
    const startAt = (k: number): [number, number] | null => {
      for (let j = k + 1; j < subs.length; j++) if (subs[j].trafficType !== 3) return ridePoints(subs[j])[0] ?? null;
      return to ? [to.lat, to.lng] : null;
    };
    let supported = true;
    const startOf = (s?: Sub) =>
      !s ? destLabel : s.trafficType === 1 ? `${str(s.startName).replace(/역$/, "")}역` : str(s.startName);
    subs.forEach((s, i) => {
      const min = Math.round(Number(s.sectionTime ?? 0));
      if (s.trafficType === 3) {
        if (min > 0) {
          legs.push({ type: "walk", minutes: min, to: startOf(subs.slice(i + 1).find((x) => x.trafficType !== 3)) });
          shape.push({ kind: "walk", points: [endOf(i), startAt(i)].filter((x): x is [number, number] => !!x) });
        }
      } else if (s.trafficType === 2) {
        const lane = s.lane?.[0] ?? {};
        const local = str(s.startLocalStationID);
        const bsId = local.replace(/^DGB/, "");
        if (!/^DGB\d+$/.test(local)) { supported = false; notes.push(`${str(lane.busNo)}번은 대구 시내버스가 아님`); }
        legs.push({
          type: "bus", bsId, stopName: str(s.startName), routeNo: str(lane.busNo),
          alight: str(s.endName), rideMinutes: Math.max(1, min),
        });
        shape.push({ kind: "bus", points: ridePoints(s) });
      } else if (s.trafficType === 1) {
        const lane = s.lane?.[0] ?? {};
        const m = str(lane.name).match(/대구\s*(\d)호선/);
        const line = m ? Number(m[1]) : 0;
        const from = str(s.startName), to = str(s.endName);
        const ok = line >= 1 && line <= 3 && findStations(from, line).length && findStations(to, line).length;
        if (!ok) { supported = false; notes.push(`${str(lane.name) || "지하철"}은 아직 지원하지 않음`); }
        legs.push({ type: "subway", line: line || 1, from, to });
        shape.push({ kind: "subway", line: line || 1, points: ridePoints(s) });
      }
    });
    const info = p.info ?? {};
    const rides = legs.filter((l) => l.type !== "walk");
    const summary = rides.map((l) => (l.type === "bus" ? `${l.routeNo}번` : `${(l as { line: number }).line}호선`)).join(" → ") || "도보";
    return {
      totalMinutes: Number(info.totalTime ?? 0),
      payment: Number(info.payment ?? 0),
      transfers: Math.max(0, rides.length - 1),
      walkMeters: Number(info.totalWalk ?? 0),
      summary,
      legs,
      supported,
      note: notes.join(", ") || undefined,
      shape,
    };
  });
}

/* ---------------- 검색 ---------------- */
export async function searchRoutes(from: Point, to: Point): Promise<{ candidates?: Candidate[]; cached?: boolean; error?: string; usage: { used: number; limit: number } }> {
  const key = process.env.ODSAY_API_KEY;
  const usage = await usageToday();
  if (!key) return { error: "ODSAY_API_KEY가 없어요. .env.local에 넣고 npm run dev를 다시 시작하세요", usage };

  const ck = [from.lng, from.lat, to.lng, to.lat].map((v) => v.toFixed(4)).join(",");
  const cache = await readJson<Record<string, { at: number; json: unknown }>>(CACHE_FILE, {});
  const hit = cache[ck];
  if (hit && Date.now() - hit.at < CACHE_DAYS * 86400e3) {
    return { candidates: toCandidates(hit.json, to.label, from, to), cached: true, usage };
  }
  if (usage.used >= DAILY_LIMIT) {
    return { error: `오늘 경로 검색 한도(${DAILY_LIMIT}회)를 다 썼어요. 내일 다시 하거나, 경로를 직접 입력해 주세요`, usage };
  }

  const q = `SX=${from.lng}&SY=${from.lat}&EX=${to.lng}&EY=${to.lat}&apiKey=${encodeURIComponent(key)}`;
  let json: unknown;
  try {
    const res = await fetch(`${URL_}?${q}`, { signal: AbortSignal.timeout(10000), cache: "no-store" });
    json = await res.json();
  } catch (e) {
    return { error: `ODsay에 연결하지 못했어요 (${(e as Error).message})`, usage };
  }
  await countCall();
  const after = await usageToday();
  const err = (json as { error?: unknown })?.error;
  if (err) {
    const e = (Array.isArray(err) ? err[0] : err) as { code?: string; message?: string; msg?: string };
    const msg = str(e?.message ?? e?.msg);
    console.error(`[odsay] ${e?.code}: ${msg}`);
    if (/ApiKeyAuthFailed/i.test(msg)) return { error: "ODsay 키 인증 실패: 키 값과 등록한 서버 IP(공인 IPv4)를 확인하세요", usage: after };
    if (/-98|가까/.test(`${e?.code}${msg}`)) return { error: "출발지와 도착지가 너무 가까워요(700m 이내). 걸어서 가는 경로로 직접 등록해 주세요", usage: after };
    return { error: `ODsay 오류: ${msg || e?.code}`, usage: after };
  }
  cache[ck] = { at: Date.now(), json };
  // 오래된 캐시 정리
  for (const [k, v] of Object.entries(cache)) if (Date.now() - v.at > CACHE_DAYS * 86400e3) delete cache[k];
  await writeJson(CACHE_FILE, cache);
  return { candidates: toCandidates(json, to.label, from, to), cached: false, usage: after };
}

/** AURA 도구·화면용 한 줄 설명 */
export function describeLeg(l: Leg) {
  if (l.type === "walk") return `도보 ${l.minutes}분 → ${l.to}`;
  if (l.type === "bus") return `${l.stopName}에서 ${l.routeNo}번 → ${l.alight} 하차 (${l.rideMinutes}분)`;
  return `${l.line}호선 ${l.from} → ${l.to}`;
}
