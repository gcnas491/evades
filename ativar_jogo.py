"""Ativa a tela do Sandbox dentro do painel e configura o iniciar-laboratorio.bat."""
import json
from pathlib import Path

TRAINER_DIR = Path.cwd() / "local-trainer-v6"

# 1. Painel Lado a Lado (Jogo à esquerda + Examinadora à direita)
painel_html = '''<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Evades — Laboratório Neural v6.0</title>
  <style>
    :root { --bg: #121716; --surface: #1e2523; --fg: #f0f4f2; --line: #2e3b37; --accent: #0088ff; }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--fg); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; flex-direction: column; height: 100vh; overflow: hidden; }
    header { padding: 12px 20px; background: var(--surface); border-bottom: 1px solid var(--line); display: flex; justify-content: space-between; align-items: center; }
    h1 { margin: 0; font-size: 20px; }
    #status { font-size: 14px; color: #a0b2aa; }
    main { display: grid; grid-template-columns: 1fr 380px; flex: 1; height: calc(100vh - 55px); }
    
    /* Área do Jogo */
    .game-pane { display: flex; flex-direction: column; border-right: 1px solid var(--line); background: #000; }
    .toolbar { padding: 10px 16px; background: #18201e; border-bottom: 1px solid var(--line); display: flex; gap: 10px; align-items: center; }
    iframe { width: 100%; flex: 1; border: 0; background: #000; }
    
    /* Área da Examinadora */
    .chat-pane { display: flex; flex-direction: column; background: var(--surface); padding: 16px; }
    #log { flex: 1; overflow-y: auto; background: #151b19; border: 1px solid var(--line); border-radius: 6px; padding: 12px; margin-bottom: 12px; font-size: 13px; line-height: 1.5; }
    form { display: flex; gap: 8px; }
    input { flex: 1; background: #121716; border: 1px solid var(--line); color: #fff; padding: 10px; border-radius: 4px; }
    button { background: var(--accent); color: #fff; border: 0; padding: 10px 18px; border-radius: 4px; cursor: pointer; font-weight: bold; }
    button:hover { opacity: 0.9; }
    .badge { background: #283732; padding: 4px 8px; border-radius: 4px; font-size: 12px; }
  </style>
</head>
<body>
  <header>
    <h1>Laboratório Neural Evades v6.0</h1>
    <div id="status">Conectando...</div>
  </header>
  <main>
    <section class="game-pane">
      <div class="toolbar">
        <span class="badge">Sandbox Local</span>
        <span style="font-size: 13px; color: #88d7b7;">F2 ativa/desativa a IA | F8/F9 controla a movimentação</span>
        <a href="/jogo/index.html?train=1" target="_blank" style="margin-left: auto; color: #58a6ff; font-size: 13px; text-decoration: none;">Abrir em nova aba ↗</a>
      </div>
      <iframe id="game" src="/jogo/index.html?train=1" title="Evades Sandbox"></iframe>
    </section>
    <section class="chat-pane">
      <h3 style="margin-top: 0;">Examinadora (Ollama)</h3>
      <div id="log"></div>
      <form id="chat-form">
        <input id="msg" placeholder="Converse com a Examinadora..." autocomplete="off" />
        <button type="submit">Enviar</button>
      </form>
    </section>
  </main>
  <script>
    async function loadStatus() {
      try {
        const r = await fetch('/api/status');
        const d = await r.json();
        document.getElementById('status').innerHTML = `<b>Política:</b> ${d.policy ? 'v' + d.policy : 'Inicial'} | <b>Examinadora:</b> ${d.busy ? 'Pensando...' : 'Livre'}`;
        const log = document.getElementById('log');
        log.innerHTML = d.events.map(e => `<div style="margin-bottom: 8px;"><b>[${e.kind}]</b> ${e.message}</div>`).join('');
      } catch (err) {}
    }
    document.getElementById('chat-form').onsubmit = async (e) => {
      e.preventDefault();
      const input = document.getElementById('msg');
      if (!input.value.trim()) return;
      await fetch('/api/chat', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ msg: input.value }) });
      input.value = '';
      loadStatus();
    };
    setInterval(loadStatus, 2000);
    loadStatus();
  </script>
</body>
</html>
'''

(TRAINER_DIR / "examiner" / "painel.html").write_text(painel_html, encoding="utf-8")

# 2. Iniciar-laboratorio.bat abrindo o Painel Completo e o Jogo em Tela Cheia
bat_content = '''@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Laboratorio Evades IA v6.0 (porta 8766)

set "PY="
py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
if not defined PY python -c "import sys" >nul 2>nul && set "PY=python"
if not defined PY (echo [ERRO] Python nao encontrado. & pause & exit /b 1)

echo Iniciando o Servidor v6.0 na porta 8766...
start "Servidor Neural v6.0" cmd /k %PY% examiner\\server.py
timeout /t 2 /nobreak >nul

start "" "http://127.0.0.1:8766/painel"
start "" "http://127.0.0.1:8766/jogo/index.html?train=1"

echo.
echo ========================================================
echo Painel Integrado: http://127.0.0.1:8766/painel
echo Jogo Dedicado:    http://127.0.0.1:8766/jogo/index.html?train=1
echo ========================================================
'''
(TRAINER_DIR / "iniciar-laboratorio.bat").write_text(bat_content, encoding="utf-8")

print("[OK] Painel atualizado com a tela do Sandbox!")
print("[OK] iniciar-laboratorio.bat atualizado para abrir o jogo!")
