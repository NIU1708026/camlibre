@echo off
chcp 65001 >nul
cd /d "%~dp0"
title CamLibre
if not exist node_modules (
  echo Instalando dependencias...
  call npm install --omit=dev
)
node obs.js
start "" http://127.0.0.1:8080/
node server.js
pause
