import "server-only";
import { findStations } from "./daegu-metro";
import { metroNext } from "./daegu-metro-schedule";

/**
 * 대구 지하철 "다음 열차" 조회 (AURA 도구 get_subway_times).
 * 1·2·3호선 모두 내장 전체 시각표로 답한다(API 호출 없음). 환승역은 두 호선을 다 보여 준다.
 * (예전 대구교통공사 열차시각 API·시간표 저장 화면은 서버 요청이 막혀서 쓰지 않음)
 */
export type Direction = "UP" | "DOWN";
export type DayType = "WEEKDAY" | "SAT" | "HOLIDAY";
export type SubwayQuery = { station: string; line?: number; direction?: Direction; dayType?: DayType; count?: number };

/** 호선을 주면 그 호선만, 방향을 모르면 양방향 */
export async function nextTrains(q: SubwayQuery, now = new Date()): Promise<{ text: string; found: number }> {
  const hits = findStations(q.station.trim(), q.line);
  if (!hits.length) {
    return { text: `"${q.station}" 역을 대구 지하철 1·2·3호선에서 찾지 못함. 역 이름(예: 반월당, 동대구, 청라언덕)이나 호선을 확인할 것.`, found: 0 };
  }
  const parts = hits.map((h) => metroNext(h.line, h.index, { dir: q.direction, dayType: q.dayType, count: q.count }, now).text);
  return {
    text: `${parts.join("\n")}\n※ 실시간 위치가 아니라 시각표 기준. 공휴일이면 day_type=HOLIDAY로 다시 조회.`,
    found: parts.length,
  };
}
