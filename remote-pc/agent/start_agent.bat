@echo off
title AntyRemote PC Agent
cd /d "%~dp0"

echo ==================================================
echo   AntyRemote PC Agent - Auto Launcher (Windows)
echo ==================================================

if not exist "config.json" (
    echo [ERROR] File config.json belum ada di folder ini!
    echo Silakan buka Web Dashboard Anda, klik "Setup Agent" pada PC ini,
    echo lalu download file config.json dan simpan di folder ini.
    pause
    exit /b 1
)

python --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python 3 belum terinstall di PC ini.
    echo Download Python 3 di https://www.python.org/downloads/ (centang Add Python to PATH).
    pause
    exit /b 1
)

if not exist ".venv" (
    echo [1/2] Membuat virtual environment dan menginstall dependensi...
    python -m venv .venv
    call .venv\Scripts\activate.bat
    python -m pip install --upgrade pip --quiet
    pip install -r requirements.txt
) else (
    call .venv\Scripts\activate.bat
)

echo [2/2] Menjalankan AntyRemote PC Agent...
python remote_agent.py
pause
