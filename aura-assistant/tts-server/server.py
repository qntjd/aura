"""
AURA 목소리 서버 (XTTS v2, 로컬 실행)

voices/aura.wav 를 기준 음성으로 삼아 한국어 문장을 같은 목소리로 읽는다.
Next.js 의 /api/tts 가 XTTS_URL 로 이 서버를 부른다.

  POST /tts   {"text": "안녕하세요"}  → 200 audio/wav
  GET  /health                       → {"ok": true, "device": "cuda" | "cpu"}

실행:  python server.py            (기본 127.0.0.1:8020, 내 PC 안에서만 접근)
환경변수:
  AURA_VOICE      기준 음성 파일 (기본 voices/aura.wav)
  XTTS_HOST/PORT  주소 (기본 127.0.0.1 / 8020)
  XTTS_DEVICE     cuda / cpu (기본: 그래픽카드 있으면 cuda)
  XTTS_TEMP       0.1~1.0, 낮을수록 발음이 덜 흔들림 (기본 0.55)
  XTTS_SPEED      0.8~1.5, 클수록 빠르게 (기본 1.15)

라이선스: XTTS v2 모델은 Coqui Public Model License(CPML) — 비상업 용도만 허용.
"""
from __future__ import annotations

import io
import os
import re
import threading
import time
import wave
from collections import OrderedDict
from pathlib import Path

import numpy as np
import torch
import uvicorn
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from ko_numbers import read_numbers

HERE = Path(__file__).resolve().parent
VOICE = Path(os.getenv("AURA_VOICE", HERE / "voices" / "aura.wav"))
HOST = os.getenv("XTTS_HOST", "127.0.0.1")
PORT = int(os.getenv("XTTS_PORT", "8020"))
DEVICE = os.getenv("XTTS_DEVICE") or ("cuda" if torch.cuda.is_available() else "cpu")
TEMP = float(os.getenv("XTTS_TEMP", "0.55"))
SPEED = float(os.getenv("XTTS_SPEED", "1.15"))
SR = 24000            # XTTS v2 출력 샘플레이트
MAX_TEXT = 600        # 한 번에 읽을 최대 길이 (긴 답변은 앞부분만)
MAX_CHUNK = 90        # 한국어는 한 덩어리가 길면 발음이 무너져서 끊어 읽는다

if not VOICE.exists():
    raise SystemExit(f"기준 음성이 없어요: {VOICE}")

print(f"[xtts] 모델 불러오는 중... (device={DEVICE}, 처음엔 약 1.8GB 다운로드)")
from TTS.api import TTS  # noqa: E402  (불러오는 데 오래 걸려서 안내 뒤에)

_tts = TTS("tts_models/multilingual/multi-dataset/xtts_v2").to(DEVICE)
_model = _tts.synthesizer.tts_model
# 기준 음성의 특징은 한 번만 계산해 두고 계속 재사용
_gpt_latent, _spk_emb = _model.get_conditioning_latents(audio_path=[str(VOICE)])
_lock = threading.Lock()  # 모델은 동시에 하나만
_cache: OrderedDict[str, bytes] = OrderedDict()  # 자주 쓰는 안내 문구는 바로 재생
print(f"[xtts] 준비 완료 · 기준 음성 {VOICE.name} · 속도 {SPEED} · http://{HOST}:{PORT}")


def clean(text: str) -> str:
    text = re.sub(r"```[\s\S]*?```", " ", text)
    text = re.sub(r"[#*`>|_~\[\]]", " ", text)
    text = re.sub(r"\bAURA\b", "아우라", text, flags=re.I)
    text = read_numbers(text)  # 8:10 → 여덟 시 십 분
    return re.sub(r"\s+", " ", text).strip()[:MAX_TEXT]


def chunks(text: str) -> list[str]:
    out: list[str] = []
    for s in re.split(r"(?<=[.!?。…])\s+", text):
        while len(s) > MAX_CHUNK:
            cut = s.rfind(",", 0, MAX_CHUNK)
            if cut < 30:
                cut = s.rfind(" ", 0, MAX_CHUNK)
            if cut < 30:
                cut = MAX_CHUNK
            out.append(s[:cut].strip(" ,"))
            s = s[cut + 1:].strip()
        if s.strip():
            out.append(s.strip())
    return out


def synth(text: str) -> bytes:
    parts: list[np.ndarray] = []
    gap = np.zeros(int(SR * 0.18), dtype=np.float32)  # 문장 사이 짧은 쉼
    for c in chunks(text):
        out = _model.inference(
            c, "ko", _gpt_latent, _spk_emb,
            temperature=TEMP, speed=SPEED, repetition_penalty=5.0,
        )
        w = out["wav"]
        w = w.cpu().numpy() if hasattr(w, "cpu") else np.asarray(w)
        parts += [w.astype(np.float32), gap]
    pcm = np.concatenate(parts) if parts else np.zeros(1, np.float32)
    pcm = np.clip(pcm, -1, 1)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(SR)
        f.writeframes((pcm * 32767).astype("<i2").tobytes())
    return buf.getvalue()


class Req(BaseModel):
    text: str


app = FastAPI(title="AURA voice")


@app.get("/")
@app.get("/health")
def health():
    return {"ok": True, "device": DEVICE, "voice": VOICE.name}


@app.post("/tts")
def tts(req: Req):
    from fastapi.responses import Response

    text = clean(req.text)
    if not text:
        raise HTTPException(400, "empty_text")
    if text in _cache:
        _cache.move_to_end(text)
        return Response(_cache[text], media_type="audio/wav")
    t0 = time.time()
    print(f"[xtts] 음성 만드는 중... ({len(text)}자: {text[:30]})", flush=True)
    with _lock:
        data = synth(text)
    print(f"[xtts] {len(text)}자 → {time.time() - t0:.1f}초")
    _cache[text] = data
    if len(_cache) > 64:
        _cache.popitem(last=False)
    return Response(data, media_type="audio/wav")


if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning")
