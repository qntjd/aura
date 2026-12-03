import "server-only";
import { etaMinutes, fetchArrivals, resolveStop, stopById, type Arrival } from "../transit/daegu-bus";
import { legConnections } from "../transit/daegu-metro-schedule";
import { hm, planEvent } from "./planner";
import type { BusLeg, LiveCard, LiveTrip, Place, PlanEvent, PlanStep, Profile, Route } from "./types";

/**
 * 실시간 진행 안내.
 *  1) 지금 단계: 시간(기상·준비) + 사용자가 넘긴 단계 + 위치(정류장·장소 근처면 자동 진행) 중 가장 앞선 것
 *  2) 지금 단계부터 끝까지 앞으로 시뮬레이션: 버스는 실시간 도착 정보, 1호선은 시각표의 실제 열차
 *  3) 단계별 카드: 남은 시간, 탈 버스·열차, 놓침/바로 가야 함 경고, 예상 도착과 여유
 * 화면(/trip)이 20초마다 부르고, 버스 정보는 20초 캐시해서 API 호출을 아낀다.
 */
export type LiveInput = {
  step?: number | null; // 사용자가 "다음"으로 넘긴 단계
  boardedAt?: number | null; // 버스 탑승을 누른 시각 (epoch ms)
  lat?: number | null;
  lng?: number | null;
  now?: Date;
};

const busCache = new Map<string, { at: number; v: Awaited<ReturnType<typeof fetchArrivals>> }>();
async function arrivalsCached(bsId: string, routeNo: string) {
  const k = `${bsId}|${routeNo}`;
  const hit = busCache.get(k);
  if (hit && Date.now() - hit.at < 20_000) return hit.v;
  const v = await fetchArrivals(bsId, routeNo);
  busCache.set(k, { at: Date.now(), v });
  return v;
}

