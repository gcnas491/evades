"""Servidor do laboratorio local (porta 8766, so 127.0.0.1).

  http://127.0.0.1:8766/jogo/index.html?train=1   -> sandbox Ravel com a IA JOGADORA treinando
  http://127.0.0.1:8766/painel                    -> painel: versoes, mortes, exames, rollback

A porta 8765 continua reservada para a ponte do Windows; este servidor nunca a usa.
"""
import json, mimetypes, queue, re, statistics, sys, threading, time
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse, unquote

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import ROOT, CLIPS_DIR, load_config, log, now_iso, read_jsonl, CHANGELOG, EVENTS
import versions
from versions import MODULES, BRAIN, VISION
from examiner import Examiner

CFG = load_config()
EX = Examiner()
Q = queue.Queue()
STATE = {
    "started": now_iso(), "deaths": 0, "last_heartbeat": None, "alive_ms": 0, "client_brain": None, "client_vision": None,
    "probation": None, "skipped": 0, "auto_resets": 0, "brain_errors": [],
}
ALIVE = {}  # "b<cerebro>-v<visao>" -> lista de tempos vivos (ms) entre mortes
LOCK = threading.Lock()

def median(xs):
    return statistics.median(xs) if xs else 0

def on_promoted(module, new_v, prev_v, prev_key):
    with LOCK:
        STATE["probation"] = {"module": module, "version": new_v, "prev": prev_v, "key": versions.ai_key(),
                              "prev_key": prev_key, "since": now_iso()}

def check_probation():
    p = STATE["probation"]
    if not p:
        return
    new = ALIVE.get(p["key"], [])
    if len(new) < CFG.get("probation_deaths", 6):
        return
    base = ALIVE.get(p["prev_key"], [])[-20:]
    m_new, m_base = median(new), median(base)
    STATE["probation"] = None
    mod = MODULES[p["module"]]
    if len(base) >= 3 and m_new < m_base * CFG.get("probation_min_ratio", 0.85):
        mod.rollback(p["prev"], f"observacao no jogo: {mod.name} v{p['version']} viveu {m_new/1000:.1f}s (mediana) contra {m_base/1000:.1f}s da v{p['prev']}")
        ALIVE[versions.ai_key()] = list(base)
    else:
        log(f"{mod.name} v{p['version']} aprovada no jogo: mediana {m_new/1000:.1f}s (antes {m_base/1000:.1f}s)")

def worker():
    while True:
        ep = Q.get()
        while not Q.empty():  # so a morte mais recente e examinada
            Q.get_nowait(); STATE["skipped"] += 1
        prev_key = versions.ai_key()
        prev = {m: MODULES[m].current_version() for m in MODULES}
        res = EX.handle(ep)
        if res.get("ok"):
            mod = res.get("modulo", "brain")
            on_promoted(mod, res["versao"], prev[mod], prev_key)

PLAYER_TAG = '<script src="/player/evades-ai-jogadora.user.js?v={v}"></script>'
SCRIPT_RE = re.compile(r'<script[^>]+src="[^"]*ai-pixel-test\.user\.js[^"]*"[^>]*></script>')

def inject_player(html):
    """Carrega a IA JOGADORA v5 no lugar do userscript antigo (sem precisar de Tampermonkey)."""
    tag = PLAYER_TAG.format(v=int(time.time()))
    if SCRIPT_RE.search(html):
        return SCRIPT_RE.sub(lambda m: tag, html, count=1)
    return html.replace("</body>", tag + "\n</body>", 1)

