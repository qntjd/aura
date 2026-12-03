import "server-only";
import line1 from "./data/daegu-line1.json";

/**
 * 대구 도시철도 1호선 역 순서·구간 시간 (대구교통공사 역 구간정보 CSV → scripts/build-daegu-line.mjs)
 * 하행(DOWN) = km 증가 방향 = 설화명곡 → 하양.
 */
export type Line1Station = (typeof line1.stations)[number];
export const LINE1 = line1.stations;

const norm = (s: string) =>
  s.replace(/\s+/g, "").replace(/[()·.･]/g, "").replace(/(역|정류장)$/, "").toLowerCase();

/** 역 이름·공식 이름·별칭·영문으로 1호선 역 찾기 ("동대구역", "경북대입구", "큰고개", "Banwoldang") */
export function findLine1Station(input: string): Line1Station | undefined {
  const q = norm(input);
  if (!q) return undefined;
  const exact = LINE1.find(
    (s) =>
      norm(s.name) === q || norm(s.official) === q || s.aliases.some((a) => norm(a) === q) ||
      (s.en && norm(s.en.replace(/\(.*\)/, "")) === q),
  );
  if (exact) return exact;
  // "대구역"은 이름 자체에 "역"이 있어 norm으로 "대구"가 됨 → 원문 비교도 한다
  const rawHit = LINE1.find((s) => s.name === input.trim());
  if (rawHit) return rawHit;
  // 부분 일치는 한 역만 걸릴 때만 인정 (예: "한의대" → 대구한의대병원)
  const partial = LINE1.filter((s) => norm(s.name).includes(q) || s.aliases.some((a) => norm(a).includes(q)));
  return partial.length === 1 ? partial[0] : undefined;
}

/** a → b 이동: 방향, 정거장 수, 소요 시간(구간 주행 + 중간역 정차) */
export function line1Trip(a: Line1Station, b: Line1Station) {
  const i = LINE1.indexOf(a);
  const j = LINE1.indexOf(b);
  const dir = j > i ? ("DOWN" as const) : ("UP" as const);
  const [lo, hi] = i < j ? [i, j] : [j, i];
  let sec = 0;
  for (let k = lo; k < hi; k++) sec += LINE1[k].toNextSec; // 구간 시간은 방향과 무관하게 같음
  for (let k = lo + 1; k < hi; k++) sec += LINE1[k].dwellSec; // 중간역 정차
  return { dir, stops: hi - lo, sec, fromIndex: i, toIndex: j };
}

/** 행선지 이름(예: "안심", "반야월")이 도착역보다 앞에서 끝나는지 → 중간 종착 열차 판별 */
export function stopsBefore(dest: string | undefined, toIndex: number, dir: "UP" | "DOWN") {
  if (!dest) return false;
  const d = findLine1Station(dest);
  if (!d) return false;
  const di = LINE1.indexOf(d);
  return dir === "DOWN" ? di < toIndex : di > toIndex;
}
