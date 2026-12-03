import "server-only";
import { etaMinutes, fetchArrivals } from "./transit/daegu-bus";
import { kstClock, hhmm, legConnections, metroLegs, dirKo } from "./transit/daegu-metro-schedule";
import { getAll } from "./plans/store";
import type { Leg } from "./plans/types";
import type { Candidate } from "./transit/odsay";
import type { RouteOption, RouteSegment, RouteShape, RouteView } from "../route-view";
import type { Point } from "./transit/odsay";
import { kakaoConfigured, stationPoint } from "./transit/kakao";
import { LINES, type LineNo } from "./transit/daegu-metro";


type Clock = ReturnType<typeof kstClock>;

async function timeline(legs: Leg[], clk: Clock, prof: { busWaitMinutes: number; platformMinutes: number }) {
  let t = clk.sec;
  const segs: RouteSegment[] = [];
  const startAt = t;
  for (const [i, l] of legs.entries()) {
    if (l.type === "walk") {
      segs.push({ kind: "walk", title: `도보 ${l.minutes}분`, sub: `→ ${l.to}`, minutes: l.minutes, start: hhmm(t), end: hhmm(t + l.minutes * 60) });
      t += l.minutes * 60;
    } else if (l.type === "bus") {
      const reach = t;
      const r = l.bsId ? await fetchArrivals(l.bsId, l.routeNo) : null;
      let board = reach + prof.busWaitMinutes * 60;
      let live: string | undefined;
      let level: "ok" | "warn" = "ok";
      if (r?.ok) {
        const list = r.arrivals
          .filter((a) => !a.routeNo || a.routeNo === l.routeNo || a.routeNo.startsWith(l.routeNo))
          .map((a) => ({ a, eta: etaMinutes(a) }))
          .filter((x): x is { a: typeof x.a; eta: number } => x.eta != null)
          .map((x) => ({ ...x, at: clk.sec + x.eta * 60 }));
        const pick = list.find((x) => x.at >= reach);
        if (pick) {
          board = pick.at;
          const gap = pick.a.bsGap != null ? ` · ${pick.a.bsGap}정거장 전` : "";
          live = i === 0 || reach - clk.sec < 60 ? `${pick.eta}분 후 도착${gap}` : `${hhmm(pick.at)} 도착 예정 (지금 ${pick.eta}분 전${gap})`;
          if (list[0] && list[0].at < reach) live += ` · 앞차 ${list[0].eta}분 후는 못 탐`;
        } else if (list.length) {
          live = `지금 오는 버스는 못 타요 (${list[0].eta}분 후) · 다음 차 정보 없음`;
          level = "warn";
        } else {
          live = "실시간 도착 정보 없음 · 대기 여유로 계산"; level = "warn";
        }
      } else {
        live = r && !r.ok && /설정되지/.test(r.error) ? "버스 실시간 연결 안 됨 · 대기 여유로 계산" : "실시간 도착 정보 없음 · 대기 여유로 계산";
        level = "warn";
      }
      const end = board + l.rideMinutes * 60;
      segs.push({
        kind: "bus", title: `${l.routeNo}번 버스`, sub: `${l.stopName} → ${l.alight}`, minutes: Math.round((end - reach) / 60),
        start: hhmm(board), end: hhmm(end), live, liveLevel: level, routeNo: l.routeNo,
      });
      t = end;
    } else {
      const c = legConnections(l.line, l.from, l.to, clk.today);
      const ready = t + prof.platformMinutes * 60;
      const idx = c ? c.list.findIndex((x) => x.dep >= ready) : -1;
      if (c && idx >= 0) {
        const tr = c.list[idx], nx = c.list[idx + 1];
        segs.push({
          kind: "subway", title: `${l.line}호선 ${c.from} → ${c.to}`, sub: `${dirKo(c.line, c.dir)} · ${c.stops}정거장`,
          minutes: Math.round((tr.arr - t) / 60), start: hhmm(tr.dep), end: hhmm(tr.arr), line: l.line,
          live: `${hhmm(tr.dep)} ${tr.dest}행${nx ? ` · 놓치면 ${hhmm(nx.dep)}` : " · 막차"}`,
        });
        t = tr.arr;
      } else {
        segs.push({ kind: "subway", title: `${l.line}호선 ${l.from} → ${l.to}`, sub: "", minutes: 0, start: hhmm(t), end: "-", line: l.line, live: "오늘 탈 수 있는 열차가 없어요 (운행 종료)", liveLevel: "warn" });
      }
    }
  }
  return { segs, depart: startAt, arrive: t };
}

