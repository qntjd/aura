"use client";

import { useEffect, useRef, useState } from "react";
import { LINE_COLOR, type RouteOption, type RouteSegment, type RouteView } from "@/lib/route-view";
import { createPortal } from "react-dom";
import { RouteMap } from "./route-map";
import { RouteNav } from "./route-nav";

/**
 * 경로 카드 — 넓은 화면은 오른쪽에 휴대폰 모양, 휴대폰은 아래에서 올라오는 시트.
 * AURA가 경로 도구를 실제로 실행했을 때만 뜬다. 구간별 시각·실시간 정보와 "이 경로 저장".
 */
const BUS = "#3d8bff";
const WALK = "rgb(150 165 195 / 0.55)";
const segColor = (s: RouteSegment) => (s.kind === "subway" ? LINE_COLOR[s.line ?? 1] ?? "#999" : s.kind === "bus" ? BUS : WALK);

function nowHM() {
  const d = new Date(Date.now() + 9 * 3600e3);
  return `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

function SegIcon({ s }: { s: RouteSegment }) {
  const c = segColor(s);
  const label = s.kind === "subway" ? String(s.line ?? "") : s.kind === "bus" ? "B" : "";
  return (
    <span
      className="relative z-[1] grid h-7 w-7 shrink-0 place-items-center rounded-full text-[11px] font-bold"
      style={{
        background: s.kind === "walk" ? "rgb(10 16 28 / 0.6)" : c, color: s.kind === "walk" ? "rgb(200 215 240)" : "#06101c",
        border: s.kind === "walk" ? `1.5px dashed ${WALK}` : "none", boxShadow: s.kind === "walk" ? undefined : `0 0 14px -2px ${c}`,
      }}
      aria-hidden
    >
      {s.kind === "walk" ? (
        <svg width="12" height="14" viewBox="0 0 12 14" fill="currentColor"><circle cx="7" cy="1.8" r="1.6" /><path d="M5.2 4.4 3 5.6 2.2 8.4h1.4l.6-2 1-.5-1 4.6L2 13.6h1.6l1.8-2.6.6-1.8 1.6 1.8.6 2.6h1.5L9 10.4 7.4 8.6 8 6l.8 1.6 2 .8V7l-1.4-.6L8.4 4.6 7 4z" /></svg>
      ) : label}
    </span>
  );
}

/**
 * 구체 → 카드로 뻗는 투사광 (넓은 화면). 구체 위치는 scene.tsx 의 경로 모드 카메라 오프셋과 같은 식으로 계산.
 */
function Beam({ panelOpen }: { panelOpen: boolean }) {
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const f = () => setBox({ w: innerWidth, h: innerHeight });
    f();
    addEventListener("resize", f);
    return () => removeEventListener("resize", f);
  }, []);
  if (!box || box.w < 1024) return null;
  const { w, h } = box;
  const panel = Math.min(440, w * 0.34) + 24;
  const card = 400 + (panelOpen ? panel : 0) + w * 0.06;
  const ox = Math.min(card / 2 + w * 0.08, w * 0.36);
  const cx = w / 2 - ox, cy = h / 2 + h * 0.02 - h * 0.07 * 0; // 구체 중심
  const right = panelOpen ? panel + 24 : w * 0.06;
  const cardL = w - right - 392 + 24; // 카드 왼쪽 가장자리 (기울어진 만큼 안쪽)
  const ch = Math.min(780, h * 0.86);
  const top = h / 2 - ch / 2 + 30, bot = h / 2 + ch / 2 - 30;
  return (
    <svg className="holo-beam pointer-events-none fixed inset-0 z-[25]" width={w} height={h} aria-hidden>
      <defs>
        <linearGradient id="beam-g" x1={cx} y1={cy} x2={cardL} y2={cy} gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--accent)" stopOpacity="0.5" />
          <stop offset="0.6" stopColor="var(--accent)" stopOpacity="0.08" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0.16" />
        </linearGradient>
      </defs>
      <polygon points={`${cx},${cy - 6} ${cardL},${top} ${cardL},${bot} ${cx},${cy + 6}`} fill="url(#beam-g)" />
      <line x1={cx} y1={cy} x2={cardL} y2={top} stroke="var(--accent)" strokeOpacity="0.35" strokeWidth="1" />
      <line x1={cx} y1={cy} x2={cardL} y2={bot} stroke="var(--accent)" strokeOpacity="0.35" strokeWidth="1" />
      <circle cx={cx} cy={cy} r="5" fill="var(--accent)" className="holo-emitter" />
    </svg>
  );
}

export function RouteSheet({ view, onClose, onSave, panelOpen }: {
  view: RouteView;
  onClose: () => void;
  onSave: (o: RouteOption) => Promise<boolean>;
  panelOpen: boolean;
}) {
  const [sel, setSel] = useState(0);
  const [focus, setFocus] = useState<number | null>(null); // 지도에서 강조할 구간
  const [nav, setNav] = useState(false); // 따라가기(내비) 화면
  const [saved, setSaved] = useState<Record<number, boolean>>({});
  const [clock, setClock] = useState(nowHM);
  const tiltRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setInterval(() => setClock(nowHM()), 15_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(".holo-nav")) onClose(); };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);

  // 마우스를 따라 살짝 기울어지는 3D (넓은 화면, 움직임 줄이기 설정이면 고정)
  useEffect(() => {
    const el = tiltRef.current;
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches || innerWidth < 1024) return;
    let tx = 0, ty = 0, cx = 0, cy = 0, raf = 0;
    const onMove = (e: PointerEvent) => {
      tx = (e.clientX / innerWidth - 0.5) * 2;
      ty = (e.clientY / innerHeight - 0.5) * 2;
    };
    const loop = () => {
      cx += (tx - cx) * 0.06;
      cy += (ty - cy) * 0.06;
      el.style.setProperty("--ry", `${-16 + cx * 7}deg`);
      el.style.setProperty("--rx", `${4 - cy * 5}deg`);
      el.style.setProperty("--gx", `${50 + cx * 30}%`);
      raf = requestAnimationFrame(loop);
    };
    addEventListener("pointermove", onMove);
    raf = requestAnimationFrame(loop);
    return () => { removeEventListener("pointermove", onMove); cancelAnimationFrame(raf); };
  }, []);

  const o = view.options[Math.min(sel, view.options.length - 1)];
  const total = o ? Math.max(1, o.segments.reduce((a, s) => a + Math.max(1, s.minutes), 0)) : 1;

  return (
    <>
      <Beam panelOpen={panelOpen} />
      {nav && o?.shape && createPortal(
        <RouteNav option={o} from={view.fromPt} to={view.toPt} toLabel={view.to} onClose={() => setNav(false)} />,
        document.body,
      )}
      <div
        className={`holo-stage fixed z-30 max-lg:inset-x-0 max-lg:bottom-0 max-lg:h-[64svh] lg:top-1/2 lg:h-[min(780px,86svh)] lg:w-[392px] lg:-translate-y-1/2 ${
          panelOpen ? "lg:right-[calc(min(440px,34vw)+48px)]" : "lg:right-[6vw]"
        }`}
        role="dialog"
        aria-label={`${view.from}에서 ${view.to} 경로`}
      >
        <div ref={tiltRef} className="holo-tilt h-full">
          <div className="holo-card relative flex h-full flex-col max-lg:rounded-t-[28px] lg:rounded-[44px]">
            {/* 홀로그램 효과 층: 주사선, 흐르는 빛 띠, 모서리 괄호, 아래 투사 받침 */}
            <span className="holo-scan" aria-hidden />
            <span className="holo-sweep" aria-hidden />
            <span className="holo-glare" aria-hidden />
            <span className="holo-corner tl" aria-hidden /><span className="holo-corner tr" aria-hidden />
            <span className="holo-corner bl" aria-hidden /><span className="holo-corner br" aria-hidden />

            <div className="holo-content relative flex h-full flex-col overflow-hidden max-lg:rounded-t-[28px] lg:rounded-[44px]">
              {/* 상태 표시줄 + 아일랜드 (넓은 화면) */}
              <div className="holo-z1 relative hidden h-11 shrink-0 items-center justify-between px-7 font-[family-name:var(--font-mono)] text-[12px] font-semibold lg:flex">
                <span className="holo-text">{clock}</span>
                <span className="absolute left-1/2 top-2.5 h-[24px] w-[90px] -translate-x-1/2 rounded-full border holo-island" aria-hidden />
                <span className="holo-text flex items-center gap-1.5" aria-hidden>
                  <span className="flex items-end gap-[2px]">{[4, 6, 8, 10].map((hh) => <i key={hh} className="block w-[3px] rounded-sm bg-current" style={{ height: hh }} />)}</span>
                  <span className="relative h-[11px] w-[22px] rounded-[3px] border border-current"><i className="absolute inset-[1.5px] right-[5px] rounded-[1px] bg-current" /></span>
                </span>
              </div>
              <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full lg:hidden" style={{ background: "color-mix(in oklab, var(--accent) 50%, transparent)" }} aria-hidden />

              {/* 머리 */}
              <div className="holo-z2 flex items-start gap-3 px-5 pb-3 pt-2">
                <div className="min-w-0 flex-1">
                  <div className="holo-text font-[family-name:var(--font-mono)] text-[10px] tracking-[0.3em]">◈ ROUTE PROJECTION · {view.at}</div>
                  <div className="mt-1.5 flex items-center gap-2 text-[16px] font-medium">
                    <span className="truncate">{view.from}</span>
                    <svg width="18" height="10" viewBox="0 0 18 10" className="holo-text shrink-0" aria-hidden><path d="M0 5h16M12 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
                    <span className="truncate">{view.to}</span>
                  </div>
                </div>
                <button type="button" onClick={onClose} aria-label="경로 닫기" className="holo-btn grid h-8 w-8 shrink-0 place-items-center rounded-full text-[13px]">✕</button>
              </div>

              {/* 후보 탭 */}
              {view.options.length > 1 && (
                <div className="holo-z2 flex gap-1.5 overflow-x-auto px-5 pb-3 [scrollbar-width:none]" role="tablist">
                  {view.options.map((x, i) => (
                    <button
                      key={i} type="button" role="tab" aria-selected={i === sel} onClick={() => { setSel(i); setFocus(null); }}
                      className={`holo-chip shrink-0 rounded-full px-3 py-1 text-[12px] ${i === sel ? "on" : ""}`}
                    >
                      {x.totalMinutes}분 · {x.summary}
                    </button>
                  ))}
                </div>
              )}

              {o ? (
                <div key={sel} className="holo-z3 min-h-0 flex-1 overflow-y-auto px-5 pb-4 [scrollbar-width:thin]">
                  {/* 요약 */}
                  <div className="flex items-end gap-3">
                    <div className="holo-num font-[family-name:var(--font-display)] text-[44px] font-bold leading-none">{o.totalMinutes}<span className="ml-0.5 text-[16px] font-medium opacity-70">분</span></div>
                    <div className="pb-1 text-[13px] leading-5">
                      <div><b>{o.depart}</b> 출발 → <b className="holo-text">{o.arrive}</b> 도착</div>
                      <div className="text-[11.5px] text-mute">
                        환승 {o.transfers}회{o.walkMeters ? ` · 도보 ${o.walkMeters}m` : ""}{o.payment ? ` · ${o.payment.toLocaleString()}원` : ""}
                      </div>
                    </div>
                  </div>

                  {/* 구간 막대 */}
                  <div className="mt-3.5 flex h-[22px] gap-[3px]" aria-hidden>
                    {o.segments.map((s, i) => (
                      <div key={i} className="route-bar holo-bar grid min-w-[18px] place-items-center rounded-[6px] text-[10px] font-semibold"
                        style={{ flexGrow: Math.max(1, s.minutes) / total, ["--c" as string]: segColor(s), animationDelay: `${300 + i * 90}ms` }}>
                        {s.minutes >= 3 ? s.minutes : ""}
                      </div>
                    ))}
                  </div>

                  {/* 지도 (구간을 누르면 그 구간으로) */}
                  <RouteMap shape={o.shape} from={view.fromPt} to={view.toPt} focus={focus} onNav={() => setNav(true)} />

                  {/* 구간 타임라인 */}
                  <ol className="relative mt-4">
                    {o.segments.map((s, i) => (
                      <li
                        key={i}
                        className={`route-seg holo-seg relative flex gap-3 pb-4 ${o.shape ? "cursor-pointer" : ""} ${focus === i ? "on" : ""}`}
                        style={{ animationDelay: `${450 + i * 150}ms` }}
                        {...(o.shape ? {
                          role: "button", tabIndex: 0, "aria-pressed": focus === i,
                          onClick: () => setFocus((f) => (f === i ? null : i)),
                          onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setFocus((f) => (f === i ? null : i)); } },
                        } : {})}
                      >
                        {i < o.segments.length - 1 && (
                          <span className="holo-rail absolute left-[13px] top-7 bottom-0 w-[2px]" style={{ ["--c" as string]: segColor(s), ...(s.kind === "walk" ? { background: `repeating-linear-gradient(${WALK} 0 3px, transparent 3px 7px)` } : {}) }} aria-hidden />
                        )}
                        <SegIcon s={s} />
                        <div className="min-w-0 flex-1 pt-0.5">
                          <div className="flex items-baseline gap-2">
                            <span className="truncate text-[14px] font-medium">{s.title}</span>
                            <span className="ml-auto shrink-0 font-[family-name:var(--font-mono)] text-[11.5px] text-mute">{s.start}{s.end !== s.start ? `–${s.end}` : ""}</span>
                          </div>
                          {s.sub && <div className="mt-0.5 truncate text-[12px] text-mute">{s.sub}</div>}
                          {s.live && (
                            <div
                              className="holo-live mt-1.5 inline-block rounded-md px-2 py-[3px] text-[11.5px] font-medium"
                              style={{ ["--c" as string]: s.liveLevel === "warn" ? "#f5b544" : s.kind === "walk" ? "var(--accent)" : segColor(s) }}
                            >
                              {s.kind === "bus" && s.liveLevel !== "warn" ? <span className="holo-dot" aria-hidden /> : null}{s.live}
                            </div>
                          )}
                        </div>
                      </li>
                    ))}
                    <li className="route-seg flex items-center gap-3" style={{ animationDelay: `${450 + o.segments.length * 150}ms` }}>
                      <span className="holo-goal grid h-7 w-7 place-items-center rounded-full border-2" aria-hidden>
                        <i className="block h-2.5 w-2.5 rounded-full" style={{ background: "var(--accent)" }} />
                      </span>
                      <span className="text-[14px] font-medium">{view.to}</span>
                      <span className="holo-text ml-auto font-[family-name:var(--font-mono)] text-[12px]">{o.arrive} 도착</span>
                    </li>
                  </ol>
                </div>
              ) : (
                <p className="px-5 text-[13px] text-mute">표시할 경로가 없어요.</p>
              )}

              {/* 아래 버튼 */}
              {o && (
                <div className="holo-z2 holo-foot flex shrink-0 items-center gap-2 px-5 py-3 pb-[max(12px,env(safe-area-inset-bottom))] lg:pb-5">
                  <span className="min-w-0 flex-1 text-[11px] leading-4 text-mute">
                    {view.source === "odsay" ? "버스 실시간 · 지하철 시각표 기준" : "열차 시각표 기준"} · 저장하면 일정에서 출발 안내
                  </span>
                  <button
                    type="button" disabled={!!saved[sel]}
                    onClick={async () => { if (await onSave(o)) setSaved((m) => ({ ...m, [sel]: true })); }}
                    className="holo-save shrink-0 rounded-full px-4 py-2 text-[12.5px] font-semibold disabled:opacity-60"
                  >
                    {saved[sel] ? "저장됨 ✓" : "이 경로 저장"}
                  </button>
                </div>
              )}
            </div>
          </div>
          {/* 투사 받침 (바닥의 빛 고리) */}
          <span className="holo-base hidden lg:block" aria-hidden />
        </div>
      </div>
    </>
  );
}

/** 화면 확인용 예시 (?route=demo) */
export const DEMO_VIEW: RouteView = {
  kind: "route", from: "집", to: "계명대", at: "8:00", source: "odsay",
  fromPt: { lat: 35.8886, lng: 128.6105 }, toPt: { lat: 35.8554, lng: 128.4895 },
  options: [
    {
      summary: "410-1번 → 2호선", totalMinutes: 52, depart: "8:00", arrive: "8:52", transfers: 1, walkMeters: 1198, payment: 1500, legs: [],
      shape: [
        { kind: "walk", points: [[35.8886, 128.6105], [35.8912, 128.6065]] },
        { kind: "bus", points: [[35.8912, 128.6065], [35.8865, 128.6035], [35.88, 128.6], [35.872, 128.5965], [35.8665, 128.5945], [35.8633, 128.593]] },
        { kind: "walk", points: [[35.8633, 128.593], [35.8656, 128.593]] },
        { kind: "subway", line: 2, points: [[35.8656, 128.593], [35.8651, 128.5829], [35.866, 128.57], [35.863, 128.5585], [35.859, 128.547], [35.8545, 128.5375], [35.8505, 128.5285], [35.854, 128.518], [35.854, 128.5065], [35.853, 128.498], [35.8515, 128.492]] },
        { kind: "walk", points: [[35.8515, 128.492], [35.8554, 128.4895]] },
      ],
      segments: [
        { kind: "walk", title: "도보 7분", sub: "→ 경북대체육센터건너", minutes: 7, start: "8:00", end: "8:07" },
        { kind: "bus", title: "410-1번 버스", sub: "경북대체육센터건너 → 반월당역(1번출구)", minutes: 16, start: "8:09", end: "8:25", live: "9분 후 도착 · 3정거장 전", routeNo: "410-1" },
        { kind: "walk", title: "도보 4분", sub: "→ 반월당역", minutes: 4, start: "8:25", end: "8:29" },
        { kind: "subway", title: "2호선 반월당 → 계명대", sub: "상행(문양 방면) · 10정거장", minutes: 16, start: "8:31", end: "8:45", line: 2, live: "8:31 문양행 · 놓치면 8:36" },
        { kind: "walk", title: "도보 7분", sub: "→ 계명대", minutes: 7, start: "8:45", end: "8:52" },
      ],
    },
    {
      summary: "523번", totalMinutes: 61, depart: "8:00", arrive: "9:01", transfers: 0, walkMeters: 750, payment: 1500, legs: [],
      shape: [
        { kind: "walk", points: [[35.8886, 128.6105], [35.8912, 128.6065]] },
        { kind: "bus", points: [[35.8912, 128.6065], [35.884, 128.59], [35.876, 128.57], [35.868, 128.55], [35.862, 128.53], [35.858, 128.51], [35.8566, 128.4923]] },
        { kind: "walk", points: [[35.8566, 128.4923], [35.8554, 128.4895]] },
      ],
      segments: [
        { kind: "walk", title: "도보 7분", sub: "→ 경북대체육센터건너", minutes: 7, start: "8:00", end: "8:07" },
        { kind: "bus", title: "523번 버스", sub: "경북대체육센터건너 → 계명대학교동문건너1", minutes: 50, start: "8:07", end: "8:57", live: "실시간 도착 정보 없음 · 대기 여유로 계산", liveLevel: "warn" },
        { kind: "walk", title: "도보 4분", sub: "→ 계명대", minutes: 4, start: "8:57", end: "9:01" },
      ],
    },
  ],
};
