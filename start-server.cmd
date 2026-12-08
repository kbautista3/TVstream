@echo off
cd /d "%~dp0"
start "TVStreamWeb" /b node server.js
echo TVStreamWeb started: http://127.0.0.1:8790
