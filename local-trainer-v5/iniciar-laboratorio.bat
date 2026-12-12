@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Laboratorio Evades IA (porta 8766)
rem v5.6: acha o Python de verdade (o "python" da Microsoft Store e so um atalho que nao roda nada)
set "PY="
py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
if not defined PY python -c "import sys" >nul 2>nul && set "PY=python"
if not defined PY for /d %%D in ("%LOCALAPPDATA%\Programs\Python\Python3*") do if exist "%%D\python.exe" set "PY="%%D\python.exe""
if not defined PY (echo [ERRO] Python nao encontrado. Instale em https://www.python.org e marque "Add to PATH". & pause & exit /b 1)
echo Python: %PY%
where node >nul 2>nul || (echo [ERRO] Node.js nao encontrado. Instale o LTS em https://nodejs.org & pause & exit /b 1)
where ollama >nul 2>nul || echo [AVISO] Ollama nao encontrado no PATH. A Examinadora vai usar so o ajuste heuristico.
ollama list 2>nul | findstr /i "qwen2.5vl" >nul || (echo Baixando o OLHEIRO qwen2.5vl:7b, uns 6 GB, so na primeira vez... & ollama pull qwen2.5vl:7b)
echo Aquecendo o modelo local (pode levar 1 minuto na CPU)...
start "" /b ollama run qwen2.5-coder:7b "Responda apenas: OK" >nul 2>nul
start "Examinadora - servidor 8766" cmd /k %PY% examiner\server.py
timeout /t 3 /nobreak >nul
start "" "http://127.0.0.1:8766/painel"
start "" "http://127.0.0.1:8766/jogo/index.html?train=1"
echo.
echo Jogo:   http://127.0.0.1:8766/jogo/index.html?train=1
echo Painel: http://127.0.0.1:8766/painel
echo F2 liga/desliga a IA, F9 para o treino. Feche a janela do servidor para encerrar.
