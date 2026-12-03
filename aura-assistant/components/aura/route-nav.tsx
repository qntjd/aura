"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { LINE_COLOR, type RouteOption, type RouteShape } from "@/lib/route-view";
import { getLocation, getServerLocation, startLocation, subscribeLocation } from "@/lib/location";
import { speakText, stopSpeaking } from "@/lib/tts-client";

/**
 * 따라가기(내비) 모드 — 기울어진 홀로그램 바닥 위에 경로, 가운데 아래쪽에 내 위치 화살표.
 *  - 진행 방향이 항상 위로 오도록 지도가 돈다 (경로 방향 기준)
 *  - 내 위치는 경로 위로 맞춰(스냅) 진행 거리를 계산하고, 50m 넘게 벗어나면 경고
 *  - 위치가 없으면 출발점에서 대기 → "미리 따라가기"로 경로를 재생해 볼 수 있다
 *  - 다음 할 일(정류장까지 몇 m, 몇 번 버스, 어디서 하차)을 위에 보여 주고 바뀔 때 읽어 준다
 */
type Pt = { x: number; y: number }; // 미터: x 동쪽, y 북쪽
type Flat = { pts: Pt[]; cum: number[]; seg: number[]; segEnd: number[]; total: number };

const BUS = "#3d8bff", WALK = "#9fb3d6";
const colorOf = (s: RouteShape) => (s.kind === "subway" ? LINE_COLOR[s.line ?? 1] ?? "#999" : s.kind === "bus" ? BUS : WALK);

function flatten(shape: RouteShape[], o: { lat: number; lng: number }) {
  const k = Math.cos((o.lat * Math.PI) / 180) * 111_320;
  const toXY = (p: [number, number]): Pt => ({ x: (p[1] - o.lng) * k, y: (p[0] - o.lat) * 110_540 });
  const pts: Pt[] = [], seg: number[] = [];
  shape.forEach((s, i) => s.points.forEach((p) => {
    const q = toXY(p), last = pts[pts.length - 1];
    if (last && Math.hypot(q.x - last.x, q.y - last.y) < 0.5) return;
    pts.push(q); seg.push(i);
  }));
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const segEnd = shape.map((_, i) => { let e = 0; seg.forEach((s, j) => { if (s === i) e = cum[j]; }); return e; });
  for (let i = 1; i < segEnd.length; i++) segEnd[i] = Math.max(segEnd[i], segEnd[i - 1]);
  return { flat: { pts, cum, seg, segEnd, total: cum[cum.length - 1] ?? 0 } as Flat, toXY };
}

function at(f: Flat, d: number): Pt {
  const t = Math.min(Math.max(d, 0), f.total);
  let i = 1;
  while (i < f.cum.length - 1 && f.cum[i] < t) i++;
  const a = f.pts[i - 1], b = f.pts[i] ?? a, L = f.cum[i] - f.cum[i - 1] || 1, u = (t - f.cum[i - 1]) / L;
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
}

/** 내 좌표를 경로 위로: 진행 거리, 벗어난 거리 */
function snap(f: Flat, p: Pt, hint: number) {
  let best = { along: 0, off: Infinity };
  for (let i = 1; i < f.pts.length; i++) {
    const a = f.pts[i - 1], b = f.pts[i];
    const vx = b.x - a.x, vy = b.y - a.y, L2 = vx * vx + vy * vy || 1;
    const u = Math.min(1, Math.max(0, ((p.x - a.x) * vx + (p.y - a.y) * vy) / L2));
    const off = Math.hypot(a.x + vx * u - p.x, a.y + vy * u - p.y);
    const along = f.cum[i - 1] + Math.sqrt(L2) * u;
    // 같은 거리면 지난번 위치에 가까운 쪽 (왕복 구간에서 튀지 않게)
    const score = off + Math.abs(along - hint) * 0.02;
    if (score < best.off + Math.abs(best.along - hint) * 0.02) best = { along, off };
  }
  return best;
}

