/**
 * AURA 음성 합성 프록시. 순서: Google Cloud TTS → XTTS_URL(내 목소리 서버) → CLOVA Voice → 501(브라우저 음성).
 * CLOVA Voice(네이버클라우드) 음성 합성 프록시.
 * API 키는 서버(.env.local)에만 두고, 브라우저는 이 경로로 텍스트만 보낸다.
 *
 *   POST /api/tts   { text: string, emotion?: 0|1|2|3 }
 *   → 200 audio/mpeg  (성공)
 *   → 501 { error: "not_configured" }  (키 없음 → 화면은 브라우저 음성으로 대체)
 *
 * 스펙: https://api.ncloud-docs.com/docs/ai-naver-clovavoice-ttspremium
 */
export const runtime = "nodejs";

const DEFAULT_URL = "https://naveropenapi.apigw.ntruss.com/tts-premium/v1/tts";
const MAX_TEXT = 2000; // 한국어 최대 길이
const MAX_SENTENCE = 190; // 문장당 200자 제한(VS18) 여유

/** 마크다운 기호·목록 기호를 읽지 않게 정리하고, 긴 문장은 쉼표/공백에서 끊는다 */
function prepare(raw: string) {
  const text = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#*`>|_~]/g, " ")
    .replace(/^\s*[-·•]\s*/gm, "")
    .replace(/\((?:데모 수치[^)]*)\)/g, "")
    .replace(/\bAURA\b/gi, "아우라")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TEXT);

  return text
    .split(/(?<=[.!?。…])\s+/)
    .flatMap((s) => {
      const out: string[] = [];
      let rest = s;
      while (rest.length > MAX_SENTENCE) {
        let cut = rest.lastIndexOf(",", MAX_SENTENCE);
        if (cut < 60) cut = rest.lastIndexOf(" ", MAX_SENTENCE);
        if (cut < 60) cut = MAX_SENTENCE;
        out.push(rest.slice(0, cut).replace(/,$/, "") + ".");
        rest = rest.slice(cut + 1).trim();
      }
      if (rest) out.push(rest);
      return out;
    })
    .join(" ");
}

const int = (v: string | undefined, lo: number, hi: number, d: number) => {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

/** 1순위: Google Cloud Text-to-Speech (GOOGLE_TTS_API_KEY). 키는 서버에서만 쓴다 */
async function viaGoogle(text: string) {
  const key = process.env.GOOGLE_TTS_API_KEY;
  if (!key) return null;
  const name = process.env.GOOGLE_TTS_VOICE || "ko-KR-Chirp3-HD-Charon";
  const rate = Number.parseFloat(process.env.GOOGLE_TTS_RATE ?? "");
  try {
    const res = await fetch("https://texttospeech.googleapis.com/v1/text:synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key },
      body: JSON.stringify({
        input: { text },
        voice: { languageCode: name.slice(0, 5), name },
        audioConfig: {
          audioEncoding: "MP3",
          ...(Number.isFinite(rate) ? { speakingRate: Math.min(2, Math.max(0.5, rate)) } : {}),
        },
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      console.error(`[tts] Google ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
      return null;
    }
    const { audioContent } = (await res.json()) as { audioContent?: string };
    if (!audioContent) return null;
    return new Response(Buffer.from(audioContent, "base64"), {
      headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "X-TTS-Engine": "google" },
    });
  } catch (e) {
    console.error(`[tts] Google 연결 실패: ${(e as Error).message}`);
    return null;
  }
}

/** 2순위: 내 PC의 XTTS 목소리 서버 (tts-server/). 실패하면 null → 다음 엔진 */
async function viaXtts(text: string) {
  const base = process.env.XTTS_URL?.replace(/\/$/, "");
  if (!base) return null;
  try {
    const res = await fetch(`${base}/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(int(process.env.XTTS_TIMEOUT_MS, 3000, 300000, 90000)),
    });
    if (!res.ok) {
      console.error(`[tts] XTTS ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
      return null;
    }
    return new Response(res.body, {
      headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store", "X-TTS-Engine": "xtts" },
    });
  } catch (e) {
    console.error(`[tts] XTTS 서버에 연결 못 함 (${base}): ${(e as Error).message}`);
    return null;
  }
}

export async function POST(req: Request) {
  let body: { text?: unknown; emotion?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }
  const text = typeof body.text === "string" ? prepare(body.text) : "";
  if (!text) return Response.json({ error: "empty_text" }, { status: 400 });

  const g = await viaGoogle(text);
  if (g) return g;
  const x = await viaXtts(text);
  if (x) return x;

  const id = process.env.NCP_CLOVA_KEY_ID;
  const key = process.env.NCP_CLOVA_KEY;
  if (!id || !key) {
    // Google/XTTS를 켜 두었는데 실패한 거면 502(이번만 브라우저 음성), 아무것도 없으면 501(다시 안 물어봄)
    return process.env.XTTS_URL || process.env.GOOGLE_TTS_API_KEY
      ? Response.json({ error: "tts_unavailable" }, { status: 502 })
      : Response.json({ error: "not_configured" }, { status: 501 });
  }

  const speaker = process.env.CLOVA_SPEAKER || "vyuna";
  const form = new URLSearchParams({
    speaker,
    text,
    format: "mp3",
    volume: String(int(process.env.CLOVA_VOLUME, -5, 5, 0)),
    speed: String(int(process.env.CLOVA_SPEED, -5, 10, -1)),
    pitch: String(int(process.env.CLOVA_PITCH, -5, 5, 0)),
  });
  // 감정은 v로 시작하는 Pro 목소리(vara, vyuna 등)와 nara만 지원
  const emotionOk = /^v(ara|mikyung|dain|yuna|goeun|daeseong)$|^nara$/.test(speaker);
  if (emotionOk && typeof body.emotion === "number") {
    form.set("emotion", String(Math.min(3, Math.max(0, Math.round(body.emotion)))));
  }

  const res = await fetch(process.env.CLOVA_TTS_URL || DEFAULT_URL, {
    method: "POST",
    headers: {
      "X-NCP-APIGW-API-KEY-ID": id,
      "X-NCP-APIGW-API-KEY": key,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form,
  });

  if (!res.ok) {
    // CLOVA 오류 본문(예: VS02 Unsupported speaker)을 그대로 넘겨 원인을 바로 보이게
    const detail = await res.text().catch(() => "");
    console.error(`[tts] CLOVA ${res.status}: ${detail.slice(0, 300)}`);
    return Response.json({ error: "clova_error", status: res.status, detail: detail.slice(0, 300) }, { status: 502 });
  }

  return new Response(res.body, {
    headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "X-TTS-Engine": "clova" },
  });
}
