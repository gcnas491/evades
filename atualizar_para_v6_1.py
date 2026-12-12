"""Evades IA - Laboratorio v6.1 (conserto da v6.0).

O QUE ACONTECEU
  A v6.0 trocou o laboratorio inteiro da v5 por um servidor que so tinha o chat:
  a IA JOGADORA nao era carregada (o ai-pixel-test.user.js nao existe mais e o servidor
  devolvia o painel no lugar), as mortes nao chegavam a Examinadora (/api/death dava 404)
  e nada era treinado.

O QUE ESTE SCRIPT FAZ
  1. Guarda a v6.0 quebrada como  local-trainer-v6.0-quebrado-<data>  (nao apaga nada).
  2. Cria a v6.1 a partir da sua local-trainer-v5 (ciclo completo: Jogadora por pixels ->
     morte -> Examinadora no Ollama -> replay/juiz -> versao nova -> observacao -> rollback),
     com todos os seus dados: cerebro, visao, backups, mortes, changelog e chat.
     A local-trainer-v5 continua intacta.
  3. Conserta a VISAO: os ajustes do chat (visao v4..v7) baixaram outsideLo para 30-35, e o
     miolo dos inimigos PRETOS (brilho ~33) passou a ser tratado como parede: ela parou de
     ve-los. Volta outsideLo 38 / outsideHi 64 (como versao nova, com backup e changelog) e
     impede a Examinadora de descer outsideLo abaixo de 36 de novo.
  4. Painel lado a lado (jogo + painel/chat da Examinadora) em http://127.0.0.1:8766/lab,
     abrindo o jogo UMA vez so (antes eram duas Jogadoras ao mesmo tempo).

COMO USAR
  Coloque este arquivo na pasta evades (ao lado de ravel-sandbox e local-trainer-v5) e rode:
      py atualizar_para_v6_1.py
  Depois feche a janela do servidor antigo e abra  local-trainer-v6\\iniciar-laboratorio.bat
"""
import json, re, shutil, sys, time
from pathlib import Path

MARK = "VERSAO-6.1.txt"

LAB_HTML = r'''<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Evades - Laboratorio Neural v6.1</title>
<style>
  :root{--bg:#121716;--surface:#1e2523;--fg:#f0f4f2;--line:#2e3b37;--muted:#a0b2aa}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--fg);font:14px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;display:flex;flex-direction:column;height:100vh;overflow:hidden}
  header{padding:10px 18px;background:var(--surface);border-bottom:1px solid var(--line);display:flex;gap:16px;align-items:center}
  h1{margin:0;font-size:18px}
  #st{font-size:13px;color:var(--muted);margin-left:auto}
  header a{color:#58a6ff;font-size:13px;text-decoration:none}
  main{display:grid;grid-template-columns:1fr var(--side,520px);flex:1;min-height:0}
  .game{display:flex;flex-direction:column;border-right:1px solid var(--line);background:#000;min-width:0}
  .bar{padding:8px 14px;background:#18201e;border-bottom:1px solid var(--line);font-size:13px;color:#88d7b7;display:flex;gap:12px;align-items:center}
  .bar button{margin-left:auto;background:#283732;color:#fff;border:0;border-radius:4px;padding:4px 10px;cursor:pointer}
  iframe{width:100%;flex:1;border:0;background:#000}
  .side{display:flex;flex-direction:column;min-width:0;background:#14161a}
</style>
</head>
<body>
<header>
  <h1>Laboratorio Neural Evades v6.1</h1>
  <a href="/painel" target="_blank">Painel em tela cheia</a>
  <div id="st">Conectando...</div>
</header>
<main>
  <section class="game">
    <div class="bar">F2 liga/desliga a IA &middot; F9 para o treino &middot; clique no jogo para ele receber as teclas
      <button id="wide" type="button">Painel maior/menor</button></div>
    <iframe id="jogo" src="/jogo/index.html?train=1" title="Evades - IA Jogadora"></iframe>
  </section>
  <section class="side">
    <iframe id="painel" src="/painel" title="Painel da Examinadora"></iframe>
  </section>
</main>
<script>
  const st = document.getElementById('st');
  document.getElementById('wide').onclick = () => {
    const m = document.querySelector('main');
    m.style.setProperty('--side', m.style.getPropertyValue('--side') === '760px' ? '520px' : '760px');
  };
  async function load() {
    try {
      const d = await (await fetch('/api/status')).json();
      const ex = d.examiner_busy || d.pending ? 'examinando...' : 'livre';
      const obs = d.probation ? ` | observando ${d.probation.module} v${d.probation.version}` : '';
      const hb = d.last_heartbeat ? '' : ' | <b style="color:#ff7b72">Jogadora ainda nao conectou</b>';
      st.innerHTML = `<b>Cerebro</b> v${d.brain_version} &middot; <b>Visao</b> v${d.vision_version} &middot; ` +
        `<b>Mortes</b> ${d.deaths} &middot; <b>Examinadora</b> ${ex}${obs}${hb}`;
    } catch (_) { st.textContent = 'Servidor desligado'; }
  }
  load(); setInterval(load, 2000);
</script>
</body>
</html>
'''

