@echo off
setlocal
cd /d "%~dp0"

if exist ".server.pid" (
    set /p SERVER_PID=<".server.pid"
    if defined SERVER_PID (
        taskkill /PID %SERVER_PID% /F >nul 2>nul
    )
    del /q ".server.pid" >nul 2>nul
)

exit /b 0
