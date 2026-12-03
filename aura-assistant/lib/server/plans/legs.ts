import "server-only";
import { resolveStop } from "../transit/daegu-bus";
import { findStations } from "../transit/daegu-metro";
import type { Leg } from "./types";

/** 경로 구간 검증·보정 (정류장 이름 → 정류소 ID, 역 이름 확인) */
export async function normalizeLegs(raw: unknown[]): Promise<{ legs?: Leg[]; error?: string }> {
  const legs: Leg[] = [];
  for (const [n, x] of raw.entries()) {
    const l = x as Record<string, unknown>;
    const at = `${n + 1}번째 구간`;
    if (l.type === "walk") {
      const minutes = Number(l.minutes);
      if (!(minutes > 0 && minutes <= 120)) return { error: `${at}: 도보 시간(분)을 확인해 주세요` };
      legs.push({ type: "walk", minutes, to: String(l.to ?? "").trim() || "다음 지점" });
    } else if (l.type === "bus") {
      const routeNo = String(l.routeNo ?? l.route_no ?? "").trim();
      const alight = String(l.alight ?? "").trim();
      const ride = Number(l.rideMinutes ?? l.ride_minutes);
      let bsId = String(l.bsId ?? l.bs_id ?? "").trim();
      let stopName = String(l.stopName ?? l.stop_name ?? "").trim();
      if (!routeNo || !alight || !(ride > 0)) return { error: `${at}: 버스 번호, 하차 정류장, 탑승 시간(분)이 필요해요` };
      if (!bsId) {
        const r = await resolveStop(stopName);
        if (!r.stop) {
          const c = r.candidates.map((s) => `${s.bsNm}(${s.bsId})`).join(", ");
          return { error: `${at}: "${stopName}" 정류장을 하나로 정하지 못했어요${c ? ` — 후보: ${c}` : ""}. 정류소 ID(bsId)로 지정해 주세요` };
        }
        bsId = r.stop.bsId;
        stopName = r.stop.bsNm;
      }
      legs.push({ type: "bus", bsId, stopName: stopName || bsId, routeNo, alight, rideMinutes: ride });
    } else if (l.type === "subway") {
      const from = String(l.from ?? "").trim();
      const to = String(l.to ?? "").trim();
      const fs = findStations(from), ts = findStations(to);
      if (!fs.length || !ts.length) return { error: `${at}: 대구 지하철에서 "${!fs.length ? from : to}" 역을 찾지 못했어요` };
      // 호선: 지정한 호선 → 두 역이 같이 있는 호선 순서로. 다른 호선끼리면 환승 구간을 나눠 달라고 한다
      const want = Number(l.line) || 0;
      const common = fs.map((f) => f.line).filter((ln) => ts.some((t) => t.line === ln));
      const line = common.includes(want as 1 | 2 | 3) ? want : common[0];
      if (!line) {
        return { error: `${at}: ${fs[0].station.name}(${fs.map((f) => f.line).join("·")}호선)과 ${ts[0].station.name}(${ts.map((t) => t.line).join("·")}호선)은 다른 호선이에요. 환승역(반월당·명덕·청라언덕)까지와 그 뒤를 두 구간으로 나눠 주세요` };
      }
      const a = fs.find((f) => f.line === line)!, b = ts.find((t) => t.line === line)!;
      if (a.index === b.index) return { error: `${at}: 타는 역과 내리는 역이 같아요` };
      legs.push({ type: "subway", line, from: a.station.name, to: b.station.name });
    } else return { error: `${at}: 종류는 walk, bus, subway 중 하나여야 해요` };
  }
  if (!legs.length) return { error: "구간이 하나도 없어요" };
  return { legs };
}