function meters(aLat: number, aLng: number, bLat: number, bLng: number) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (bLat - aLat) * r, dLng = (bLng - aLng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** 이벤트 날짜 0시(한국) 기준 지금 몇 초인지 */
function nowRel(date: string, now: Date) {
  const [y, m, d] = date.split("-").map(Number);
  const midnightKst = Date.UTC(y, m - 1, d) - 9 * 3600 * 1000;
  return Math.floor((now.getTime() - midnightKst) / 1000);
}

const mins = (sec: number) => Math.max(0, Math.round(sec / 60));
const inText = (sec: number) => (sec <= 45 ? "곧" : `${mins(sec)}분 후`);

export async function liveTrip(ev: PlanEvent, route: Route, profile: Profile, places: Place[], input: LiveInput): Promise<LiveTrip> {
  const plan = planEvent(ev, route, profile);
  const steps = plan.steps;
  const now = nowRel(ev.date, input.now ?? new Date());
  const last = steps.length - 1;

  /* ---------- 1) 지금 단계 ---------- */
  const timeStep = now < plan.wake ? 0 : now < plan.leave ? 1 : 1; // 출발 시각이 지나도 실제로 나갔는지는 사용자가 "다음"으로 알려 줌
  let current = Math.max(timeStep, Math.min(input.step ?? 0, last));

  // 단계별 목적지 좌표 (도보 → 다음 버스 정류장이나 등록 장소, 버스 → 하차 정류장)
  const targetOf = async (s: PlanStep) => {
    if (s.legIndex == null) return null;
    const leg = route.legs[s.legIndex];
    if (leg.type === "walk") {
      const next = route.legs[s.legIndex + 1];
      if (next?.type === "bus") {
        const st = await stopById(next.bsId);
        if (st?.x != null && st.y != null) return { lat: st.y, lng: st.x, name: next.stopName };
      }
      const pl = places.find((p) => p.name === leg.to);
      return pl ? { lat: pl.lat, lng: pl.lng, name: pl.name } : null;
    }
    if (leg.type === "bus") {
      const { stop } = await resolveStop(leg.alight);
      return stop?.x != null && stop.y != null ? { lat: stop.y, lng: stop.x, name: leg.alight } : null;
    }
    return null;
  };

  let distanceM: number | undefined;
  if (input.lat != null && input.lng != null && current >= 2 && current < last) {
    // 목적지 근처면 자동으로 다음 단계 (도보 60m, 버스 하차 150m)
    for (let guard = 0; guard < 3 && current < last; guard++) {
      const tg = await targetOf(steps[current]);
      if (!tg) break;
      const d = meters(input.lat, input.lng, tg.lat, tg.lng);
      const near = steps[current].kind === "bus" ? d < 150 : d < 60;
      if (!near) {
        distanceM = Math.round(d);
        break;
      }
      current++;
    }
  }

  /* ---------- 2) 앞으로 시뮬레이션 ---------- */
  type LegInfo = { reachAt?: number; board?: number; busList?: { eta: number; a: Arrival }[]; missedFirst?: boolean; busError?: string; train?: { dep: number; arr: number; dest: string }; nextTrain?: { dep: number; dest: string } };
  const info = new Map<number, LegInfo>();

  async function project(fromStep: number, t0: number, record: boolean) {
    let t = t0;
    for (let i = Math.max(fromStep, 2); i < last; i++) {
      const s = steps[i];
      const leg = s.legIndex != null ? route.legs[s.legIndex] : null;
      if (!leg) continue;
      const li: LegInfo = record ? info.get(i) ?? {} : {};
      if (leg.type === "walk") {
        const full = leg.minutes * 60;
        const remain = i === current && distanceM != null ? Math.min(full, distanceM / 1.2) : full; // 1.2m/s
        t += remain;
      } else if (leg.type === "bus") {
        const boarded = i === current && input.boardedAt;
        if (boarded) {
          const rode = now - nowRel(ev.date, new Date(input.boardedAt!));
          t = Math.max(t, now) + Math.max(0, leg.rideMinutes * 60 - rode);
        } else {
          li.reachAt = t;
          const nearEnough = t - now < 45 * 60; // 45분 이내일 때만 실시간 조회
          const res = nearEnough ? await arrivalsCached(leg.bsId, leg.routeNo) : null;
          if (res?.ok) {
            li.busList = res.arrivals
              .map((a) => ({ a, eta: etaMinutes(a) }))
              .filter((x): x is { a: Arrival; eta: number } => x.eta != null)
              .map((x) => ({ a: x.a, eta: now + x.eta * 60 }));
            const pick = li.busList.find((x) => x.eta >= t);
            li.missedFirst = !!li.busList.length && li.busList[0].eta < t;
            li.board = pick ? pick.eta : t + profile.busWaitMinutes * 60; // 목록 밖이면 대기 여유로 가정
          } else {
            if (res && !res.ok) li.busError = res.error;
            li.board = t + profile.busWaitMinutes * 60;
          }
          t = li.board + leg.rideMinutes * 60;
        }
      } else {
        li.reachAt = t;
        const c = legConnections(leg.line, leg.from, leg.to, plan.dayType);
        const ready = t + (i === current ? 0 : profile.platformMinutes * 60);
        const idx = c ? c.list.findIndex((x) => x.dep >= ready) : -1;
        if (c && idx >= 0) {
          li.train = c.list[idx];
          const nx = c.list[idx + 1];
          li.nextTrain = nx ? { dep: nx.dep, dest: nx.dest } : undefined;
          t = li.train.arr;
        } else {
          t += (leg.rideMinutes ?? 20) * 60 + 600; // 막차 이후 등: 크게 늦음으로 표시
        }
      }
      if (record) info.set(i, li);
    }
    return t;
  }

  const departAt = current < 2 ? Math.max(now, plan.leave) : now;
  const projected = await project(current, departAt, true);
  const ifLeaveNow = current < 2 ? await project(2, now, false) : null;

  const slack = plan.arriveBy - projected;
  const status =
    slack >= profile.earlyMinutes * 60
      ? { level: "ok" as const, text: `${hm(projected)} 도착 예정 · ${mins(slack)}분 여유` }
      : slack >= 0
        ? { level: "warn" as const, text: `${hm(projected)} 도착 예정 · 빠듯해요 (${mins(slack)}분 여유)` }
        : { level: "urgent" as const, text: `${hm(projected)} 도착 예정 · ${mins(-slack)}분 늦을 수 있어요` };

  /* ---------- 3) 카드 ---------- */
  const cards: LiveCard[] = steps.map((s, i) => {
    const state = i < current ? "done" : i === current ? "active" : i === current + 1 ? "next" : "upcoming";
    const card: LiveCard = {
      step: i, kind: s.kind, title: s.title, state,
      time: s.kind === "subway" || s.kind === "bus" || s.kind === "prep" ? `${hm(s.start)} → ${hm(s.end)}` : hm(s.start),
    };
    const li = info.get(i);
    const leg = s.legIndex != null ? route.legs[s.legIndex] : null;

    if (s.kind === "wake") {
      card.live = now < plan.wake ? `기상까지 ${mins(plan.wake - now)}분` : "일어날 시간이에요";
    } else if (s.kind === "prep") {
      const left = plan.leave - now;
      card.live = left > 0 ? `출발까지 ${mins(left)}분 (${hm(plan.leave)} 출발)` : `출발 시각 ${hm(plan.leave)}이 ${mins(-left)}분 지났어요`;
      if (ifLeaveNow != null) card.live += ` · 지금 나가면 ${hm(ifLeaveNow)} 도착`;
      if (i === current && left <= 5 * 60) card.alert = left > 0 ? { level: "warn", text: `${mins(left)}분 뒤 출발하세요` } : { level: "urgent", text: "지금 출발하세요" };
    } else if (s.kind === "walk" && leg?.type === "walk") {
      const nextLeg = s.legIndex != null ? route.legs[s.legIndex + 1] : undefined;
      const nextInfo = info.get(i + 1);
      if (nextLeg?.type === "bus" && nextInfo) {
        card.live = busLine(nextLeg, nextInfo, now);
        const wait = nextInfo.board != null && nextInfo.reachAt != null ? nextInfo.board - nextInfo.reachAt : null;
        if (i === current || (current < 2 && i === 2)) {
          if (nextInfo.missedFirst && nextInfo.busList?.[0]) card.alert = { level: "warn", text: `${inText(nextInfo.busList[0].eta - now)} 오는 ${nextLeg.routeNo}번은 못 타요. 다음 차를 기준으로 안내할게요` };
          else if (wait != null && wait < 120 && nextInfo.busList?.length) card.alert = { level: "urgent", text: `서두르세요. ${nextLeg.routeNo}번이 ${inText((nextInfo.board ?? now) - now)} 도착해요` };
        }
      } else if (nextLeg?.type === "subway" && nextInfo?.train) {
        const spare = nextInfo.train.dep - (nextInfo.reachAt ?? now);
        card.live = `${nextLeg.from}역 ${hm(nextInfo.train.dep)} 열차(${nextInfo.train.dest}행)까지 ${inText(nextInfo.train.dep - now)}`;
        if (i === current && spare < 3 * 60) card.alert = { level: "urgent", text: `내려서 바로 가야 해요. ${hm(nextInfo.train.dep)} 열차까지 ${mins(nextInfo.train.dep - now)}분` };
      } else {
        card.live = `걸어서 약 ${leg.minutes}분`;
      }
      if (i === current && distanceM != null) card.distanceM = distanceM;
    } else if (s.kind === "bus" && leg?.type === "bus") {
      if (i === current && input.boardedAt) {
        card.live = `탑승 중 · ${leg.alight}에서 하차 (약 ${hm(projectedEndOf(i))})`;
        if (distanceM != null && distanceM < 600) card.alert = { level: "warn", text: `곧 ${leg.alight}이에요. 내릴 준비하세요` };
      } else if (li) {
        card.live = busLine(leg, li, now);
      }
    } else if (s.kind === "subway" && leg?.type === "subway") {
      if (li?.train) {
        card.time = `${hm(li.train.dep)} → ${hm(li.train.arr)}`;
        card.live = `${hm(li.train.dep)} ${li.train.dest}행 탑승 → ${leg.to} ${hm(li.train.arr)} 도착${li.nextTrain ? ` · 놓치면 ${hm(li.nextTrain.dep)}` : ""}`;
        if (s.train && li.train.dep !== s.train.dep) card.alert = { level: li.train.dep > s.train.dep ? "warn" : "ok", text: `계획한 ${hm(s.train.dep)} 열차 대신 ${hm(li.train.dep)} 열차` };
      } else if (i >= current) {
        card.alert = { level: "urgent", text: "탈 수 있는 열차가 없어요 (운행 종료)" };
      }
    } else if (s.kind === "arrive") {
      card.time = hm(projected);
      if (status.level === "ok") card.live = status.text;
      else card.alert = { level: status.level, text: status.text };
    }
    return card;
  });

  function projectedEndOf(i: number) {
    const s = steps[i];
    const leg = s.legIndex != null ? route.legs[s.legIndex] : null;
    if (leg?.type === "bus" && input.boardedAt) return nowRel(ev.date, new Date(input.boardedAt)) + leg.rideMinutes * 60;
    return s.end;
  }

  const cur = cards[current];
  const speak = cur.alert?.level === "urgent" ? cur.alert.text : `${cur.title}. ${cur.live ?? ""}`.trim();

  return {
    eventId: ev.id, title: ev.title, now: hm(now), current,
    projectedArrive: hm(projected), arriveBy: ev.arriveBy, status, cards, speak,
  };
}

function busLine(leg: BusLeg, li: { busList?: { eta: number; a: Arrival }[]; busError?: string; board?: number; reachAt?: number }, now: number) {
  if (li.busError) return `${leg.routeNo}번 실시간 정보 없음 (${li.busError.slice(0, 40)})`;
  if (!li.busList) return `${leg.stopName} 정류장 · 출발이 가까워지면 실시간 버스를 보여 드려요`;
  if (!li.busList.length) return `${leg.routeNo}번 도착 예정 정보 없음`;
  const items = li.busList.slice(0, 2).map((x) => `${inText(x.eta - now)}${x.a.bsGap != null ? `(${x.a.bsGap}정거장 전)` : ""}`);
  const reach = li.reachAt != null ? ` · 정류장 도착 ${hm(li.reachAt)}` : "";
  return `${leg.routeNo}번 ${items.join(", ")}${reach}`;
}
