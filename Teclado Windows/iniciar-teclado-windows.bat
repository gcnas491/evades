@echo off
cd /d "%~dp0"
py -3 --version >nul 2>&1
if errorlevel 1 (
  echo Instale Python 3.10 ou superior em https://www.python.org/downloads/windows/
  pause
  exit /b 1
)
if not exist ".venv\Scripts\python.exe" py -3 -m venv .venv
if errorlevel 1 goto erro
.venv\Scripts\python.exe -m pip install -r requirements-windows.txt
if errorlevel 1 goto erro
.venv\Scripts\python.exe windows_bridge.py
pause
exit /b
:erro
echo Falha ao preparar a ponte. Confira a instalacao do Python e a conexao.
pause
exit /b 1
