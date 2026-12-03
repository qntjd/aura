import "server-only";
import type { DayType } from "./daegu-subway";
import { metroPlan } from "./daegu-metro-schedule";

/**
 * 지하철 출발역 → 도착역 (1·2·3호선, 다른 호선이면 반월당·명덕·청라언덕 환승 1회).
 * 내장 열차시각표로 실제 열차별 출발·도착 시각을 계산한다.
 */
export async function planMetroTrip(fromName: string, toName: string, opts: { dayType?: DayType; count?: number } = {}, now = new Date()) {
  return metroPlan(fromName, toName, opts, now);
}

/** (호환용) 예전 이름 */
export const planLine1Trip = planMetroTrip;
