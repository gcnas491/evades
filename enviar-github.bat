@echo off
rem Atalho para rodar o enviar-github.ps1 sem mexer em politicas do PowerShell.
rem Uso: .\enviar-github.bat   (aceita os mesmos parametros do .ps1, ex.: -SoMostrar)
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0enviar-github.ps1" %*
