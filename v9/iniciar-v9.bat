@echo off
chcp 65001 >nul
cd /d "%~dp0.."
title Laboratorio v9 - Escola no simulador (8767)
set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
where node >nul 2>nul || (echo [ERRO] Node.js nao encontrado. Instale o Node LTS e abra o terminal de novo. & pause & exit /b 1)
where cargo >nul 2>nul || (echo [ERRO] Rust/cargo nao encontrado. Rode antes o atualizar_para_v9.py, ele instala. & pause & exit /b 1)
echo Compilando o simulador (so demora na primeira vez)...
pushd "evades-rust-main\evades-rust-main"
cargo +stable-x86_64-pc-windows-gnu build --release -p evades-trainer
if errorlevel 1 (popd & echo [ERRO] a compilacao falhou, veja acima. & pause & exit /b 1)
popd
echo.
echo Painel: http://127.0.0.1:8767/   (feche esta janela ou Ctrl+C para parar; o progresso fica salvo)
start "" /b cmd /c "timeout /t 4 >nul & start http://127.0.0.1:8767/"
node v9\escola.js
pause
