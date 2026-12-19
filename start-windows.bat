@echo off
title SkyBlock CoinDesk - Live Profit Terminal
echo ===================================================
echo   SkyBlock CoinDesk - Live Hypixel Profit Terminal
echo ===================================================
echo.

where git >nul 2>nul
if %errorlevel% equ 0 (
    if exist ".git" (
        echo Checking GitHub for latest updates (git pull --ff-only)...
        git pull --ff-only
        echo.
    )
)

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Node.js is not installed!
    echo Please install Node.js LTS from https://nodejs.org/ and run this file again.
    echo.
    pause
    exit /b 1
)

echo Starting live server (polling Hypixel + Coflnet every 12s)...
echo Keep this window open while using SkyBlock CoinDesk in your browser.
echo.
start "" cmd /c "timeout /t 4 /nobreak >nul && start http://127.0.0.1:3456"
node server.js
pause
