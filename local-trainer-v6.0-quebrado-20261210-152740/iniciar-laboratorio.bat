@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Laboratorio Evades IA v6.0 (porta 8766)

set "PY="
py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
if not defined PY python -c "import sys" >nul 2>nul && set "PY=python"
if not defined PY (echo [ERRO] Python nao encontrado. & pause & exit /b 1)

echo Iniciando o Servidor v6.0 na porta 8766...
start "Servidor Neural v6.0" cmd /k %PY% examiner\server.py
timeout /t 2 /nobreak >nul

start "" "http://127.0.0.1:8766/painel"
start "" "http://127.0.0.1:8766/jogo/index.html?train=1"

echo.
echo ========================================================
echo Painel Integrado: http://127.0.0.1:8766/painel
echo Jogo Dedicado:    http://127.0.0.1:8766/jogo/index.html?train=1
echo ========================================================
