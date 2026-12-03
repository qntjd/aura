"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import AuraScene from "@/components/aura/scene";
import { RouteSheet, DEMO_VIEW } from "@/components/aura/route-sheet";
import type { RouteOption, RouteView } from "@/lib/route-view";
import { getLocation, getServerLocation, refreshLocationLabel, startLocation, subscribeLocation } from "@/lib/location";
import { bus, getForm, setAuraForm, setAuraState, subscribeForm, type AuraState } from "@/lib/bus";
import { useVoice } from "@/lib/voice";
import { agentTarget, fetchMemories, getAgentMode, getAgentReason, removeMemory, sendToAgent, subscribeAgentMode, type AgentStep, type Memory } from "@/lib/agent";

/* 화면 문구 — 이름(AURA)과 소개 문구는 예시입니다. 원하는 이름으로 바꾸세요. */
const NAME = "AURA";
const TAGLINE = "개인 비서 · 블로그 에이전트";
const STATE_LABEL: Record<AuraState, { code: string; ko: string; hint: string }> = {
  idle: { code: "STANDBY", ko: "말씀하세요", hint: "마이크를 누르거나 스페이스바를 눌러 말을 걸어 보세요." },
  listening: { code: "LISTENING", ko: "듣고 있어요", hint: "말을 마치면 자동으로 전달돼요." },
  thinking: { code: "THINKING", ko: "생각하는 중", hint: "검색하고 정리하고 있어요." },
  speaking: { code: "SPEAKING", ko: "답하는 중", hint: "마이크를 누르면 바로 끊고 들을게요." },
};
const CATEGORY_LABEL: Record<string, string> = { profile: "나", preference: "선호", project: "프로젝트", schedule: "일정", person: "사람", etc: "기타" };
const LIVE_STARTERS = ["내 소개를 할게, 기억해 줘", "오늘 할 일 정리 도와줘", "블로그 주제 같이 고민해 줘"];
const STARTERS = ["요즘 청년 지원금 관련해서 글 하나 쓰고 싶어", "고금리 적금 주제로 써줘", "AI 신모델 소식으로 글 쓰고 싶어"];

const isSmallScreen = () => typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches;

type Msg =
  | { id: number; role: "user"; text: string }
  | { id: number; role: "ai"; text: string; steps: AgentStep[]; pending?: boolean; suggestions?: string[] };

