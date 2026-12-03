import "server-only";
import { findStations } from "./daegu-metro";
import { kstClock, hhmm, metroNext, metroPlan, metroConnections, type DayType, type Dir } from "./daegu-metro-schedule";

/**
 * (호환용) 예전 1호선 전용 함수 이름. 실제 계산은 daegu-metro-schedule.ts 가 1·2·3호선 공통으로 한다.
 */
export { kstClock, hhmm };

export function line1Next(stationName: string, opts: { dir?: Dir; dayType?: DayType; count?: number } = {}, now = new Date()) {
  const st = findStations(stationName, 1)[0];
  return st ? metroNext(1, st.index, opts, now) : null;
}

export function line1Plan(fromName: string, toName: string, opts: { dayType?: DayType; count?: number } = {}, now = new Date()) {
  const r = metroPlan(fromName, toName, { ...opts, line: 1 }, now);
  return r.ok ? { text: r.text } : null;
}

export const line1Connections = (fromName: string, toName: string, day: DayType) => metroConnections(1, fromName, toName, day);

export type { DayType as Line1DayType };
