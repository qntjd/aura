"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { LINE_COLOR, type LatLng, type RouteShape } from "@/lib/route-view";

/**
 * 경로 카드 안 지도.
 *  - NEXT_PUBLIC_KAKAO_JS_KEY 가 있으면 카카오 지도(타일을 어둡게 반전해 홀로그램 톤) 위에 구간 선
 *  - 키가 없거나 지도를 못 불러오면 빛나는 선으로 그린 홀로그램 경로도(SVG)
 * 구간 색: 버스 파랑, 지하철 호선 색, 도보 점선. focus 가 있으면 그 구간으로 화면을 맞추고 나머지는 흐리게.
 */
const JS_KEY = process.env.NEXT_PUBLIC_KAKAO_JS_KEY ?? "";
const BUS = "#3d8bff";
const WALK = "#9fb3d6";
const colorOf = (s: RouteShape) => (s.kind === "subway" ? LINE_COLOR[s.line ?? 1] ?? "#999" : s.kind === "bus" ? BUS : WALK);

/* ---------------- 카카오 SDK (최소 타입) ---------------- */
type KLatLng = object;
type KMap = { setBounds(b: KBounds, t?: number, r?: number, b2?: number, l?: number): void; relayout(): void; getLevel(): number; setLevel(l: number, o?: object): void };
type KBounds = { extend(p: KLatLng): void };
type KOverlay = { setMap(m: KMap | null): void };
type KakaoNS = {
  maps: {
    load(cb: () => void): void;
    LatLng: new (lat: number, lng: number) => KLatLng;
    Map: new (el: HTMLElement, o: object) => KMap;
    LatLngBounds: new () => KBounds;
    Polyline: new (o: object) => KOverlay;
    CustomOverlay: new (o: object) => KOverlay;
  };
};
let sdk: Promise<KakaoNS> | null = null;
function loadKakao(): Promise<KakaoNS> {
  if (!JS_KEY) return Promise.reject(new Error("no key"));
  const w = window as unknown as { kakao?: KakaoNS };
  if (w.kakao?.maps) return new Promise((ok) => w.kakao!.maps.load(() => ok(w.kakao!)));
  sdk ??= new Promise<KakaoNS>((ok, fail) => {
    const s = document.createElement("script");
    s.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(JS_KEY)}&autoload=false`;
    s.async = true;
    const t = setTimeout(() => fail(new Error("timeout")), 8000);
    s.onload = () => {
      clearTimeout(t);
      const k = (window as unknown as { kakao?: KakaoNS }).kakao;
      if (!k?.maps) return fail(new Error("sdk"));
      k.maps.load(() => ok(k));
    };
    s.onerror = () => { clearTimeout(t); fail(new Error("load")); };
    document.head.appendChild(s);
  }).catch((e) => { sdk = null; throw e; });
  return sdk;
}

const dot = (color: string, label?: string, big = false) =>
  `<div class="holo-pin${big ? " big" : ""}" style="--c:${color}">${label ? `<span>${label}</span>` : ""}</div>`;

export type MapCtl = { zoom(d: number): void; reset(): void };

function KakaoLayer({ shape, from, to, focus, onFail, ctlRef }: { shape: RouteShape[]; from?: LatLng; to?: LatLng; focus: number | null; onFail: () => void; ctlRef: React.RefObject<MapCtl | null> }) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<{ k: KakaoNS; map: KMap; lines: KOverlay[][] } | null>(null);

  useEffect(() => {
    let dead = false;
    const objs: KOverlay[] = [];
    loadKakao().then((k) => {
      if (dead || !el.current) return;
      const L = (p: [number, number]) => new k.maps.LatLng(p[0], p[1]);
      const all = shape.flatMap((s) => s.points);
      if (from) all.unshift([from.lat, from.lng]);
      if (to) all.push([to.lat, to.lng]);
      if (!all.length) return onFail();
      const map = new k.maps.Map(el.current, { center: L(all[0]), level: 6, draggable: true, scrollwheel: true, disableDoubleClickZoom: false });
      const lines = shape.map((s) => {
        if (s.points.length < 2) return [];
        const path = s.points.map(L);
        const c = colorOf(s);
        const glow = new k.maps.Polyline({ path, strokeWeight: 11, strokeColor: c, strokeOpacity: 0.22, strokeStyle: "solid" });
        const line = new k.maps.Polyline({ path, strokeWeight: s.kind === "walk" ? 3 : 5, strokeColor: c, strokeOpacity: 0.95, strokeStyle: s.kind === "walk" ? "shortdash" : "solid" });
        glow.setMap(map); line.setMap(map);
        return [glow, line];
      });
      // 갈아타는 곳 점 + 출발·도착
      shape.forEach((s, i) => {
        if (i > 0 && s.kind !== "walk" && s.points[0]) {
          const o = new k.maps.CustomOverlay({ position: L(s.points[0]), content: dot(colorOf(s)), yAnchor: 0.5, xAnchor: 0.5 });
          o.setMap(map); objs.push(o);
        }
      });
      const a = from ? ([from.lat, from.lng] as [number, number]) : shape.find((s) => s.points.length)?.points[0];
      const b = to ? ([to.lat, to.lng] as [number, number]) : shape.filter((s) => s.points.length).at(-1)?.points.at(-1);
      if (a) { const o = new k.maps.CustomOverlay({ position: L(a), content: dot("#ffffff", "출발", true), yAnchor: 0.5 }); o.setMap(map); objs.push(o); }
      if (b) { const o = new k.maps.CustomOverlay({ position: L(b), content: dot("var(--accent)", "도착", true), yAnchor: 0.5 }); o.setMap(map); objs.push(o); }
      const bounds = new k.maps.LatLngBounds();
      all.forEach((p) => bounds.extend(L(p)));
      map.setBounds(bounds, 24, 24, 24, 24);
      mapRef.current = { k, map, lines };
      objs.push(...lines.flat());
      ctlRef.current = {
        zoom: (d) => map.setLevel(Math.min(12, Math.max(1, map.getLevel() - d)), { animate: true }),
        reset: () => map.setBounds(bounds, 24, 24, 24, 24),
      };
    }).catch(() => { if (!dead) onFail(); });
    return () => { dead = true; objs.forEach((o) => o.setMap(null)); mapRef.current = null; ctlRef.current = null; };
  }, [shape, from, to, onFail, ctlRef]);

  // 구간 선택 → 그 구간으로 화면 맞추고 나머지는 흐리게
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    const { k, map } = m;
    const pts = focus != null ? shape[focus]?.points ?? [] : shape.flatMap((s) => s.points);
    if (pts.length) {
      const bounds = new k.maps.LatLngBounds();
      pts.forEach((p) => bounds.extend(new k.maps.LatLng(p[0], p[1])));
      map.setBounds(bounds, 30, 30, 30, 30);
    }
    el.current?.style.setProperty("--dim", focus != null ? "1" : "0");
  }, [focus, shape]);

  return <div ref={el} className="holo-map-tiles absolute inset-0" />;
}

/* ---------------- SVG 홀로그램 경로도 (키가 없을 때) ---------------- */
function SvgLayer({ shape, from, to, focus, ctlRef }: { shape: RouteShape[]; from?: LatLng; to?: LatLng; focus: number | null; ctlRef: React.RefObject<MapCtl | null> }) {
  const W = 360, H = 170, PAD = 22;
  // 확대·이동: 휠 / 끌기 / +- 버튼 (구간을 바꾸면 처음으로)
  const [zv, setZv] = useState({ z: 1, dx: 0, dy: 0, f: focus });
  const view = zv.f === focus ? zv : { z: 1, dx: 0, dy: 0, f: focus };
  const svgRef = useRef<SVGSVGElement>(null);
  const zoomBy = (f: number) => setZv((v) => {
    const cur = v.f === focus ? v : { z: 1, dx: 0, dy: 0, f: focus };
    const z = Math.min(8, Math.max(1, cur.z * f));
    return { ...cur, z, dx: cur.dx * (z / cur.z), dy: cur.dy * (z / cur.z) };
  });
  useEffect(() => {
    ctlRef.current = { zoom: (d) => zoomBy(d > 0 ? 1.6 : 1 / 1.6), reset: () => setZv({ z: 1, dx: 0, dy: 0, f: focus }) };
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.25 : 0.8); };
    el.addEventListener("wheel", onWheel, { passive: false });
    let drag: { x: number; y: number } | null = null;
    const down = (e: PointerEvent) => { drag = { x: e.clientX, y: e.clientY }; el.setPointerCapture(e.pointerId); };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      const r = el.getBoundingClientRect(), k = W / r.width;
      const ddx = (e.clientX - drag.x) * k, ddy = (e.clientY - drag.y) * k;
      drag = { x: e.clientX, y: e.clientY };
      setZv((v) => { const cur = v.f === focus ? v : { z: 1, dx: 0, dy: 0, f: focus }; return { ...cur, dx: cur.dx + ddx, dy: cur.dy + ddy }; });
    };
    const up = () => { drag = null; };
    el.addEventListener("pointerdown", down); el.addEventListener("pointermove", move); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
    return () => {
      el.removeEventListener("wheel", onWheel); el.removeEventListener("pointerdown", down); el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up); ctlRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, ctlRef]);
  const proj = useMemo(() => {
    // 구간을 고르면 그 구간에 맞춰 확대
    const fp = focus != null ? shape[focus]?.points ?? [] : [];
    const all = fp.length >= 2 ? [...fp] : shape.flatMap((s) => s.points);
    if (fp.length < 2 && from) all.push([from.lat, from.lng]);
    if (fp.length < 2 && to) all.push([to.lat, to.lng]);
    if (!all.length) return null;
    const k = Math.cos((all[0][0] * Math.PI) / 180);
    const xs = all.map((p) => p[1] * k), ys = all.map((p) => p[0]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const sc = Math.min((W - PAD * 2) / Math.max(x1 - x0, 1e-4), (H - PAD * 2) / Math.max(y1 - y0, 1e-4));
    const ox = (W - (x1 - x0) * sc) / 2, oy = (H - (y1 - y0) * sc) / 2;
    return (p: [number, number]) => [ox + (p[1] * k - x0) * sc, H - (oy + (p[0] - y0) * sc)] as const;
  }, [shape, from, to, focus]);
  if (!proj) return null;
  const P = (p: [number, number]) => proj(p).map((v) => v.toFixed(1)).join(",");
  const a = from ? ([from.lat, from.lng] as [number, number]) : shape.find((s) => s.points.length)?.points[0];
  const b = to ? ([to.lat, to.lng] as [number, number]) : shape.filter((s) => s.points.length).at(-1)?.points.at(-1);
  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 h-full w-full cursor-grab touch-none active:cursor-grabbing" preserveAspectRatio="xMidYMid meet" aria-hidden key={focus ?? "all"}>
      <defs>
        <pattern id="holo-grid" width="18" height="18" patternUnits="userSpaceOnUse">
          <path d="M18 0H0V18" fill="none" stroke="var(--accent)" strokeOpacity="0.12" strokeWidth="0.6" />
        </pattern>
        <filter id="holo-glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.4" /></filter>
      </defs>
      <rect width={W} height={H} fill="url(#holo-grid)" />
      <g transform={`translate(${W / 2 + view.dx} ${H / 2 + view.dy}) scale(${view.z}) translate(${-W / 2} ${-H / 2})`} style={{ transition: "transform .25s ease-out" }}>
      {shape.map((s, i) => {
        if (s.points.length < 2) return null;
        const pts = s.points.map(P).join(" ");
        const c = colorOf(s);
        const dim = focus != null && focus !== i ? 0.22 : 1;
        return (
          <g key={i} opacity={dim} className="holo-path" style={{ animationDelay: `${200 + i * 160}ms` }}>
            <polyline points={pts} fill="none" stroke={c} strokeWidth="7" strokeOpacity="0.35" filter="url(#holo-glow)" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            <polyline points={pts} fill="none" stroke={c} strokeWidth={s.kind === "walk" ? 1.6 : 2.6} strokeDasharray={s.kind === "walk" ? "3 4" : undefined} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            {s.kind !== "walk" && s.points.map((p, j) => { const [x, y] = proj(p); return <circle key={j} cx={x} cy={y} r="1.3" fill={c} opacity="0.8" />; })}
          </g>
        );
      })}
      {a && (() => { const [x, y] = proj(a); return <g><circle cx={x} cy={y} r="5" fill="#fff" filter="url(#holo-glow)" /><circle cx={x} cy={y} r="3.2" fill="#fff" /><text x={x + 7} y={y - 6} className="holo-svg-label">출발</text></g>; })()}
      {b && (() => { const [x, y] = proj(b); return <g><circle cx={x} cy={y} r="8" fill="none" stroke="var(--accent)" strokeWidth="1.5" className="holo-ping" /><circle cx={x} cy={y} r="3.6" fill="var(--accent)" /><text x={x + 7} y={y - 6} className="holo-svg-label">도착</text></g>; })()}
      </g>
    </svg>
  );
}

export function RouteMap({ shape, from, to, focus, onNav }: { shape?: RouteShape[]; from?: LatLng; to?: LatLng; focus: number | null; onNav?: () => void }) {
  const [fallback, setFallback] = useState(!JS_KEY);
  const onFail = useMemo(() => () => setFallback(true), []);
  const ctlRef = useRef<MapCtl | null>(null);
  if (!shape?.some((s) => s.points.length >= 2)) return null;
  const btn = "holo-mapbtn grid h-7 w-7 place-items-center rounded-lg text-[14px] leading-none";
  return (
    <div className="holo-map relative mt-3 h-[188px] overflow-hidden rounded-2xl">
      {fallback
        ? <SvgLayer shape={shape} from={from} to={to} focus={focus} ctlRef={ctlRef} />
        : <KakaoLayer shape={shape} from={from} to={to} focus={focus} onFail={onFail} ctlRef={ctlRef} />}
      <span className="holo-map-scan" aria-hidden />
      <span className="pointer-events-none absolute left-2.5 top-2 z-[3] font-[family-name:var(--font-mono)] text-[9px] tracking-[0.25em]" style={{ color: "var(--accent)" }}>
        {fallback ? "◈ ROUTE MAP" : "◈ MAP · KAKAO"}
      </span>
      <div className="absolute right-2 top-2 z-[4] flex flex-col gap-1">
        <button type="button" className={btn} onClick={() => ctlRef.current?.zoom(1)} aria-label="지도 확대">+</button>
        <button type="button" className={btn} onClick={() => ctlRef.current?.zoom(-1)} aria-label="지도 축소">−</button>
        <button type="button" className={btn} onClick={() => ctlRef.current?.reset()} aria-label="전체 경로 보기" title="전체 경로">⤢</button>
      </div>
      {onNav && (
        <button type="button" onClick={onNav} className="holo-navbtn absolute bottom-2 right-2 z-[4] flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] font-semibold">
          <svg width="10" height="12" viewBox="0 0 10 12" aria-hidden><path d="M5 0 10 12 5 9 0 12Z" fill="currentColor" /></svg>
          따라가기
        </button>
      )}
    </div>
  );
}