export default function Home() {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const [voiceReply, setVoiceReply] = useState(true);
  const [webglFailed, setWebglFailed] = useState(false);
  const [pinned, setPinned] = useState<AuraState | null>(null);
  const [typingOpen, setTypingOpen] = useState(false);
  const form = useSyncExternalStore(subscribeForm, getForm, () => "orb" as const);
  const inputRef = useRef<HTMLInputElement>(null);
  const [sessionId, setSessionId] = useState(() => `s-${Date.now().toString(36)}`);
  const agentMode = useSyncExternalStore(subscribeAgentMode, getAgentMode, () => "unknown" as const);
  const isDemo = agentMode === "demo";
  const [memOpen, setMemOpen] = useState(false);
  const [memories, setMemories] = useState<Memory[] | null>(null);
  type NextEv = { id: string; title: string; date: string; arriveBy: string; plan: { wake: string; leave: string } | null };
  const [nextEv, setNextEv] = useState<NextEv | null>(null);
  /* 현재 위치: 처음 열 때 권한을 묻고, 헤더에 표시 + AURA에게 함께 보낸다 */
  const loc = useSyncExternalStore(subscribeLocation, getLocation, getServerLocation);
  useEffect(() => {
    startLocation();
  }, []);
  const locRef = useRef(loc);
  useEffect(() => {
    locRef.current = loc;
  }, [loc]);

  /* 경로 홀로그램: AURA가 경로 도구를 실행했을 때만 응답에 view 가 온다 */
  const [routeView, setRouteView] = useState<RouteView | null>(null);
  useEffect(() => {
    bus.route = !!routeView;
  }, [routeView]);
  useEffect(() => {
    if (new URLSearchParams(location.search).get("route") !== "demo") return;
    const t = setTimeout(() => setRouteView(DEMO_VIEW), 0); // 화면 확인용
    return () => clearTimeout(t);
  }, []);
  const saveRouteOption = useCallback(async (o: RouteOption) => {
    if (!routeView || !o.legs.length) return false;
    const r = await fetch("/api/plans", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "route", data: { name: `${routeView.to} 가는 길`, from: routeView.from, legs: o.legs } }),
    }).catch(() => null);
    return !!r?.ok;
  }, [routeView]);
  const loadNextEvent = useCallback(() => {
    fetch("/api/plans", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { events?: NextEv[] } | null) => {
        const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
        const nowHM = new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 16);
        const up = (d?.events ?? []).find((e) => e.date > today || (e.date === today && e.arriveBy.padStart(5, "0") >= nowHM));
        setNextEv(up ?? null);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    loadNextEvent();
    const t = setInterval(loadNextEvent, 60_000);
    return () => clearInterval(t);
  }, [loadNextEvent]);
  const loadMemories = useCallback(() => {
    fetchMemories().then(setMemories).catch(() => setMemories([]));
  }, []);
  const idRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);

  const sendRef = useRef<(t: string) => void>(() => {});
  const voice = useVoice(useCallback((t: string) => sendRef.current(t), []));

  const state: AuraState =
    pinned ?? (voice.listening ? "listening" : busy ? "thinking" : voice.speaking ? "speaking" : "idle");

  useEffect(() => {
    // 리뷰용 ?state= 고정
    const s = new URLSearchParams(location.search).get("state") as AuraState | null;
    if (s && s in STATE_LABEL) setPinned(s);
  }, []);

  useEffect(() => {
    setAuraState(state);
    document.documentElement.dataset.state = bus.pinned ? bus.state : state;
  }, [state]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [msgs]);

  const send = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || busy) return;
      voice.cancelSpeak();
      const uid = ++idRef.current;
      const aid = ++idRef.current;
      setMsgs((m) => [...m, { id: uid, role: "user", text }, { id: aid, role: "ai", text: "", steps: [], pending: true }]);
      setInput("");
      setBusy(true);
      const patch = (fn: (m: Extract<Msg, { role: "ai" }>) => Extract<Msg, { role: "ai" }>) =>
        setMsgs((all) => all.map((m) => (m.id === aid && m.role === "ai" ? fn(m) : m)));
      try {
        const l = locRef.current;
        const res = await sendToAgent(sessionId, text, (s) => patch((m) => ({ ...m, steps: [...m.steps, s] })),
          l.status === "ok" && l.lat != null && l.lng != null ? { location: { lat: l.lat, lng: l.lng, accuracy: l.accuracy, label: l.label } } : {});
        patch((m) => ({ ...m, text: res.reply, pending: false, suggestions: res.suggestions }));
        if (res.view) {
          setRouteView(res.view);
          if (isSmallScreen()) setTypingOpen(false); // 휴대폰은 아래 시트가 겹치니 대화 패널을 닫는다
        }
        if (res.steps?.some((st) => st.tool.endsWith("_memory"))) loadMemories();
        if (res.steps?.some((st) => /event|route/.test(st.tool))) loadNextEvent();
        if (res.steps?.some((st) => /place/.test(st.tool))) refreshLocationLabel();
        setBusy(false);
        if (voiceReply) voice.speak(res.reply);
      } catch (e) {
        patch((m) => ({ ...m, text: `연결에 실패했어요. ${(e as Error).message}`, pending: false }));
        setBusy(false);
      }
    },
    [busy, sessionId, voice, voiceReply, loadMemories, loadNextEvent],
  );
  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  const toggleMic = useCallback(() => {
    if (voice.listening) voice.stop();
    else if (!busy) {
      voice.cancelSpeak(); // 말하는 중이면 끊고 바로 듣기
      voice.start();
    }
  }, [voice, busy]);

  // 스페이스바로 말하기 (입력창 밖에서)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.key === "Escape" && tag === "INPUT") {
        setTypingOpen(false);
        (e.target as HTMLElement).blur();
        return;
      }
      if (e.code === "Space" && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "BUTTON") {
        e.preventDefault();
        toggleMic();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [toggleMic]);

  // 첫 화면은 AI 모양만. 키보드 버튼을 누르면 대화 패널(안내·기록·입력창)이 함께 열린다
  const showTyping = typingOpen || !voice.supported;
  const openTyping = useCallback(() => {
    setTypingOpen(true);
    if (isSmallScreen()) setRouteView(null);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  useEffect(() => {
    bus.panel = showTyping;
  }, [showTyping]);

  const label = STATE_LABEL[state];
  const lastAi = [...msgs].reverse().find((m) => m.role === "ai") as Extract<Msg, { role: "ai" }> | undefined;

  return (
    <>
      {webglFailed ? <div className="fallback-orb" aria-hidden /> : <AuraScene onFail={() => setWebglFailed(true)} />}

      <main className="relative z-10 h-[100svh] w-full">
        {/* 헤더 */}
        <header className="reveal fixed inset-x-0 top-0 z-20 flex items-center justify-between px-4 py-4 sm:px-6" style={{ animationDelay: "0.3s" }}>
          <div className="flex items-center gap-3">
            <Mark />
            <div className="leading-tight">
              <div className="font-[family-name:var(--font-display)] text-[15px] font-bold tracking-[0.32em]">{NAME}</div>
              <div className="text-[11px] text-mute">{TAGLINE}</div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div role="radiogroup" aria-label="비서 모양" className="flex rounded-full border border-line p-0.5 text-[11px]">
              {(["brain", "orb"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  role="radio"
                  aria-checked={form === f}
                  onClick={() => setAuraForm(f)}
                  className={`rounded-full px-2.5 py-0.5 transition ${form === f ? "text-ink" : "text-mute hover:text-fg"}`}
                  style={form === f ? { background: "var(--accent)" } : undefined}
                >
                  {f === "brain" ? "뇌" : "구체"}
                </button>
              ))}
            </div>
            <LocBadge loc={loc} />
            <span
              className="hidden rounded-full border border-line px-2.5 py-1 font-[family-name:var(--font-mono)] text-[10px] tracking-wider text-mute sm:inline"
              title={isDemo ? `DEMO 이유: ${getAgentReason()} (연결 대상: ${agentTarget})` : agentMode === "live" ? `Claude에 연결됨 (${agentTarget})` : "연결 확인 중"}
            >
              {isDemo ? "DEMO" : agentMode === "live" ? "LIVE" : "···"}
            </span>
            <button
              type="button"
              onClick={() => { setVoiceReply((v) => !v); voice.cancelSpeak(); }}
              aria-pressed={voiceReply}
              title={voice.engine === "google" ? "Google 음성으로 말하는 중" : voice.engine === "xtts" ? "AURA 목소리(XTTS)로 말하는 중" : voice.engine === "clova" ? "CLOVA Voice로 말하는 중" : voice.engine === "browser" ? "브라우저 기본 음성 (XTTS 서버를 켜면 AURA 목소리로 바뀌어요)" : "음성 답변"}
              className="rounded-full border border-line px-3 py-1 text-[11px] text-fg/80 transition hover:border-[var(--accent)]"
            >
              <span className="max-sm:hidden">음성 답변 </span>{voiceReply ? "🔊" : "🔇"}
            </button>
          </div>
        </header>

        {/* 상태 + 마이크 (뇌 아래) */}
        <section
          className={`reveal pointer-events-none fixed inset-x-0 z-10 flex flex-col items-center px-6 text-center transition-[right,bottom] duration-500 ease-out lg:bottom-10 ${
            routeView
              ? `bottom-[calc(64svh+6px)] ${showTyping ? "lg:right-[calc(min(440px,34vw)+440px+6vw)]" : "lg:right-[calc(392px+6vw)]"}`
              : showTyping ? "bottom-[calc(46svh+10px)] lg:right-[calc(min(440px,34vw)+24px)]" : "bottom-[max(28px,env(safe-area-inset-bottom))] lg:right-0"
          }`}
          style={{ animationDelay: "2.2s" }}
          aria-live="polite"
        >
          <div className="font-[family-name:var(--font-mono)] text-[11px] tracking-[0.3em]" style={{ color: "var(--accent)" }}>
            ◉ {label.code}
          </div>
          <h1 className={`mt-0.5 text-lg font-medium lg:mt-1 lg:text-2xl ${routeView ? "max-lg:hidden" : ""}`}>{label.ko}</h1>
          <p className={`mt-1 line-clamp-2 h-10 max-w-md text-[13px] leading-5 text-mute ${(showTyping || routeView) && !voice.interim && !voice.error ? "max-lg:hidden" : ""}`}>
            {voice.listening && voice.interim ? (
              <span className="text-fg">“{voice.interim}”</span>
            ) : voice.error ? (
              voice.error
            ) : !showTyping && lastAi && !lastAi.pending && state !== "listening" ? (
              <span className="text-fg/80">{lastAi.text.replace(/\s+/g, " ")}</span>
            ) : (
              label.hint
            )}
          </p>
          <div className="pointer-events-auto mt-3 flex items-center gap-4 lg:mt-2" data-live={state === "listening"}>
            <span className="w-11" aria-hidden />
            <button
              type="button"
              onClick={toggleMic}
              disabled={!voice.supported || busy}
              aria-label={voice.listening ? "듣기 멈추기" : "말하기"}
              className="relative grid h-16 w-16 place-items-center rounded-full border transition disabled:opacity-40"
              style={{
                borderColor: "color-mix(in oklab, var(--accent) 60%, transparent)",
                background: "radial-gradient(circle, color-mix(in oklab, var(--accent) 22%, transparent), rgb(3 5 10 / 0.7))",
                boxShadow: "0 0 32px -6px color-mix(in oklab, var(--accent) 55%, transparent)",
              }}
            >
              <span className="mic-ring" />
              <span className="mic-ring r2" />
              {voice.listening ? <StopIcon /> : <MicIcon />}
            </button>
            <button
              type="button"
              onClick={() => (showTyping ? setTypingOpen(false) : openTyping())}
              aria-label={showTyping ? "대화 패널 닫기" : "글자로 입력하기"}
              aria-expanded={showTyping}
              className="grid h-11 w-11 place-items-center rounded-full border border-line bg-[rgb(3_5_10/0.6)] text-fg/75 transition hover:border-[var(--accent)] hover:text-fg"
              style={showTyping ? { borderColor: "var(--accent)", color: "var(--accent)" } : undefined}
            >
              <KeyboardIcon />
            </button>
          </div>
          {!voice.supported && <p className="mt-2 text-[12px] text-mute">이 브라우저는 음성 인식을 지원하지 않아요. 크롬이나 엣지를 쓰거나 글자로 입력해 주세요.</p>}
        </section>

        {routeView && (
          <RouteSheet key={`${routeView.from}|${routeView.to}|${routeView.at}`} view={routeView} onClose={() => setRouteView(null)} onSave={saveRouteOption} panelOpen={showTyping} />
        )}

        {/* 다음 일정 칩 */}
        {nextEv && (
          <a
            href={`/trip/${nextEv.id}`}
            className={`reveal fixed left-1/2 top-[68px] z-20 max-w-[92vw] -translate-x-1/2 truncate rounded-full border border-line bg-[rgb(6_9_17/0.7)] px-4 py-1.5 text-[12px] text-fg/85 backdrop-blur transition hover:border-[var(--accent)] ${showTyping ? "lg:left-[calc((100%-min(440px,34vw)-24px)/2)]" : ""}`}
            style={{ animationDelay: "2.6s" }}
          >
            <span style={{ color: "var(--accent)" }}>다음 일정</span> · {nextEv.title} {nextEv.date.slice(5).replace("-", "/")} {nextEv.arriveBy}
            {nextEv.plan && <span className="text-mute"> · 기상 {nextEv.plan.wake} · 출발 {nextEv.plan.leave}</span>}
            <span className="ml-1 text-mute">›</span>
          </a>
        )}

        {/* HUD (넓은 화면) */}
        <div className="reveal fixed bottom-6 left-6 z-10 hidden font-[family-name:var(--font-mono)] text-[10px] leading-5 tracking-wider text-mute lg:block" style={{ animationDelay: "2.4s" }}>
          <div>{form === "brain" ? "NEURONS\u00a0\u00a0" : "PARTICLES"} 22,000</div>
          <div>{form === "brain" ? "SYNAPSES 320" : "ORBITS\u00a0\u00a0\u00a03"}</div>
          <div>SIGNAL&nbsp;&nbsp;&nbsp;<span id="hud-signal" style={{ color: "var(--accent)" }}>0.00</span></div>
          <div>MODE&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;<span id="hud-mode">IDLE</span></div>
        </div>

        {/* 대화 패널: 넓은 화면은 오른쪽, 좁은 화면은 아래 시트 */}
        <aside
          className={`brackets fixed inset-x-0 bottom-0 z-20 flex h-[46svh] flex-col border-t border-line bg-[rgb(6_9_17/0.78)] backdrop-blur-xl transition duration-500 ease-out lg:left-auto lg:top-20 lg:right-6 lg:bottom-6 lg:h-auto lg:w-[min(440px,34vw)] lg:border ${
            showTyping ? "translate-x-0 translate-y-0 opacity-100" : "pointer-events-none translate-y-full opacity-0 lg:translate-x-[calc(100%+24px)] lg:translate-y-0"
          }`}
          aria-label="대화"
          aria-hidden={!showTyping}
          inert={!showTyping}
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <span className="font-[family-name:var(--font-mono)] text-[10px] tracking-[0.25em] text-mute">CONVERSATION</span>
            <div className="flex items-center gap-3">
              {agentMode === "live" && (
                <button
                  type="button"
                  onClick={() => { setMemOpen((v) => !v); loadMemories(); }}
                  aria-pressed={memOpen}
                  className="text-[11px] text-mute hover:text-fg"
                  style={memOpen ? { color: "var(--accent)" } : undefined}
                >
                  기억{memories ? ` ${memories.length}` : ""}
                </button>
              )}
              <a href="/plans" className="text-[11px] text-mute hover:text-fg" title="일정·출발 안내">일정</a>
              {msgs.length > 0 && !memOpen && (
                <button
                  type="button"
                  onClick={() => {
                    if (isDemo) send("처음부터 다시");
                    else {
                      voice.cancelSpeak();
                      setMsgs([]);
                      setSessionId(`s-${Date.now().toString(36)}`); // 새 대화 (기억은 유지)
                    }
                  }}
                  className="text-[11px] text-mute hover:text-fg"
                >
                  새 주제
                </button>
              )}
              {voice.supported && (
                <button type="button" onClick={() => setTypingOpen(false)} aria-label="대화 패널 닫기" className="text-[13px] leading-none text-mute hover:text-fg">
                  ✕
                </button>
              )}
            </div>
          </div>

          {voiceReply && (voice.engine === "browser" || voice.engine === null) && voice.koVoices.length > 0 && (
            <label className="flex items-center gap-2 border-b border-line px-4 py-2 text-[11px] text-mute">
              <span className="shrink-0">목소리</span>
              <select
                value={voice.voiceName}
                onChange={(e) => {
                  voice.setVoiceName(e.target.value);
                  voice.speak("안녕하세요, 아우라예요. 이 목소리로 말할게요.");
                }}
                className="min-w-0 flex-1 rounded-md border border-line bg-black/40 px-2 py-1 text-[12px] text-fg focus:border-[var(--accent)] focus:outline-none"
              >
                {voice.koVoices.map((v) => (
                  <option key={v.name} value={v.name}>{v.label}</option>
                ))}
              </select>
              {!voice.koVoices.some((v) => v.label.includes("자연스러움")) && (
                <span className="shrink-0 text-mute/70" title="엣지 브라우저로 열면 자연스러운 신경망 목소리를 고를 수 있어요">엣지 추천</span>
              )}
            </label>
          )}

          {memOpen && (
            <div className="scroll-thin flex-1 overflow-y-auto px-4 py-4">
              <p className="mb-3 text-[12px] leading-5 text-mute">
                대화하면서 아우라가 저장한 정보예요. 틀린 건 지우거나, 말로 &ldquo;○○ 잊어 줘&rdquo;, &ldquo;마감이 바뀌었어&rdquo;라고 하면 고쳐요.
              </p>
              {memories === null ? (
                <div className="dot-pulse py-2"><span /><span /><span /></div>
              ) : memories.length === 0 ? (
                <p className="text-[13px] text-fg/70">아직 기억한 게 없어요.</p>
              ) : (
                <ul className="space-y-2">
                  {memories.map((m) => (
                    <li key={m.id} className="group flex items-start gap-3 rounded-lg border border-line px-3 py-2">
                      <span className="mt-0.5 shrink-0 font-[family-name:var(--font-mono)] text-[10px] uppercase tracking-wider" style={{ color: "var(--accent)" }}>
                        {CATEGORY_LABEL[m.category] ?? m.category}
                      </span>
                      <span className="flex-1 text-[13px] leading-5 text-fg/90">{m.content}</span>
                      <button
                        type="button"
                        aria-label={`기억 지우기: ${m.content}`}
                        onClick={async () => { if (await removeMemory(m.id)) setMemories((l) => l?.filter((x) => x.id !== m.id) ?? null); }}
                        className="shrink-0 text-[12px] text-mute opacity-60 hover:text-fg group-hover:opacity-100"
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div ref={listRef} className={`scroll-thin flex-1 space-y-4 overflow-y-auto px-4 py-4 ${memOpen ? "hidden" : ""}`}>
            {msgs.length === 0 && (
              <div className="space-y-3">
                <p className="text-[13px] leading-6 text-fg/85">
                  {isDemo
                    ? "글로 쓰고 싶은 주제를 말해 주세요. 웹에서 찾아보고 키워드를 골라 드린 뒤, 초안을 같이 다듬어서 블로그에 올릴 준비까지 해 둘게요."
                    : "무엇이든 말씀하세요. 알려 주신 정보는 기억해 두고 다음 대화에서도 활용할게요."}
                </p>
                {isDemo && (
                  <p className="text-[12px] leading-5 text-amber-300/80">{getAgentReason()}</p>
                )}
                {isDemo && (
                  <p className="text-[12px] leading-5 text-mute">지금은 데모 모드라서 정해진 대본으로만 답해요. 서버에 ANTHROPIC_API_KEY를 넣으면 실제 Claude와 대화합니다.</p>
                )}
                <div className="flex flex-wrap gap-2 pt-1">
                  {(isDemo ? STARTERS : LIVE_STARTERS).map((s) => (
                    <Chip key={s} onClick={() => send(s)}>{s}</Chip>
                  ))}
                </div>
              </div>
            )}

            {msgs.map((m) =>
              m.role === "user" ? (
                <div key={m.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-white/[0.07] px-3.5 py-2 text-[13.5px] leading-6">{m.text}</div>
                </div>
              ) : (
                <div key={m.id} className="space-y-2">
                  <div className="font-[family-name:var(--font-mono)] text-[10px] tracking-[0.25em]" style={{ color: "var(--accent)" }}>{NAME}</div>
                  {m.steps.length > 0 && (
                    <ul className="space-y-1 border-l border-line pl-3 font-[family-name:var(--font-mono)] text-[11px] text-mute">
                      {m.steps.map((s, i) => (
                        <li key={i}>
                          <span style={{ color: "var(--accent)" }}>✓</span> {s.tool} <span className="text-mute/70">· {s.summary}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {m.pending ? (
                    <div className="dot-pulse py-1" aria-label="생각하는 중"><span /><span /><span /></div>
                  ) : (
                    <p className="whitespace-pre-line text-[13.5px] leading-6 text-fg/90">{m.text}</p>
                  )}
                  {!m.pending && m === lastAi && m.suggestions && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {m.suggestions.map((s) => (
                        <Chip key={s} onClick={() => send(s)} disabled={busy}>{s}</Chip>
                      ))}
                    </div>
                  )}
                </div>
              ),
            )}
          </div>

          <form
            className="flex items-center gap-2 border-t border-line p-3 pb-[max(12px,env(safe-area-inset-bottom))]"
            onSubmit={(e) => { e.preventDefault(); send(input); }}
          >
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="메시지 입력 (Esc로 닫기)"
              aria-label="메시지"
              className="min-w-0 flex-1 rounded-full border border-line bg-black/30 px-4 py-2.5 text-[13.5px] placeholder:text-mute/70 focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="submit"
              disabled={!input.trim() || busy}
              className="rounded-full px-4 py-2.5 text-[13px] font-medium text-ink transition disabled:opacity-30"
              style={{ background: "var(--accent)" }}
            >
              보내기
            </button>
          </form>
        </aside>
      </main>
    </>
  );
}

function Chip({ children, onClick, disabled }: { children: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="rounded-full border border-line px-3 py-1.5 text-left text-[12px] text-fg/85 transition hover:border-[var(--accent)] hover:text-fg disabled:opacity-40"
    >
      {children}
    </button>
  );
}

function Mark() {
  return (
    <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden>
      <circle cx="14" cy="14" r="12.5" fill="none" stroke="var(--accent)" strokeOpacity=".5" strokeDasharray="2 3" />
      <circle cx="14" cy="14" r="6" fill="none" stroke="var(--accent)" />
      <circle cx="14" cy="14" r="2" fill="var(--accent)" />
    </svg>
  );
}

function MicIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden>
      <rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" />
    </svg>
  );
}

function KeyboardIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
      <rect x="2.5" y="6" width="19" height="12" rx="2.5" />
      <path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M8 14h8" />
    </svg>
  );
}

/* 헤더 위치 표시: 집 / ○○정류장 근처 / 위치 확인 중 / 위치 꺼짐 */
function LocBadge({ loc }: { loc: ReturnType<typeof getLocation> }) {
  const [tip, setTip] = useState(false);
  const ok = loc.status === "ok";
  const text =
    ok ? loc.label ?? "현재 위치" :
    loc.status === "asking" ? "위치 확인 중" :
    loc.status === "denied" ? "위치 꺼짐" :
    loc.status === "unsupported" ? "위치 미지원" :
    loc.status === "error" ? "위치 못 찾음" : "위치";
  const title = ok
    ? `${loc.label ?? "이름 없는 곳"} · 오차 약 ${loc.accuracy}m (${loc.lat?.toFixed(5)}, ${loc.lng?.toFixed(5)})${(loc.accuracy ?? 0) > 300 ? " · PC는 와이파이로 추정해서 부정확할 수 있어요" : ""}`
    : loc.status === "denied" ? "주소창 왼쪽 아이콘 → 위치 → 허용으로 바꾼 뒤 새로고침하세요" : "위치";
  return (
    <span className="relative">
      <button
        type="button"
        onClick={() => (loc.status === "denied" ? setTip((v) => !v) : startLocation())}
        title={title}
        aria-label={`현재 위치: ${text}`}
        className="flex max-w-[34vw] items-center gap-1 rounded-full border border-line px-2.5 py-1 text-[11px] text-fg/80 transition hover:border-[var(--accent)] sm:max-w-[220px]"
        style={ok ? { borderColor: "color-mix(in oklab, var(--accent) 45%, transparent)" } : undefined}
      >
        <svg width="10" height="12" viewBox="0 0 10 12" aria-hidden className="shrink-0" style={{ color: ok ? "var(--accent)" : "currentColor" }}>
          <path d="M5 0a5 5 0 0 0-5 5c0 3.6 5 7 5 7s5-3.4 5-7a5 5 0 0 0-5-5Zm0 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z" fill="currentColor" />
        </svg>
        {ok && <span className="loc-dot" aria-hidden />}
        <span className="truncate">{text}</span>
      </button>
      {tip && (
        <span className="absolute right-0 top-[calc(100%+6px)] z-30 w-56 rounded-lg border border-line bg-[rgb(6_9_17/0.95)] p-2.5 text-[11.5px] leading-5 text-fg/85">
          위치 권한이 꺼져 있어요. 주소창 왼쪽 아이콘 → <b>위치</b> → <b>허용</b>으로 바꾸고 새로고침하세요.
        </span>
      )}
    </span>
  );
}
