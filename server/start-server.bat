@echo off
rem WIRECRASH relay server: double-click to start. Keep this window open while people play.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Install it with:  winget install OpenJS.NodeJS.LTS  then run this again. & pause & exit /b 1)
if not exist node_modules (echo Installing... & call npm install --omit=dev)
start "wirecrash relay" cmd /k node relay.mjs
where cloudflared >nul 2>nul || (echo cloudflared is not installed. Install it with:  winget install Cloudflare.cloudflared  then run this again. & pause & exit /b 1)
if exist tunnel.txt (set /p TUNNEL=<tunnel.txt) else (set TUNNEL=)
if defined TUNNEL (cloudflared tunnel run --url http://localhost:8787 %TUNNEL%) else (echo Starting a temporary public address: look for the https://....trycloudflare.com line below. & cloudflared tunnel --url http://localhost:8787)
