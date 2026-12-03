@echo off
rem AURA: start voice server (XTTS) + web (Next.js) in two windows
cd /d %~dp0
if exist tts-server\.venv\Scripts\activate.bat (
  start "AURA voice" cmd /k "cd /d %~dp0tts-server && call .venv\Scripts\activate.bat && python server.py"
) else (
  echo [AURA] tts-server\.venv not found - starting without XTTS voice
)
start "AURA web" cmd /k "cd /d %~dp0 && npm run dev"
