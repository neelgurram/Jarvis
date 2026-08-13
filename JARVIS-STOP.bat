@echo off
rem ============================================================
rem  Fully quits JARVIS. Closing the app window is NOT enough —
rem  the host keeps running in the background by design (so your
rem  iPad/phone stay connected and wake-word keeps listening).
rem  Run this when you actually want him off.
rem ============================================================
setlocal enabledelayedexpansion
set FOUND=0
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":8020" ^| findstr "LISTENING"') do (
  taskkill /PID %%p /F >nul 2>&1
  set FOUND=1
)
if "!FOUND!"=="1" (
  echo JARVIS stopped.
) else (
  echo JARVIS wasn't running.
)
pause
