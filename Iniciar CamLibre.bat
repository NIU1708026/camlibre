@echo off
chcp 65001 >nul
cd /d "%~dp0"
title CamLibre
if not exist node_modules (
  echo Instalando dependencias...
  call npm install --omit=dev
)
node obs.js
node server.js --abrir-panel
pause
