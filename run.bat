@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title antigrafiti By Tenzu Cekking IP Prox - Launcher

:: 1. Pastikan Node.js sudah terinstal
where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js belum terinstal di komputer ini!
    echo Silakan unduh dan instal Node.js LTS di: https://nodejs.org/
    pause
    exit /b 1
)

:: 2. Instal dependensi npm HANYA SEKALI saat awal (skip jika sudah terinstal)
if not exist "node_modules\express\package.json" (
    echo ==============================================================
    echo   antigrafiti By Tenzu Cekking IP Prox
    echo   Instalasi awal dependensi npm (hanya sekali jalan)...
    echo ==============================================================
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        echo [ERROR] Gagal menginstal dependensi npm. Periksa koneksi internet Anda.
        pause
        exit /b 1
    )
    echo installed>"node_modules\.setup_done"
)

:: 3. Cek apakah server sudah berjalan di port 3456
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 http://127.0.0.1:3456/api/health; exit 0 } catch { exit 1 }" >nul 2>nul
if not errorlevel 1 (
    start "" "http://localhost:3456"
    exit /b 0
)

:: 4. Jalankan Node.js secara HIDDEN CMD via launcher.vbs lalu tutup CMD ini
wscript.exe //B //Nologo "%~dp0launcher.vbs"
exit /b 0
