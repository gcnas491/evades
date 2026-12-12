@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Laboratorio Evades IA (porta 8766)
where python >nul 2>nul || (echo [ERRO] Python nao encontrado no PATH. & pause & exit /b 1)
where node >nul 2>nul || (echo [ERRO] Node.js nao encontrado. Instale o LTS em https://nodejs.org & pause & exit /b 1)
where ollama >nul 2>nul || echo [AVISO] Ollama nao encontrado no PATH. A Examinadora vai usar so o ajuste heuristico.
ollama list 2>nul | findstr /i "qwen2.5vl" >nul || (echo Baixando o OLHEIRO qwen2.5vl:7b, uns 6 GB, so na primeira vez... & ollama pull qwen2.5vl:7b)
echo Aquecendo o modelo local (pode levar 1 minuto na CPU)...
start "" /b ollama run qwen2.5-coder:7b "Responda apenas: OK" >nul 2>nul
start "Examinadora - servidor 8766" cmd /k python examiner\server.py
timeout /t 3 /nobreak >nul
start "" "http://127.0.0.1:8766/painel"
start "" "http://127.0.0.1:8766/jogo/index.html?train=1"
echo.
echo Jogo:   http://127.0.0.1:8766/jogo/index.html?train=1
echo Painel: http://127.0.0.1:8766/painel
echo F2 liga/desliga a IA, F9 para o treino. Feche a janela do servidor para encerrar.
