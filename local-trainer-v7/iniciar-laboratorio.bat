@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Laboratorio Evades IA v8 - 4 Jogadoras (porta 8766)
set "PY="
py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
if not defined PY python -c "import sys" >nul 2>nul && set "PY=python"
if not defined PY for /d %%D in ("%LOCALAPPDATA%\Programs\Python\Python3*") do if exist "%%D\python.exe" set "PY="%%D\python.exe""
if not defined PY (echo [ERRO] Python nao encontrado. Instale em https://www.python.org e marque "Add to PATH". & pause & exit /b 1)
echo Python: %PY%
where node >nul 2>nul || (echo [ERRO] Node.js nao encontrado. Instale o LTS em https://nodejs.org & pause & exit /b 1)
where ollama >nul 2>nul || echo [AVISO] Ollama nao encontrado no PATH. A selecao das Jogadoras vai sortear os ajustes sem a Examinadora.
echo Aquecendo a Examinadora qwen2.5-coder:7b (pode levar 1 minuto na CPU)...
start "" /b ollama run qwen2.5-coder:7b "Responda apenas: OK" >nul 2>nul
start "Examinadora - servidor 8766" cmd /k %PY% examiner\server.py
timeout /t 3 /nobreak >nul
start "" "http://127.0.0.1:8766/lab"
echo.
echo Aba do jogo (as 4 Jogadoras):  http://127.0.0.1:8766/lab
echo Relatorio completo:            http://127.0.0.1:8766/painel  (ou o botao "Relatorio completo" no /lab)
echo Deixe a aba do /lab VISIVEL: aba escondida faz o navegador desacelerar os jogos.
echo Nao abra o jogo sozinho em outra aba ao mesmo tempo.
echo F2 liga/desliga a IA, Q voce ensina, Home volta para a Area 1. Feche a janela do servidor para encerrar.
