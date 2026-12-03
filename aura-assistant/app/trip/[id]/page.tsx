"use client";

import { use, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { speakText, stopSpeaking } from "@/lib/tts-client";

/**
 * 실시간 출발 안내 (카드형)
 * - 20초마다 서버에 지금 단계·위치를 보내 카드를 다시 받는다 (버스는 실시간, 1호선은 시각표)
 * - 위치를 켜 두면 정류장·장소 근처에서 자동으로 다음 단계로 넘어간다
 * - 단계가 바뀌거나 급한 경고가 생기면 AURA 목소리(/api/tts)로 읽어 주고, 탭이 백그라운드면 브라우저 알림도 띄운다
 * - 단계·탑승 시각은 이 브라우저에 저장해서 새로고침해도 이어진다
 * (화면이 꺼진 상태의 안내는 나중에 앱(Capacitor)으로 감쌀 때 추가)
 */
type Card = {
  step: number; kind: string; title: string; time: string; state: "done" | "active" | "next" | "upcoming";
  live?: string; alert?: { level: "ok" | "warn" | "urgent"; text: string }; distanceM?: number;
};
type Live = {
  title: string; now: string; current: number; projectedArrive: string | null; arriveBy: string;
  status: { level: "ok" | "warn" | "urgent"; text: string }; cards: Card[]; speak?: string;
};

const ICON: Record<string, string> = { wake: "☀", prep: "◷", walk: "🚶", bus: "🚌", subway: "🚇", arrive: "◎" };
const LEVEL_COLOR = { ok: "var(--accent)", warn: "#f5b544", urgent: "#ff6b5a" } as const;

export default function TripPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const key = `aura-trip-${id}`;
  const [data, setData] = useState<Live | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // 저장된 진행 상태 복원 (새로고침해도 이어지게)
  const saved = (): { step?: number; boardedAt?: number } => {
    if (typeof window === "undefined") return {};
    try { return JSON.parse(localStorage.getItem(key) ?? "{}"); } catch { return {}; }
  };
  const [step, setStep] = useState<number | null>(() => (typeof saved().step === "number" ? saved().step! : null));
  const [boardedAt, setBoardedAt] = useState<number | null>(() => (typeof saved().boardedAt === "number" ? saved().boardedAt! : null));
  const [geo, setGeo] = useState(false);
  const [voiceOn, setVoiceOn] = useState(true);
  const posRef = useRef<{ lat: number; lng: number } | null>(null);
  const spokenRef = useRef<string>("");
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify({ step, boardedAt })); } catch { /* 무시 */ }
  }, [key, step, boardedAt]);

  const refresh = useCallback(async () => {
    const q = new URLSearchParams({ event: id });
    if (step != null) q.set("step", String(step));
    if (boardedAt) q.set("boardedAt", String(boardedAt));
    if (posRef.current) { q.set("lat", String(posRef.current.lat)); q.set("lng", String(posRef.current.lng)); }
    const testNow = new URLSearchParams(location.search).get("now");
    if (testNow) q.set("now", testNow);
    try {
      const r = await fetch(`/api/plans/live?${q}`, { cache: "no-store" });
      if (!r.ok) throw new Error(r.status === 404 ? "일정을 찾을 수 없어요" : `오류 ${r.status}`);
      const d = (await r.json()) as Live;
      setData(d);
      setErr(null);
      // 서버가 위치로 단계를 앞당겼으면 따라간다
      if (step == null || d.current > step) setStep(d.current);
      // 단계가 바뀌었거나 급한 경고가 새로 생기면 읽어 주기 + 알림
      const active = d.cards[d.current];
      const sig = `${d.current}|${active?.alert?.level === "urgent" ? active.alert.text : ""}`;
      if (d.speak && sig !== spokenRef.current) {
        spokenRef.current = sig;
        if (voiceOn) speakText(d.speak);
        if (document.hidden && "Notification" in window && Notification.permission === "granted") {
          new Notification(`AURA · ${d.title}`, { body: d.speak, tag: `aura-${id}` });
        }
      }
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [id, step, boardedAt, voiceOn]);

  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const t = setInterval(refresh, 20_000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [refresh]);

  // 위치 추적 (켜져 있는 동안만)
  useEffect(() => {
    if (!geo || !navigator.geolocation) return;
    const w = navigator.geolocation.watchPosition(
      (p) => { posRef.current = { lat: p.coords.latitude, lng: p.coords.longitude }; },
      () => setGeo(false),
      { enableHighAccuracy: true, maximumAge: 10_000 },
    );
    return () => navigator.geolocation.clearWatch(w);
  }, [geo]);

  const enableAlerts = () => {
    setGeo(true);
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
    speakText("안내를 시작할게요");
  };

  const go = (d: number) => {
    if (!data) return;
    const n = Math.min(Math.max((step ?? data.current) + d, 0), data.cards.length - 1);
    setStep(n);
    if (data.cards[n]?.kind !== "bus") setBoardedAt(null);
  };

  const cur = data?.cards[data.current];
  const st = data?.status;

  return (
    <main className="mx-auto max-w-xl overflow-y-auto px-4 pb-28 pt-6" style={{ height: "100svh" }}>
      <div className="flex items-center gap-3 text-[12px] text-mute">
        <Link href="/plans" className="hover:text-fg">← 일정</Link>
        <span className="ml-auto font-[family-name:var(--font-mono)]">{data?.now ?? "--:--"}</span>
        <button type="button" onClick={() => { setVoiceOn((v) => !v); stopSpeaking(); }} className="hover:text-fg" aria-pressed={voiceOn}>
          {voiceOn ? "🔊" : "🔇"}
        </button>
      </div>
      <h1 className="mt-2 text-xl font-medium">{data?.title ?? "출발 안내"}</h1>
      {st && (
        <div className="mt-2 rounded-xl border px-3.5 py-2.5 text-[14px]" style={{ borderColor: LEVEL_COLOR[st.level], color: LEVEL_COLOR[st.level] }} role="status">
          {st.text} <span className="text-mute">· 일정 {data?.arriveBy}</span>
        </div>
      )}
      {err && <p className="mt-2 text-[13px] text-amber-300/90">{err}</p>}

      {!geo && (
        <button type="button" onClick={enableAlerts} className="mt-3 w-full rounded-xl border border-line px-3 py-2.5 text-[13px] text-fg/85 hover:border-[var(--accent)]">
          📍 위치·알림 켜기 — 정류장 근처에서 자동으로 다음 단계, 급할 때 알림
        </button>
      )}

      <ol className="mt-4 space-y-2.5">
        {data?.cards.map((c) => {
          const active = c.state === "active";
          return (
            <li
              key={c.step}
              className={`rounded-2xl border px-4 transition ${active ? "py-4" : "py-2.5"} ${c.state === "done" ? "opacity-40" : ""}`}
              style={{
                borderColor: active ? "var(--accent)" : "rgb(150 175 230 / 0.14)",
                background: active ? "color-mix(in oklab, var(--accent) 10%, rgb(6 9 17 / 0.9))" : "rgb(6 9 17 / 0.6)",
                boxShadow: active ? "0 0 40px -18px var(--accent)" : undefined,
              }}
              aria-current={active ? "step" : undefined}
            >
              <div className="flex items-center gap-3">
                <span className={active ? "text-2xl" : "text-lg"} aria-hidden>{c.state === "done" ? "✓" : ICON[c.kind] ?? "•"}</span>
                <div className="min-w-0 flex-1">
                  <div className={`${active ? "text-[16px] font-medium" : "text-[14px]"}`}>{c.title}</div>
                  {c.live && (active || c.state === "next") && <div className="mt-0.5 text-[13px] leading-5 text-fg/80">{c.live}</div>}
                  {c.distanceM != null && active && <div className="mt-0.5 text-[12px] text-mute">목적지까지 약 {c.distanceM}m</div>}
                </div>
                <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-mute">{c.time}</span>
              </div>
              {c.alert && c.state !== "done" && (
                <div className="mt-2 rounded-lg px-3 py-1.5 text-[13px] font-medium" style={{ background: `color-mix(in oklab, ${LEVEL_COLOR[c.alert.level]} 18%, transparent)`, color: LEVEL_COLOR[c.alert.level] }}>
                  {c.alert.text}
                </div>
              )}
              {active && c.kind === "bus" && (
                <button
                  type="button"
                  onClick={() => setBoardedAt(boardedAt ? null : Date.now())}
                  className="mt-2.5 rounded-full border px-3 py-1 text-[12px]"
                  style={{ borderColor: "var(--accent)", color: boardedAt ? "var(--color-ink)" : "var(--accent)", background: boardedAt ? "var(--accent)" : "transparent" }}
                >
                  {boardedAt ? "탑승 중 ✓" : "버스 탔어요"}
                </button>
              )}
            </li>
          );
        })}
      </ol>

      {data && (
        <div className="fixed inset-x-0 bottom-0 border-t border-line bg-[rgb(3_5_10/0.9)] px-4 py-3 pb-[max(12px,env(safe-area-inset-bottom))] backdrop-blur">
          <div className="mx-auto flex max-w-xl items-center gap-2">
            <button type="button" onClick={() => go(-1)} className="rounded-full border border-line px-4 py-2 text-[13px]">이전</button>
            <div className="min-w-0 flex-1 truncate text-center text-[12px] text-mute">{cur ? `지금: ${cur.title}` : ""}</div>
            <button type="button" onClick={() => go(1)} className="rounded-full px-5 py-2 text-[13px] font-medium text-ink" style={{ background: "var(--accent)" }}>
              {cur?.kind === "prep" ? "출발했어요" : cur?.kind === "bus" ? "내렸어요" : "다음"}
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
