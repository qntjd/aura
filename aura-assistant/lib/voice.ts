"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { setAuraLevel } from "./bus";


type SRResult = { isFinal: boolean; 0: { transcript: string } };
type SREvent = { resultIndex: number; results: ArrayLike<SRResult> };
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: SREvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SRCtor = new () => SpeechRecognitionLike;

const noopSubscribe = () => () => {};

function getSR(): SRCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

//음성 입력(STT) + 음성 출력(TTS) + 마이크 크기 측정.

export function useVoice(onFinal: (text: string) => void) {
  const srAvailable = useSyncExternalStore(noopSubscribe, () => !!getSR(), () => true);
  const [srMissing, setSrMissing] = useState(false);
  const supported = srAvailable && !srMissing;
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string | null>(null);

  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const finalRef = useRef("");
  const onFinalRef = useRef(onFinal);
  const micRef = useRef<{ stream: MediaStream; ctx: AudioContext; raf: number } | null>(null);
  const ttsRaf = useRef(0);

  useEffect(() => {
    onFinalRef.current = onFinal;
  }, [onFinal]);

  const stopMic = useCallback(() => {
    const m = micRef.current;
    if (!m) return;
    cancelAnimationFrame(m.raf);
    m.stream.getTracks().forEach((t) => t.stop());
    m.ctx.close().catch(() => {});
    micRef.current = null;
    setAuraLevel(0);
  }, []);

  const startMic = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      src.connect(an);
      const buf = new Float32Array(an.fftSize);
      const loop = () => {
        an.getFloatTimeDomainData(buf);
        let s = 0;
        for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
        const rms = Math.sqrt(s / buf.length);
        // 말소리 ~0.02~0.2 → 0~1
        setAuraLevel(Math.min(1, Math.max(0, (rms - 0.008) * 7)));
        if (micRef.current) micRef.current.raf = requestAnimationFrame(loop);
      };
      micRef.current = { stream, ctx, raf: requestAnimationFrame(loop) };
    } catch {
      // 마이크 크기 측정은 연출용이라 실패해도 인식은 계속
    }
  }, []);

  const stop = useCallback(() => {
    recRef.current?.stop();
  }, []);

  const start = useCallback(() => {
    const SR = getSR();
    if (!SR) {
      setSrMissing(true);
      return;
    }
    window.speechSynthesis?.cancel();
    setError(null);
    finalRef.current = "";
    setInterim("");
    const rec = new SR();
    rec.lang = "ko-KR";
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (e) => {
      let live = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalRef.current += r[0].transcript;
        else live += r[0].transcript;
      }
      setInterim((finalRef.current + live).trim());
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed") setError("마이크 권한이 필요해요. 주소창의 권한 설정을 확인해 주세요.");
      else if (e.error !== "no-speech" && e.error !== "aborted") setError(`음성 인식 오류: ${e.error}`);
    };
    rec.onend = () => {
      setListening(false);
      stopMic();
      const text = finalRef.current.trim();
      setInterim("");
      recRef.current = null;
      if (text) onFinalRef.current(text);
    };
    recRef.current = rec;
    rec.start();
    setListening(true);
    startMic();
  }, [startMic, stopMic]);

  /* ---------------- 말하기 ----------------
   * 1순위: /api/tts (CLOVA Voice) 오디오를 재생하고 AnalyserNode로 실제 파형 크기를 읽는다.
   * 2순위: 키가 없거나 실패하면 브라우저 내장 음성 + 단어 경계로 흉내 낸 진폭.
   */
  const audioRef = useRef<AudioContext | null>(null);
  const playRef = useRef<{ src: AudioBufferSourceNode; raf: number } | null>(null);
  const speakId = useRef(0);
  const clovaOff = useRef(false); // 501(키 없음)을 한 번 받으면 다시 묻지 않음
  const [engine, setEngine] = useState<"google" | "xtts" | "clova" | "browser" | null>(null);

  // 자동재생 정책: 사용자가 처음 누르거나 칠 때 오디오 장치를 깨워 둔다
  useEffect(() => {
    const unlock = () => {
      try {
        if (!audioRef.current) audioRef.current = new AudioContext();
        if (audioRef.current.state === "suspended") audioRef.current.resume().catch(() => {});
      } catch {
        /* 오디오 미지원 */
      }
    };
    addEventListener("pointerdown", unlock);
    addEventListener("keydown", unlock);
    return () => {
      removeEventListener("pointerdown", unlock);
      removeEventListener("keydown", unlock);
    };
  }, []);

  const stopPlayback = useCallback(() => {
    const p = playRef.current;
    if (p) {
      cancelAnimationFrame(p.raf);
      p.src.onended = null;
      try { p.src.stop(); } catch { /* 이미 멈춤 */ }
      playRef.current = null;
    }
    cancelAnimationFrame(ttsRaf.current);
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
  }, []);

  /* 브라우저 한국어 목소리 목록 + 선택.
   * 엣지의 "Online (Natural)" 신경망 목소리가 가장 자연스러워서 자동으로 우선 고른다. */
  const [koVoices, setKoVoices] = useState<{ name: string; label: string }[]>([]);
  const [voiceName, setVoiceNameState] = useState<string>("");
  const voiceNameRef = useRef("");

  useEffect(() => {
    const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
    if (!synth) return;
    const load = () => {
      const list = synth.getVoices().filter((v) => v.lang.toLowerCase().startsWith("ko"));
      if (!list.length) return;
      const sorted = [...list].sort((a, b) => rankVoice(b) - rankVoice(a));
      setKoVoices(sorted.map((v) => ({ name: v.name, label: prettyVoice(v) })));
      let saved = "";
      try { saved = localStorage.getItem("aura-voice") ?? ""; } catch { /* 무시 */ }
      const pick = sorted.find((v) => v.name === saved) ?? sorted[0];
      voiceNameRef.current = pick.name;
      setVoiceNameState(pick.name);
    };
    load();
    synth.addEventListener("voiceschanged", load); // 크롬·엣지는 목록이 늦게 채워진다
    return () => synth.removeEventListener("voiceschanged", load);
  }, []);

  const setVoiceName = useCallback((name: string) => {
    voiceNameRef.current = name;
    setVoiceNameState(name);
    try { localStorage.setItem("aura-voice", name); } catch { /* 무시 */ }
  }, []);

  const speakBrowser = useCallback((text: string, done: () => void) => {
    const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
    if (!synth) {
      done();
      return;
    }
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text.replace(/[#*`>|_-]/g, " "));
    u.lang = "ko-KR";
    const all = synth.getVoices();
    const ko =
      all.find((v) => v.name === voiceNameRef.current) ??
      [...all].filter((v) => v.lang.toLowerCase().startsWith("ko")).sort((a, b) => rankVoice(b) - rankVoice(a))[0];
    if (ko) u.voice = ko;
    // 신경망 목소리는 기본 속도가 자연스럽고, 기본 목소리는 살짝 빠르게
    u.rate = ko && /natural|neural/i.test(ko.name) ? 1.0 : 1.05;
    let bump = 0.6;
    const t0 = performance.now();
    const loop = () => {
      const t = (performance.now() - t0) / 1000;
      bump *= 0.9;
      const syll = Math.abs(Math.sin(t * 11.0)) * (0.55 + 0.45 * Math.sin(t * 2.3));
      setAuraLevel(0.18 + syll * 0.32 + bump * 0.5);
      ttsRaf.current = requestAnimationFrame(loop);
    };
    u.onstart = () => {
      setSpeaking(true);
      ttsRaf.current = requestAnimationFrame(loop);
    };
    u.onboundary = () => { bump = 1; };
    u.onend = done;
    u.onerror = done;
    synth.speak(u);
  }, []);

  const speak = useCallback(
    async (text: string, onDone?: () => void) => {
      stopPlayback();
      const id = ++speakId.current;
      const done = () => {
        if (id !== speakId.current) return;
        cancelAnimationFrame(ttsRaf.current);
        playRef.current = null;
        setAuraLevel(0);
        setSpeaking(false);
        onDone?.();
      };

      if (!clovaOff.current) {
        try {
          const res = await fetch("/api/tts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text }),
          });
          if (res.status === 501) {
            clovaOff.current = true;
          } else if (!res.ok) {
            console.warn("CLOVA TTS 실패, 브라우저 음성으로 대체:", await res.text().catch(() => res.status));
          } else {
            const buf = await res.arrayBuffer();
            if (id !== speakId.current) return; // 기다리는 동안 취소됨
            if (!audioRef.current) audioRef.current = new AudioContext();
            const ctx = audioRef.current;
            if (ctx.state === "suspended") await ctx.resume().catch(() => {});
            const audio = await ctx.decodeAudioData(buf);
            if (id !== speakId.current) return;

            const src = ctx.createBufferSource();
            src.buffer = audio;
            const an = ctx.createAnalyser();
            an.fftSize = 1024;
            src.connect(an);
            an.connect(ctx.destination);
            const wave = new Float32Array(an.fftSize);
            const loop = () => {
              an.getFloatTimeDomainData(wave);
              let sum = 0;
              for (let i = 0; i < wave.length; i++) sum += wave[i] * wave[i];
              const rms = Math.sqrt(sum / wave.length);
              setAuraLevel(Math.min(1, rms * 4.2)); // 실제 목소리 크기 → 구체 반응
              if (playRef.current) playRef.current.raf = requestAnimationFrame(loop);
            };
            src.onended = done;
            playRef.current = { src, raf: 0 };
            const eng = res.headers.get("X-TTS-Engine");
            setEngine(eng === "google" || eng === "xtts" ? eng : "clova");
            setSpeaking(true);
            src.start();
            playRef.current.raf = requestAnimationFrame(loop);
            return;
          }
        } catch (e) {
          console.warn("CLOVA TTS 오류, 브라우저 음성으로 대체:", e);
        }
      }
      if (id !== speakId.current) return;
      setEngine("browser");
      speakBrowser(text, done);
    },
    [speakBrowser, stopPlayback],
  );

  const cancelSpeak = useCallback(() => {
    speakId.current++;
    stopPlayback();
    setAuraLevel(0);
    setSpeaking(false);
  }, [stopPlayback]);

  useEffect(
    () => () => {
      recRef.current?.abort();
      stopMic();
      stopPlayback();
      audioRef.current?.close().catch(() => {});
    },
    [stopMic, stopPlayback],
  );

  return { supported, listening, speaking, interim, error, engine, koVoices, voiceName, setVoiceName, start, stop, speak, cancelSpeak };
}

/** 자연스러운 순서: 엣지 Natural(신경망) > 구글 > 온라인 > 기타 */
function rankVoice(v: SpeechSynthesisVoice) {
  const n = v.name.toLowerCase();
  let r = 0;
  if (n.includes("natural") || n.includes("neural")) r += 100;
  if (n.includes("online")) r += 20;
  if (n.includes("google")) r += 40;
  if (!v.localService) r += 5;
  return r;
}

/** "Microsoft SunHi Online (Natural) - Korean (Korea)" → "SunHi · 자연스러움" */
function prettyVoice(v: SpeechSynthesisVoice) {
  const natural = /natural|neural/i.test(v.name);
  const core = v.name
    .replace(/^Microsoft\s+/i, "")
    .replace(/\s*-\s*Korean.*$/i, "")
    .replace(/\s*\((Natural|Neural)\)/i, "")
    .replace(/\s+Online/i, "")
    .trim();
  return natural ? `${core} · 자연스러움` : core;
}
