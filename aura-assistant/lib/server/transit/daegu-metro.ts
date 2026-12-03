import "server-only";
import l1 from "./data/daegu-line1.json";
import l2 from "./data/daegu-line2.json";
import l3 from "./data/daegu-line3.json";
import t1 from "./data/daegu-line1-timetable.json";
import t2 from "./data/daegu-line2-timetable.json";
import t3 from "./data/daegu-line3-timetable.json";

/**
 * 대구 도시철도 1·2·3호선 역 목록 + 전체 열차 시각표 (대구교통공사 열차시각표 CSV).
 * 하행(DOWN) = 역 배열 순서 방향
 *   1호선 설화명곡 → 하양 / 2호선 문양 → 영남대 / 3호선 칠곡경대병원 → 용지
 * 환승역: 반월당(1·2) · 명덕(1·3) · 청라언덕(2·3, 옛 신남)
 */
export type LineNo = 1 | 2 | 3;
export type Dir = "UP" | "DOWN";
export type DayType = "WEEKDAY" | "SAT" | "HOLIDAY";
export type Station = { name: string; official: string; en: string; aliases: string[] };
export type Train = { a: number[]; d: number[] };

type Timetable = { stations: string[]; blocks: Record<string, Train[]> };

export const LINES: Record<LineNo, { stations: Station[]; tt: Timetable; up: string; down: string }> = {
  1: { stations: l1.stations as Station[], tt: t1 as unknown as Timetable, up: "설화명곡 방면", down: "안심·하양 방면" },
  2: { stations: l2.stations as Station[], tt: t2 as unknown as Timetable, up: "문양 방면", down: "영남대 방면" },
  3: { stations: l3.stations as Station[], tt: t3 as unknown as Timetable, up: "칠곡경대병원 방면", down: "용지 방면" },
};
export const LINE_NOS: LineNo[] = [1, 2, 3];

/** 환승역: 같은 이름이 두 호선에 있고, 갈아타는 데 걸리는 시간(분, 계단·통로 포함 추정치) */
export const TRANSFERS: { name: string; lines: [LineNo, LineNo]; minutes: number }[] = [
  { name: "반월당", lines: [1, 2], minutes: 4 },
  { name: "명덕", lines: [1, 3], minutes: 3 },
  { name: "청라언덕", lines: [2, 3], minutes: 4 },
];

const norm = (s: string) =>
  s.replace(/\s+/g, "").replace(/[()·.･]/g, "").replace(/(역|정류장)$/, "").replace(/\d호선$/, "").toLowerCase();

/** 이름·공식 이름·별칭·영문으로 역 찾기. 환승역은 여러 호선이 나온다. line 을 주면 그 호선만 */
export function findStations(input: string, line?: number): { line: LineNo; index: number; station: Station }[] {
  const q = norm(input);
  if (!q) return [];
  const lines = line && LINES[line as LineNo] ? [line as LineNo] : LINE_NOS;
  const hit = (pred: (s: Station) => boolean) =>
    lines.flatMap((ln) => LINES[ln].stations.map((s, i) => ({ line: ln, index: i, station: s })).filter((x) => pred(x.station)));
  const exact = hit(
    (s) =>
      norm(s.name) === q || norm(s.official) === q || s.aliases.some((a) => norm(a) === q) ||
      (!!s.en && norm(s.en.replace(/\(.*\)/, "")) === q),
  );
  if (exact.length) return exact;
  const raw = hit((s) => s.name === input.trim()); // "대구역"처럼 이름에 "역"이 들어간 경우
  if (raw.length) return raw;
  // 부분 일치는 한 역(이름 기준)만 걸릴 때만 인정 (예: "한의대" → 대구한의대병원)
  const partial = hit((s) => norm(s.name).includes(q) || s.aliases.some((a) => norm(a).includes(q)));
  return new Set(partial.map((x) => x.station.name)).size === 1 ? partial : [];
}

export const stationName = (line: LineNo, i: number) => LINES[line].stations[i].name;