BAT = r'''@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Laboratorio Evades IA v6.1 (porta 8766)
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
start "" "http://127.0.0.1:8766/lab"
echo.
echo Laboratorio (jogo + Examinadora): http://127.0.0.1:8766/lab
echo So o painel:                      http://127.0.0.1:8766/painel
echo Nao abra o jogo em outra aba ao mesmo tempo: seriam duas Jogadoras mandando mortes.
echo F2 liga/desliga a IA, F9 para o treino. Feche a janela do servidor para encerrar.
'''


def fail(msg):
    print("[ERRO] " + msg)
    input("Aperte Enter para sair...") if sys.stdin and sys.stdin.isatty() else None
    sys.exit(1)


def patch(path, old, new, done_marker=None):
    """Troca old por new uma vez. Idempotente: se done_marker (ou new) ja estiver la, nao faz nada."""
    s = path.read_text(encoding="utf-8")
    if (done_marker or new) in s:
        return False
    if old not in s:
        fail(f"nao achei o trecho esperado em {path}: {old[:60]!r}. O arquivo foi alterado a mao?")
    path.write_text(s.replace(old, new, 1), encoding="utf-8")
    return True


def main():
    evades = Path.cwd()
    if evades.name.startswith("local-trainer"):
        evades = evades.parent
    v5, v6 = evades / "local-trainer-v5", evades / "local-trainer-v6"
    print(">> Pasta evades:", evades)
    if not (v5 / "examiner" / "server.py").is_file() or not (v5 / "player" / "evades-ai-jogadora.user.js").is_file():
        fail(f"nao achei a local-trainer-v5 completa em {v5}. Rode este script dentro da pasta evades.")
    if not (evades / "ravel-sandbox" / "ravel-main" / "index.html").is_file():
        print("[AVISO] nao achei ravel-sandbox/ravel-main/index.html; ajuste 'ravel_dir' no config.json depois.")

    # 1) guarda a v6.0 quebrada e cria a v6.1 a partir da v5
    if v6.exists() and not (v6 / MARK).exists():
        dest = evades / f"local-trainer-v6.0-quebrado-{time.strftime('%Y%m%d-%H%M%S')}"
        shutil.move(str(v6), str(dest))
        print(f" [OK] v6.0 antiga guardada em {dest.name}")
    if not v6.exists():
        shutil.copytree(v5, v6, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        print(" [OK] local-trainer-v6 criada a partir da v5 (cerebro, visao, backups, mortes e chat copiados)")
    else:
        print(" [OK] local-trainer-v6 ja e a v6.1; so conferindo os consertos")

    # 2) limites: a Examinadora nao pode mais fazer a parede engolir inimigos pretos
    ex = v6 / "examiner" / "examiner.py"
    patch(ex, '"outsideLo": (10, 90)', '"outsideLo": (36, 90)')
    patch(ex, "outsideLo 10-90", "outsideLo 36-90")
    patch(v6 / "tools" / "vision_tool.js", "outsideLo: [10, 90]", "outsideLo: [36, 90]")
    print(" [OK] limite novo: outsideLo >= 36 (inimigo preto ~0-33 nunca vira parede)")

    # 3) conserta a visao atual (como versao nova, com backup e changelog)
    vis = v6 / "player" / "vision.js"
    code = vis.read_text(encoding="utf-8")
    lo = re.search(r"(outsideLo:\s*)(\d+(?:\.\d+)?)", code)
    hi = re.search(r"(outsideHi:\s*)(\d+(?:\.\d+)?)", code)
    if lo and hi and (float(lo.group(2)) < 38 or float(hi.group(2)) > 64):
        old = f"outsideLo {lo.group(2)} / outsideHi {hi.group(2)}"
        new_code = code[:lo.start(2)] + "38" + code[lo.end(2):]
        hi = re.search(r"(outsideHi:\s*)(\d+(?:\.\d+)?)", new_code)
        new_code = new_code[:hi.start(2)] + "64" + new_code[hi.end(2):]
        sys.path.insert(0, str(v6 / "examiner"))
        import common, versions  # usa o versionamento do proprio laboratorio
        common.ensure_dirs()
        v = versions.VISION.promote(new_code, {
            "source": "atualizar_para_v6_1",
            "motivo": f"conserto: inimigos pretos eram tratados como parede ({old} -> outsideLo 38 / outsideHi 64)",
        })
        print(f" [OK] visao v{v}: {old} -> outsideLo 38 / outsideHi 64 (backup da anterior em backups/)")
    else:
        print(" [OK] visao ja estava com outsideLo >= 38 e outsideHi <= 64")

    # 4) painel lado a lado e .bat abrindo o jogo uma vez so
    (v6 / "examiner" / "lab.html").write_text(LAB_HTML, encoding="utf-8")
    srv = v6 / "examiner" / "server.py"
    patch(srv, 'self.send_header("Location", "/painel")', 'self.send_header("Location", "/lab")')
    patch(srv, '        if path == "/painel":\n',
          '        if path == "/lab":\n'
          '            return self._send(200, (ROOT / "examiner" / "lab.html").read_text(encoding="utf-8"), "text/html; charset=utf-8")\n'
          '        if path == "/painel":\n',
          done_marker='if path == "/lab":')
    patch(srv, 'log(f"Laboratorio ativo: jogo  http://127.0.0.1:{port}/jogo/index.html?train=1")',
          'log(f"Laboratorio v6.1 ativo: http://127.0.0.1:{port}/lab  (jogo + Examinadora)")')
    (v6 / "iniciar-laboratorio.bat").write_text(BAT, encoding="utf-8")
    print(" [OK] /lab criado (jogo a esquerda, painel e chat da Examinadora a direita)")

    (v6 / MARK).write_text(
        "Laboratorio Evades IA v6.1\n"
        f"Criado em {time.strftime('%Y-%m-%d %H:%M:%S')} a partir da local-trainer-v5.\n"
        "Abrir: iniciar-laboratorio.bat -> http://127.0.0.1:8766/lab\n", encoding="utf-8")

    print("\n[SUCESSO] Laboratorio v6.1 pronto.")
    print("  1. Feche a janela 'Servidor Neural v6.0' (senao a porta 8766 fica ocupada).")
    print("  2. Abra: local-trainer-v6\\iniciar-laboratorio.bat")
    print("  3. Opcional, para conferir: cd local-trainer-v6  e  py -m unittest discover tests")


if __name__ == "__main__":
    main()
