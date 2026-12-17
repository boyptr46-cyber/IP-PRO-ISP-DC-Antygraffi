@echo off
title Build AntyRemoteAgent.exe
cd /d "%~dp0"

echo ==================================================
echo   Build AntyRemoteAgent.exe (Standalone Windows)
echo ==================================================

if not exist ".venv" (
    python -m venv .venv
)
call .venv\Scripts\activate.bat
pip install -r requirements.txt pyinstaller
pyinstaller --onefile --name AntyRemoteAgent remote_agent.py

echo.
echo Selesai! File EXE tersedia di: dist\AntyRemoteAgent.exe
echo Letakkan file config.json di folder yang sama dengan AntyRemoteAgent.exe lalu klik 2x.
pause