const summaryOf = (legs: Leg[]) =>
  legs.filter((l) => l.type !== "walk").map((l) => (l.type === "bus" ? `${l.routeNo}번` : `${l.line}호선`)).join(" → ") || "도보";

async function optionsFrom(list: { legs: Leg[]; walkMeters?: number; payment?: number; shape?: RouteShape[] }[]): Promise<RouteOption[]> {
  const clk = kstClock();
  const prof = (await getAll()).profile;
  return Promise.all(list.map(async (o) => {
    const tl = await timeline(o.legs, clk, prof);
    return {
      summary: summaryOf(o.legs),
      totalMinutes: Math.round((tl.arrive - tl.depart) / 60),
      depart: hhmm(tl.depart), arrive: hhmm(tl.arrive),
      transfers: Math.max(0, o.legs.filter((l) => l.type !== "walk").length - 1),
      walkMeters: o.walkMeters, payment: o.payment,
      segments: tl.segs,
      shape: o.shape && o.shape.length === o.legs.length && o.shape.some((x) => x.points.length >= 2) ? o.shape : undefined,
      legs: o.legs as unknown as Record<string, unknown>[],
    };
  }));
}


export async function viewFromCandidates(from: Point, to: Point, cands: Candidate[]): Promise<RouteView> {
  const top = cands.filter((c) => c.supported).sort((a, b) => a.totalMinutes - b.totalMinutes).slice(0, 3);
  const options = (await optionsFrom(top.map((c) => ({ legs: c.legs, walkMeters: c.walkMeters, payment: c.payment, shape: c.shape }))))
    .sort((a, b) => a.totalMinutes - b.totalMinutes);
  return {
    kind: "route", from: from.label, to: to.label, at: hhmm(kstClock().sec), source: "odsay",
    fromPt: { lat: from.lat, lng: from.lng }, toPt: { lat: to.lat, lng: to.lng }, options,
  };
}


export async function viewFromMetro(fromName: string, toName: string): Promise<RouteView | null> {
  const m = metroLegs(fromName, toName);
  if (!m) return null;
  const shape = await metroShape(m.legs);
  const options = await optionsFrom([{ legs: m.legs, shape }]);
  const first = shape?.find((x) => x.points.length)?.points[0];
  const last = shape?.filter((x) => x.points.length).at(-1)?.points.at(-1);
  return {
    kind: "route", from: `${m.from}역`, to: `${m.to}역`, at: hhmm(kstClock().sec), source: "metro",
    fromPt: first ? { lat: first[0], lng: first[1] } : undefined, toPt: last ? { lat: last[0], lng: last[1] } : undefined, options,
  };
}


async function metroShape(legs: Leg[]): Promise<RouteShape[] | undefined> {
  if (!kakaoConfigured()) return undefined;
  const out: RouteShape[] = [];
  for (const l of legs) {
    if (l.type !== "subway") { out.push({ kind: "walk", points: [] }); continue; }
    const st = LINES[l.line as LineNo]?.stations ?? [];
    const a = st.findIndex((x) => x.name === l.from), b = st.findIndex((x) => x.name === l.to);
    if (a < 0 || b < 0) { out.push({ kind: "subway", line: l.line, points: [] }); continue; }
    const names = (a <= b ? st.slice(a, b + 1) : st.slice(b, a + 1).reverse()).map((x) => x.name);
    const pts = await Promise.all(names.map((n) => stationPoint(n, l.line)));
    out.push({ kind: "subway", line: l.line, points: pts.filter((x): x is [number, number] => !!x) });
  }
  // 환승 도보: 앞 역 끝 → 다음 역 시작
  out.forEach((x, i) => {
    if (x.kind === "walk") {
      const p = out[i - 1]?.points.at(-1), q = out[i + 1]?.points[0];
      x.points = [p, q].filter((v): v is [number, number] => !!v);
    }
  });
  return out;
}


export function narrate(v: RouteView) {
  const o = v.options[0];
  if (!o) return "표시할 경로 없음";
  return (
    `[화면에 경로 카드가 표시됨 · ${v.from} → ${v.to} · 지금(${v.at}) 출발 기준]\n` +
    `1순위: ${o.summary} · ${o.depart} 출발 → ${o.arrive} 도착 (${o.totalMinutes}분)\n` +
    o.segments.map((s) => `  - ${s.start}~${s.end} ${s.title} (${s.sub})${s.live ? ` · ${s.live}` : ""}`).join("\n") +
    (v.options.length > 1 ? `\n다른 후보: ${v.options.slice(1).map((x) => `${x.summary} ${x.totalMinutes}분(${x.arrive} 도착)`).join(", ")}` : "")
  );
}
