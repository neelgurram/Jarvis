@echo off
rem ============================================================
rem  JARVIS launcher — starts the host silently if it isn't
rem  running, then opens JARVIS as a standalone app window.
rem ============================================================
cd /d "%~dp0"

rem Already online?
python -c "import socket;socket.create_connection(('127.0.0.1',8020),1).close()" >nul 2>&1
if not errorlevel 1 goto :open

rem Boot the host hidden (no console window).
powershell -NoProfile -Command "Start-Process -WindowStyle Hidden -FilePath 'python.exe' -ArgumentList 'run.py' -WorkingDirectory '%~dp0'"

rem Wait for it to come up (max ~20s — first boot loads voice models).
for /l %%i in (1,1,40) do (
  python -c "import socket;socket.create_connection(('127.0.0.1',8020),0.5).close()" >nul 2>&1
  if not errorlevel 1 goto :open
  timeout /t 1 /nobreak >nul
)

:open
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if exist "%EDGE%" (
  start "" "%EDGE%" --app=http://localhost:8020/ --window-size=1440,900
) else (
  start "" http://localhost:8020/
)
exit /b 0
