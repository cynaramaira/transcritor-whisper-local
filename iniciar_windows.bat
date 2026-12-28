@echo off
cd /d "%~dp0"
title Transcritor Whisper Local

where node >nul 2>&1
if errorlevel 1 (
    echo [ERRO] Node.js nao encontrado.
    pause
    exit /b 1
)

echo Iniciando Transcritor Whisper Local...
start "" "http://localhost:3456"
node server.js
pause