class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _json(self):
        n = int(self.headers.get("Content-Length", 0) or 0)
        if n > 5_000_000:
            raise ValueError("corpo grande demais")
        return json.loads(self.rfile.read(n) or b"{}")

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        if path in ("/", ""):
            self.send_response(302); self.send_header("Location", "/painel"); self.end_headers(); return
        if path == "/painel":
            return self._send(200, (ROOT / "examiner" / "painel.html").read_text(encoding="utf-8"), "text/html; charset=utf-8")
        if path == "/api/brain":
            code = versions.read_brain()
            return self._send(200, {"version": versions.version_of(code), "code": code})
        if path == "/api/vision":
            code = VISION.read()
            return self._send(200, {"version": VISION.version_of(code), "code": code})
        if path == "/api/status":
            hist = [h for h in read_jsonl(CHANGELOG, last=200)]
            return self._send(200, {
                **STATE, "brain_version": BRAIN.current_version(), "vision_version": VISION.current_version(), "examiner_busy": EX.busy,
                "model": CFG["model"], "vision_model": CFG.get("vision_model"), "last_exam": EX.last_result,
                "alive_median_s": {str(k): round(median(v[-20:]) / 1000, 1) for k, v in ALIVE.items()},
                "history": [h for h in hist if h.get("type") in ("promote", "rollback")][-25:],
                "exams": [h for h in hist if h.get("type") == "exame"][-10:],
                "events": read_jsonl(EVENTS, last=30),
                "backups": [p.name for p in BRAIN.backups()][-30:] + [p.name for p in VISION.backups()][-30:],
            })
        m = re.fullmatch(r"/clips/(\d{5})/(\d{2})\.jpg", path)
        if m:
            f = CLIPS_DIR / m.group(1) / f"{m.group(2)}.jpg"
            if not f.is_file():
                return self._send(404, {"erro": "quadro nao encontrado"})
            return self._send(200, f.read_bytes(), "image/jpeg")
        if path.startswith("/player/") and path.endswith(".js"):
            f = (ROOT / "player" / Path(path).name)
            if not f.is_file():
                return self._send(404, {"erro": "arquivo nao encontrado"})
            return self._send(200, f.read_bytes(), "text/javascript; charset=utf-8")
        if path.startswith("/jogo/"):
            base = CFG["ravel_path"]
            f = (base / path[len("/jogo/"):]).resolve()
            if base not in f.parents and f != base or not f.is_file():
                return self._send(404, {"erro": "arquivo nao encontrado", "ravel_path": str(base)})
            ctype = mimetypes.guess_type(str(f))[0] or "application/octet-stream"
            if f.name == "index.html":
                return self._send(200, inject_player(f.read_text(encoding="utf-8")), "text/html; charset=utf-8")
            return self._send(200, f.read_bytes(), ctype)
        self._send(404, {"erro": "rota desconhecida"})

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            data = self._json()
        except Exception as e:
            return self._send(400, {"erro": str(e)})
        if path == "/api/death":
            ep_id = EX.save_episode(data)
            v = f"b{data.get('brainVersion')}-v{data.get('visionVersion', 0)}"
            with LOCK:
                STATE["deaths"] += int(data.get("count", 1) or 1)
                ALIVE.setdefault(v, []).append(int(data.get("aliveMs", 0) or 0))
            check_probation()
            if STATE["probation"] or EX.busy:
                STATE["skipped"] += 1
                log(f"morte {ep_id} salva como cenario (examinadora {'ocupada' if EX.busy else 'observando v' + str(STATE['probation']['version'])})")
            else:
                Q.put(data)
            return self._send(200, {"ok": True, "id": ep_id})
        if path == "/api/heartbeat":
            STATE["last_heartbeat"] = now_iso(); STATE["alive_ms"] = data.get("aliveMs", 0); STATE["client_brain"] = data.get("brainVersion"); STATE["client_vision"] = data.get("visionVersion")
            return self._send(200, {"ok": True})
        if path == "/api/brain-error":
            STATE["brain_errors"] = (STATE["brain_errors"] + [{**data, "at": now_iso()}])[-10:]
            mod = MODULES.get(data.get("module", "brain"), BRAIN)
            log(f"jogadora recusou {mod.name} v{data.get('version')}: {data.get('error')}")
            if data.get("version") == mod.current_version():
                prev = [h for h in versions.history(80) if h.get("type") == "promote" and h.get("module", "brain") == mod.name and h.get("to") == data.get("version")]
                if prev:
                    mod.rollback(prev[-1]["from"], f"{mod.name} v{data.get('version')} falhou no navegador: {data.get('error')}")
                    STATE["probation"] = None
            return self._send(200, {"ok": True})
        if path == "/api/event":
            if data.get("type") == "auto-reset":
                STATE["auto_resets"] += 1
            return self._send(200, {"ok": True})
        if path == "/api/rollback":
            try:
                mod = MODULES.get(data.get("module", "brain"), BRAIN)
                v = mod.rollback(int(data["version"]), "rollback manual pelo painel")
                STATE["probation"] = None
                return self._send(200, {"ok": True, "version": v})
            except Exception as e:
                return self._send(400, {"ok": False, "erro": str(e)})
        self._send(404, {"erro": "rota desconhecida"})

def _porta_ocupada(port):
    import socket
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0

def _checar_ollama():
    import urllib.request
    try:
        with urllib.request.urlopen(CFG["ollama_url"].rstrip("/") + "/api/tags", timeout=3) as r:
            nomes = {m.get("name", "") for m in json.loads(r.read().decode()).get("models", [])}
    except Exception:
        log("AVISO: Ollama DESLIGADO (" + CFG["ollama_url"] + "). A Examinadora nao vai consertar nada. Abra o Ollama ou rode 'ollama serve' em outra janela.")
        return
    for m in [CFG.get("model"), CFG.get("vision_model")]:
        if m and m not in nomes and (m + ":latest") not in nomes:
            log(f"AVISO: modelo {m} nao baixado no Ollama. Rode: ollama pull {m}")

def main():
    port = int(CFG.get("port", 8766))
    if _porta_ocupada(port):
        raise SystemExit(f"Ja existe um laboratorio ABERTO na porta {port}. Feche a outra janela do servidor antes (senao o jogo fala com o servidor velho).")
    _checar_ollama()
    if port == 8765:
        raise SystemExit("A porta 8765 e reservada a ponte do Windows. Use 8766 no config.json.")
    if not CFG["ravel_path"].exists():
        log(f"AVISO: pasta do Ravel nao encontrada em {CFG['ravel_path']} (ajuste 'ravel_dir' no config.json)")
    for m in MODULES.values():
        m.backup_current()
    threading.Thread(target=worker, daemon=True).start()
    srv = ThreadingHTTPServer(("127.0.0.1", port), H)
    log(f"Laboratorio ativo: jogo  http://127.0.0.1:{port}/jogo/index.html?train=1")
    log(f"                   painel http://127.0.0.1:{port}/painel   | cerebro v{BRAIN.current_version()} | visao v{VISION.current_version()} | modelo {CFG['model']} | olheiro {CFG.get('vision_model') or 'desligado'}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        log("servidor encerrado")

if __name__ == "__main__":
    main()
