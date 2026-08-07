@echo off
rem Start the JARVIS host silently (no window) if it isn't already running.
rem Used by the login-startup shortcut — his ears come online with the PC.
cd /d "%~dp0.."
python -c "import socket;socket.create_connection(('127.0.0.1',8020),1).close()" >nul 2>&1
if not errorlevel 1 exit /b 0
powershell -NoProfile -Command "Start-Process -WindowStyle Hidden -FilePath 'python.exe' -ArgumentList 'run.py' -WorkingDirectory '%cd%'"
exit /b 0