const fmtM = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)}km` : `${Math.max(0, Math.round(m / 10) * 10)}m`);

export function RouteNav({ option, from, to, toLabel, onClose }: {
  option: RouteOption;
  from?: { lat: number; lng: number };
  to?: { lat: number; lng: number };
  toLabel: string;
  onClose: () => void;
}) {
  const shape = useMemo(() => option.shape ?? [], [option.shape]);
  const origin = useMemo(() => {
    const p = shape.find((s) => s.points.length)?.points[0];
    return from ?? (p ? { lat: p[0], lng: p[1] } : { lat: 35.87, lng: 128.6 });
  }, [shape, from]);
  const { flat, toXY } = useMemo(() => flatten(shape, origin), [shape, origin]);

  const loc = useSyncExternalStore(subscribeLocation, getLocation, getServerLocation);
  useEffect(() => { startLocation(); }, []);
  const [playing, setPlaying] = useState(false);
  const [scale, setScale] = useState(1.6); // 화면 px / m
  const [voice, setVoice] = useState(true);
  const [hud, setHud] = useState({ along: 0, off: 0, seg: 0 });

  const gRef = useRef<SVGGElement>(null);
  const trailRef = useRef<SVGPolylineElement>(null);
  const st = useRef({ along: 0, heading: 0, simAlong: 0, last: 0 });

  // Esc 로 닫기
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [onClose]);

  // 프레임마다: 위치 → 스냅 → 방향 → 화면 변환 (React 렌더 없이 직접)
  useEffect(() => {
    let raf = 0;
    const tick = (now: number) => {
      const s = st.current;
      const dt = Math.min(0.1, (now - (s.last || now)) / 1000);
      s.last = now;
      let target = s.along, off = 0;
      if (playing) {
        s.simAlong = Math.min(flat.total, s.simAlong + dt * Math.max(40, flat.total / 40)); // 약 40초에 끝까지
        target = s.simAlong;
        if (s.simAlong >= flat.total) setPlaying(false);
      } else if (loc.status === "ok" && loc.lat != null && loc.lng != null) {
        const r = snap(flat, toXY([loc.lat, loc.lng]), s.along);
        target = r.along; off = r.off;
      }
      s.along += (target - s.along) * (1 - Math.exp(-dt * 6));
      // 앞쪽 30m 방향을 위로
      const p = at(flat, s.along), q = at(flat, s.along + 30);
      if (Math.hypot(q.x - p.x, q.y - p.y) > 1) {
        const h = (Math.atan2(q.x - p.x, q.y - p.y) * 180) / Math.PI;
        let d = h - s.heading;
        d = ((d + 540) % 360) - 180;
        s.heading += d * (1 - Math.exp(-dt * 4));
      }
      gRef.current?.setAttribute("transform", `scale(${scale}) rotate(${-s.heading}) translate(${-p.x} ${p.y})`);
      trailRef.current?.setAttribute("stroke-dasharray", `${s.along} ${flat.total + 1}`);
      // 위 안내는 0.25초마다만 갱신
      if (now - ((s as { hudAt?: number }).hudAt ?? 0) > 250) {
        (s as { hudAt?: number }).hudAt = now;
        let segI = flat.segEnd.findIndex((e) => e > s.along + 3);
        if (segI < 0) segI = shape.length - 1;
        setHud({ along: s.along, off, seg: segI });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [flat, toXY, loc, playing, scale, shape.length]);

  const togglePlay = () => {
    if (!playing && st.current.simAlong >= flat.total - 1) st.current.simAlong = 0;
    if (!playing && st.current.simAlong === 0) st.current.along = 0;
    setPlaying((v) => !v);
  };

  // 다음 할 일
  const segs = option.segments;
  const cur = segs[hud.seg], next = segs[hud.seg + 1];
  const left = Math.max(0, (flat.segEnd[hud.seg] ?? flat.total) - hud.along);
  const remain = Math.max(0, flat.total - hud.along);
  const arrived = remain < 15 && flat.total > 0;
  const instr = arrived
    ? { big: "도착했어요", small: toLabel }
    : !cur ? { big: "경로 안내", small: "" }
    : cur.kind === "walk"
      ? next?.kind === "bus"
        ? { big: `${fmtM(left)} 앞 정류장`, small: `${next.sub.split(" → ")[0]} · ${next.routeNo}번${next.live ? ` · ${next.live}` : ""}` }
        : next?.kind === "subway"
          ? { big: `${fmtM(left)} 앞 역`, small: `${next.title}${next.live ? ` · ${next.live}` : ""}` }
          : { big: `목적지까지 ${fmtM(left)}`, small: toLabel }
      : cur.kind === "bus"
        ? { big: `${fmtM(left)} 후 하차`, small: `${cur.title} · ${cur.sub.split(" → ")[1] ?? ""}에서 내려요` }
        : { big: `${fmtM(left)} 후 하차`, small: `${cur.title} · ${cur.sub}` };
  const level = (cur?.kind === "walk" && left < 60 && next) || (cur && cur.kind !== "walk" && left < 400) ? "soon" : "";
  const offRoute = !playing && loc.status === "ok" && hud.off > 50;

  // 단계가 바뀌면 읽어 주기
  const spoken = useRef("");
  useEffect(() => {
    const key = arrived ? "arrived" : `${hud.seg}`;
    if (!voice || key === spoken.current) return;
    spoken.current = key;
    speakText(arrived ? `${toLabel}에 도착했어요` : `${instr.big.replace(/m/g, "미터").replace(/km/g, "킬로미터")}. ${instr.small}`);
  }, [hud.seg, arrived, voice, instr.big, instr.small, toLabel]);
  useEffect(() => () => stopSpeaking(), []);

  // 그리기 (월드 좌표: svg y = -북쪽)
  const poly = (s: RouteShape) => s.points.map((p) => { const q = toXY(p); return `${q.x.toFixed(1)},${(-q.y).toFixed(1)}`; }).join(" ");
  const all = flat.pts.map((q) => `${q.x.toFixed(1)},${(-q.y).toFixed(1)}`).join(" ");
  const w = (px: number) => px / scale; // 화면 px 두께 → 월드 단위
  const end = to ? toXY([to.lat, to.lng]) : flat.pts[flat.pts.length - 1];
  const bb = flat.pts.reduce((b, p) => ({ x0: Math.min(b.x0, p.x), x1: Math.max(b.x1, p.x), y0: Math.min(b.y0, p.y), y1: Math.max(b.y1, p.y) }), { x0: 0, x1: 0, y0: 0, y1: 0 });

  return (
    <div className="holo-nav fixed inset-0 z-50" role="dialog" aria-label="경로 따라가기">
      {/* 3D 바닥 */}
      <div className="holo-nav-stage absolute inset-0 overflow-hidden" aria-hidden>
        <div className="holo-nav-plane">
          <svg viewBox="-900 -900 1800 1800" width="1800" height="1800">
            <defs>
              <pattern id="nav-grid" width="40" height="40" patternUnits="userSpaceOnUse">
                <path d="M40 0H0V40" fill="none" stroke="var(--accent)" strokeOpacity="0.16" strokeWidth={w(1)} />
              </pattern>
              <filter id="nav-glow" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation={w(5)} /></filter>
            </defs>
            <g ref={gRef}>
              <rect x={bb.x0 - 3000} y={-bb.y1 - 3000} width={bb.x1 - bb.x0 + 6000} height={bb.y1 - bb.y0 + 6000} fill="url(#nav-grid)" />
              {shape.map((s, i) => s.points.length >= 2 && (
                <g key={i}>
                  <polyline points={poly(s)} fill="none" stroke={colorOf(s)} strokeWidth={w(16)} strokeOpacity="0.28" filter="url(#nav-glow)" strokeLinecap="round" strokeLinejoin="round" />
                  <polyline points={poly(s)} fill="none" stroke={colorOf(s)} strokeWidth={w(s.kind === "walk" ? 4 : 7)} strokeDasharray={s.kind === "walk" ? `${w(6)} ${w(8)}` : undefined} strokeLinecap="round" strokeLinejoin="round" />
                </g>
              ))}
              {/* 지나온 길은 어둡게 */}
              <polyline ref={trailRef} points={all} fill="none" stroke="rgb(8 12 22)" strokeOpacity="0.75" strokeWidth={w(9)} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={`0 ${flat.total + 1}`} />
              {shape.map((s, i) => i > 0 && s.kind !== "walk" && s.points[0] && (() => { const q = toXY(s.points[0]); return (
                <g key={`n${i}`}><circle cx={q.x} cy={-q.y} r={w(11)} fill={colorOf(s)} opacity="0.25" /><circle cx={q.x} cy={-q.y} r={w(6)} fill={colorOf(s)} stroke="#fff" strokeWidth={w(2)} /></g>
              ); })())}
              {end && (
                <g>
                  <circle cx={end.x} cy={-end.y} r={w(26)} fill="none" stroke="var(--accent)" strokeWidth={w(2)} className="holo-ping" />
                  <circle cx={end.x} cy={-end.y} r={w(9)} fill="var(--accent)" />
                </g>
              )}
            </g>
            {/* 내 위치 (바닥에 누운 화살표, 항상 가운데) */}
            <g className="holo-me">
              <circle r="46" fill="var(--accent)" opacity="0.12" />
              <circle r="26" fill="none" stroke="var(--accent)" strokeOpacity="0.5" strokeWidth="2" className="holo-ping" />
              <path d="M0 -30 L20 22 L0 11 L-20 22 Z" fill="#eaf6ff" stroke="var(--accent)" strokeWidth="3" strokeLinejoin="round" />
            </g>
          </svg>
        </div>
        <div className="holo-nav-horizon" />
        <span className="holo-scan" />
      </div>

      {/* 위: 다음 할 일 */}
      <div className={`holo-nav-banner absolute inset-x-3 top-3 z-[2] mx-auto max-w-lg rounded-2xl px-4 py-3 sm:top-5 ${level} ${arrived ? "done" : ""}`} aria-live="polite">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-[18px] font-bold" style={{ background: cur ? (cur.kind === "subway" ? LINE_COLOR[cur.line ?? 1] : cur.kind === "bus" ? BUS : "rgb(20 30 48)") : "rgb(20 30 48)", color: cur?.kind === "walk" ? "#cfe3ff" : "#06101c" }}>
            {arrived ? "◎" : cur?.kind === "walk" ? "↑" : cur?.kind === "bus" ? "B" : cur?.line ?? "•"}
          </span>
          <div className="min-w-0 flex-1">
            <div className="holo-num text-[22px] font-bold leading-tight">{instr.big}</div>
            <div className="truncate text-[13px] text-fg/80">{instr.small}</div>
          </div>
        </div>
        {offRoute && <div className="mt-2 rounded-lg bg-[rgb(245_181_68/0.15)] px-2.5 py-1.5 text-[12.5px] font-medium text-[#f5b544]">경로에서 {fmtM(hud.off)} 벗어났어요</div>}
        {loc.status !== "ok" && !playing && !arrived && (
          <div className="mt-2 text-[12px] text-mute">
            {loc.status === "denied" ? "위치 권한이 꺼져 있어 출발점에서 보여 줘요." : "위치를 찾는 중이에요."} 아래 ▶ 로 경로를 미리 따라가 볼 수 있어요.
          </div>
        )}
      </div>

      {/* 아래: 남은 거리 + 조작 */}
      <div className="holo-nav-bar absolute inset-x-3 bottom-3 z-[2] mx-auto flex max-w-lg items-center gap-2 rounded-2xl px-3 py-2.5 pb-[max(10px,env(safe-area-inset-bottom))] sm:bottom-5">
        <div className="min-w-0 flex-1 pl-1">
          <div className="text-[15px] font-semibold"><span className="holo-text">{option.arrive}</span> 도착 · 남은 {fmtM(remain)}</div>
          <div className="truncate text-[11.5px] text-mute">{option.summary} → {toLabel}</div>
        </div>
        <button type="button" className="holo-mapbtn grid h-9 w-9 place-items-center rounded-xl text-[15px]" onClick={() => setScale((s) => Math.min(6, s * 1.4))} aria-label="확대">+</button>
        <button type="button" className="holo-mapbtn grid h-9 w-9 place-items-center rounded-xl text-[15px]" onClick={() => setScale((s) => Math.max(0.25, s / 1.4))} aria-label="축소">−</button>
        <button type="button" className="holo-mapbtn grid h-9 w-9 place-items-center rounded-xl text-[13px]" onClick={() => { setVoice((v) => !v); stopSpeaking(); }} aria-pressed={voice} aria-label="음성 안내">{voice ? "🔊" : "🔇"}</button>
        <button type="button" className="holo-mapbtn grid h-9 w-9 place-items-center rounded-xl text-[13px]" onClick={togglePlay} aria-label={playing ? "미리보기 멈춤" : "경로 미리 따라가기"} title="경로 미리 따라가기">{playing ? "❚❚" : "▶"}</button>
        <button type="button" className="holo-save rounded-xl px-3.5 py-2 text-[12.5px] font-semibold" onClick={onClose}>종료</button>
      </div>
    </div>
  );
}
