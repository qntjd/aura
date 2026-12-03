import "server-only";
import { legConnections } from "../transit/daegu-metro-schedule";
import type { DayType, Leg, Plan, PlanEvent, PlanStep, Profile, Route } from "./types";

/**
 * 도착 시각에서 거꾸로 계산: 마지막 구간부터 앞으로 오면서 각 구간을 언제 시작해야 하는지 정한다.
 *  - 도보: 걸리는 시간만큼 앞당김
 *  - 1호선: 시각표에서 "도착역에 T 이전에 도착하는 마지막 열차"를 고르고, 승강장 여유만큼 앞당김
 *  - 2·3호선: 시각표가 없으니 탑승 시간 + 대기 여유(3분)
 *  - 버스: 시간표가 없으니 탑승 시간 + 정류장 대기 여유 (실제 버스는 실시간 카드에서 맞춘다)
 * 그 앞에 준비 시간, 기상 시각을 붙인다.
 */
export const hm = (s: number) => {
  const t = ((s % 86400) + 86400) % 86400;
  return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, "0")}`;
};
const parseHM = (s: string) => {
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 : NaN;
};

export function dayTypeOf(date: string): DayType {
  const [y, m, d] = date.split("-").map(Number);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return w === 6 ? "SAT" : w === 0 ? "HOLIDAY" : "WEEKDAY";
}

export function legLabel(l: Leg) {
  if (l.type === "walk") return `도보 ${l.minutes}분 → ${l.to}`;
  if (l.type === "bus") return `${l.stopName}에서 ${l.routeNo}번 → ${l.alight} 하차`;
  return `${l.line}호선 ${l.from} → ${l.to}`;
}

export function planEvent(ev: PlanEvent, route: Route, profile: Profile): Plan {
  const day = ev.dayType ?? dayTypeOf(ev.date);
  const arriveBy = parseHM(ev.arriveBy);
  const warnings: string[] = [];
  let T = arriveBy - profile.earlyMinutes * 60;
  const steps: PlanStep[] = [];

  for (let i = route.legs.length - 1; i >= 0; i--) {
    const l = route.legs[i];
    if (l.type === "walk") {
      steps.unshift({ kind: "walk", legIndex: i, title: `도보 → ${l.to}`, detail: `걸어서 약 ${l.minutes}분`, start: T - l.minutes * 60, end: T });
      T -= l.minutes * 60;
    } else if (l.type === "bus") {
      const ride = l.rideMinutes * 60;
      const board = T - ride;
      steps.unshift({
        kind: "bus", legIndex: i, title: `${l.routeNo}번 버스 → ${l.alight}`,
        detail: `${l.stopName}에서 탑승, ${l.alight}에서 하차 (약 ${l.rideMinutes}분)`, start: board, end: T,
      });
      T = board - profile.busWaitMinutes * 60; // 정류장에 미리 도착
    } else {
      const c = legConnections(l.line, l.from, l.to, day);
      const pick = c?.list.filter((x) => x.arr <= T).at(-1);
      if (!c || !pick) {
        warnings.push(`${legLabel(l)}: 시각표에서 맞는 열차를 찾지 못해 대략 계산함`);
        const ride = (l.rideMinutes ?? 20) * 60;
        steps.unshift({ kind: "subway", legIndex: i, title: `${l.line}호선 → ${l.to}`, detail: `${l.from}에서 탑승`, start: T - ride, end: T });
        T -= ride + 3 * 60;
      } else {
        steps.unshift({
          kind: "subway", legIndex: i, title: `${l.line}호선 ${c.from} → ${c.to}`,
          detail: `${hm(pick.dep)} 출발 ${pick.dest}행 (${c.dirKo}), ${hm(pick.arr)} 도착`,
          start: pick.dep, end: pick.arr, train: pick,
        });
        T = pick.dep - profile.platformMinutes * 60;
      }
    }
  }

  const leave = T;
  const prep = (ev.prepMinutes ?? profile.prepMinutes) * 60;
  const wake = leave - prep;
  steps.unshift(
    { kind: "wake", legIndex: null, title: "기상", detail: `${hm(wake)}에 일어나기`, start: wake, end: wake },
    { kind: "prep", legIndex: null, title: "준비", detail: `${Math.round(prep / 60)}분 준비 후 ${hm(leave)} ${route.from}에서 출발`, start: wake, end: leave },
  );
  const arrive = steps.at(-1)?.end ?? leave;
  steps.push({ kind: "arrive", legIndex: null, title: `도착 · ${ev.title}`, detail: `${hm(arrive)} 도착 예정 (일정 ${ev.arriveBy})`, start: arrive, end: arrive });
  if (wake < 0) warnings.push("기상 시각이 전날로 넘어감");

  return { eventId: ev.id, dayType: day, wake, leave, arrive, arriveBy, steps, warnings };
}

export function planSummary(ev: PlanEvent, route: Route, profile: Profile) {
  const p = planEvent(ev, route, profile);
  const lines = p.steps.filter((s) => s.kind !== "wake").map((s) => `- ${hm(s.start)} ${s.title}: ${s.detail}`);
  return {
    plan: p,
    text:
      `[${ev.date} ${ev.title}, ${ev.arriveBy}까지 · 경로 "${route.name}"]\n` +
      `기상 ${hm(p.wake)} · 출발 ${hm(p.leave)} · 도착 예정 ${hm(p.arrive)}\n${lines.join("\n")}` +
      (p.warnings.length ? `\n주의: ${p.warnings.join(" / ")}` : ""),
  };
}
