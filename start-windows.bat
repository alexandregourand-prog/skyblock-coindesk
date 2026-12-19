@echo off
cd /d "%~dp0"
title SkyBlock CoinDesk - Live Profit Terminal
echo ===================================================
echo   SkyBlock CoinDesk - Live Hypixel Profit Terminal
echo ===================================================
echo.

where git >nul 2>nul
if errorlevel 1 goto :skip_git
if not exist ".git" goto :skip_git

echo Checking GitHub for latest updates...
git pull --ff-only
echo.

:skip_git
where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js is not installed!
    echo Please install Node.js LTS from https://nodejs.org/ and run this file again.
    echo.
    pause
    exit /b 1
)

echo Starting live server - polling Hypixel and Coflnet every 12s...
echo Keep this window open while using SkyBlock CoinDesk in your browser.
echo.
start "" cmd /c "timeout /t 4 /nobreak >nul && start http://127.0.0.1:3456"
node server.js
echo.
echo Server exited. Press any key to close this window.
pause
