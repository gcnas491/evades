"""Servidor do laboratorio local (porta 8766, so 127.0.0.1).

  http://127.0.0.1:8766/jogo/index.html?train=1   -> sandbox Ravel com a IA JOGADORA treinando
  http://127.0.0.1:8766/painel                    -> painel: versoes, mortes, exames, rollback
  v8: http://127.0.0.1:8766/lab mostra as 4 Jogadoras (cada uma num jogo separado, servido em 127.0.0.2..5
      para cada uma ter o seu proprio processo no navegador) e /painel tem o relatorio completo das 4.

A porta 8765 continua reservada para a ponte do Windows; este servidor nunca a usa.
"""
import urllib.parse as _UP  # v8.1
import json, mimetypes, queue, re, statistics, sys, threading, time
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse, unquote, parse_qs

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
    "pending": None, "paused_for": None, "stalls": 0, "client_paused": False,  # v5.6
}
ALIVE = {}  # "b<cerebro>-v<visao>" -> lista de tempos vivos (ms) entre mortes
LOCK = threading.Lock()

# NEURAL-V7: cerebro neural da Jogadora + aulas da Examinadora
from neural import Neural
from populacao import Populacao  # V8: varias Jogadoras
def _ask_examinadora(msgs):
    import examiner as exmod
    # v8.4: na selecao a Examinadora tem no maximo pop_llm_timeout_s (padrao 90 s); depois vai por sorteio
    return exmod.ollama_chat(CFG, CFG["model"], msgs, fmt="json", timeout=CFG.get("pop_llm_timeout_s", 90))
POP = Populacao(CFG, _ask_examinadora)
NEU = POP.slots[0]          # J1 (a de sempre): chat, aulas pedidas e exames do cerebro antigo
BEATS = {}                  # V8: ultimo sinal de cada Jogadora
PROF = {"on": False, "t": 0.0, "desde": None}   # v8.4: tela da professora (voce joga, as redes param)

def prof_ativa():
    """v8.4: a tela da professora esta aberta (manda sinal a cada 5 s; sem sinal por 30 s = fechou)."""
    if PROF["on"] and time.time() - PROF["t"] > 30:
        PROF["on"] = False
        log("professora: a tela fechou sem avisar; as redes voltaram a jogar")
    return PROF["on"]

def slot_q(raw_path):
    """V8: qual Jogadora fez o pedido (?w=0..3, ou c = a campea so jogando)"""
    v = (parse_qs(urlparse(raw_path).query).get("w") or ["0"])[0]
    if v in ("c", "p"):          # c = a campea so jogando; p = v8.4 tela da professora
        return v
    try:
        i = int(v)
    except ValueError:
        return 0
    # v8.2: devolve o numero mesmo se a Jogadora foi desligada (antes caia na J1 e misturava os dados)
    return i if 0 <= i < 10 else 0

def salvar_jogadoras(n):
    """v8.2: grava o numero de Jogadoras no config.json (vale tambem na proxima vez que abrir)"""
    f = ROOT / "config.json"
    try:
        c = json.loads(f.read_text(encoding="utf-8"))
        c["jogadoras"] = int(n)
        tmp = f.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(c, ensure_ascii=False, indent=2), encoding="utf-8")
        for _ in range(10):
            try:
                tmp.replace(f); break
            except PermissionError:
                time.sleep(0.1)
    except Exception as e:
        log(f"nao consegui gravar jogadoras no config.json: {e}")

def neural_life(data, kind, w=0):
    """registra a vida na rede da Jogadora w; devolve True se a fase dela e da rede (sem exame do brain.js)."""
    try:
        POP.record_life(w, data.get("neural"), kind, data.get("aliveMs", 0), data.get("stillMs", 0))
    except Exception as e:
        log(f"rede neural: erro ao registrar vida: {e}")
    return POP.slot(w).tcfg["fase"] != "imitacao"

def neural_chat(msg):
    import examiner as exmod
    CHAT["busy"] = True
    try:
        r = NEU.start_lesson(msg, sync=True)
        if r.get("ok"):
            m = r.get("mudancas") or {}
            mud = ", ".join(f"{k} {a} -> {b}" for k, (a, b) in m.items()) or "nenhuma mudanca"
            exmod.chat_add("examinadora", f"{r.get('analise') or 'Aula dada.'} (aula {r.get('id')}: {mud})", ok=True, mudou=bool(m))
        else:
            exmod.chat_add("examinadora", "Nao consegui dar a aula: " + str(r.get("erro")), ok=False)
    finally:
        CHAT["busy"] = False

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
        try:
            with EXAM_LOCK:
                res = EX.handle(ep)
            if res.get("ok"):
                mod = res.get("modulo", "brain")
                on_promoted(mod, res["versao"], prev[mod], prev_key)
        finally:
            if STATE["paused_for"]:
                log(f"jogadora liberada (exame da {STATE['paused_for']} terminou)")
            STATE["pending"] = None; STATE["paused_for"] = None

EXAM_LOCK = threading.Lock()  # v5.7: chat e exame nao rodam ao mesmo tempo
CHAT_Q = queue.Queue()
CHAT = {"busy": False}

def chat_worker():
    import examiner as exmod
    while True:
        msg = CHAT_Q.get()
        CHAT["busy"] = True
        try:
            with EXAM_LOCK:
                prev_key = versions.ai_key()
                prev = {m: MODULES[m].current_version() for m in MODULES}
                vals = [median(v) for k, v in ALIVE.items() if k == versions.ai_key()]
                ctx = {"mortes_nesta_sessao": STATE["deaths"], "paradas_punidas": STATE["stalls"],
                       "vivo_mediana_s": round((vals[0] if vals else 0) / 1000, 1),
                       "em_observacao": STATE["probation"]}
                res = EX.chat(msg, ctx)
                if res.get("ok"):
                    on_promoted(res["modulo"], res["versao"], prev[res["modulo"]], prev_key)
        finally:
            CHAT["busy"] = False

def score_ms(data):
    """v5.6: no placar da observacao so conta o tempo vivo SE MEXENDO (ficar parada nao vale ponto)."""
    alive = int(data.get("aliveMs", 0) or 0)
    if not CFG.get("stall_score", True):
        return alive
    return max(0, alive - int(data.get("stillMs", 0) or 0))

def trainer_cfg():
    return {"pauseOnDeath": bool(CFG.get("pause_on_death", True)), "pauseMaxMs": int(CFG.get("pause_max_s", 900)) * 1000,
            "stallNudgeMs": int(float(CFG.get("stall_nudge_s", 5)) * 1000), "stallLimitMs": int(float(CFG.get("stall_limit_s", 15)) * 1000),
            "stallMinMove": float(CFG.get("stall_min_move", 1.5)),
            "revanches": int(CFG.get("cur_revanches", 2))}   # v8.2: vidas de treino no lugar da morte antes de voltar para a Area 1

def queue_exam(ep_id, data, what):
    """v5.6: manda para a Examinadora e diz a Jogadora para PAUSAR ate o exame acabar."""
    with LOCK:
        livre = not (STATE["probation"] or EX.busy or STATE["pending"])
        if livre:
            STATE["pending"] = ep_id
    if not livre:
        STATE["skipped"] += 1
        motivo = "ocupada" if (EX.busy or STATE["pending"]) else "observando v" + str(STATE["probation"]["version"])
        log(f"{what} {ep_id} salva como cenario (examinadora {motivo})")
        return {"ok": True, "id": ep_id, "pause": False}
    pause = bool(CFG.get("pause_on_death", True))
    if pause:
        STATE["paused_for"] = ep_id
        log(f"jogadora PAUSADA: esperando a examinadora terminar a {what} {ep_id}")
    Q.put(data)
    return {"ok": True, "id": ep_id, "pause": pause, "pause_max_s": int(CFG.get("pause_max_s", 900))}

PLAYER_TAG = '<script src="/player/neural.js?v={v}"></script><script src="/player/evades-ai-jogadora.user.js?v={v}"></script>'
SCRIPT_RE = re.compile(r'<script[^>]+src="[^"]*ai-pixel-test\.user\.js[^"]*"[^>]*></script>')

# v8.1: TODAS as Jogadoras com velocidade e regen no maximo e sem pontos para gastar.
# Cada Jogadora roda num endereco proprio (127.0.0.x) e o navegador guarda as opcoes do sandbox
# separadas por endereco; por isso cada uma estava com opcoes diferentes (a J3 tinha speed 8).
STATS_TAG = """<script>/* v8.1 lab: opcoes iguais para todas as Jogadoras */
(function(){ if (!/[?&]train=1/.test(location.search)) return;
  try { localStorage.max_stats = 'true'; localStorage.no_points = 'true'; localStorage.tournament_mode = 'false';
        localStorage.speedrun_mode = 'false'; localStorage.max_abilities = 'false'; } catch (e) {} })();
</script>"""

def inject_player(html):
    """Carrega a IA JOGADORA v5 no lugar do userscript antigo (sem precisar de Tampermonkey)."""
    if '<script src="listeners.js"></script>' in html:
        html = html.replace('<script src="listeners.js"></script>', STATS_TAG + '\n  <script src="listeners.js"></script>', 1)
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
        try:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (ConnectionError, OSError):
            # v8.2: a aba fechou/recarregou antes da resposta (WinError 10053): nao e erro do laboratorio
            pass

    def _json(self):
        n = int(self.headers.get("Content-Length", 0) or 0)
        if n > 5_000_000:
            raise ValueError("corpo grande demais")
        return json.loads(self.rfile.read(n) or b"{}")

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        w = slot_q(self.path)
        S = POP.slot(0 if w in ("c", "p") else w)
        if w not in ("c", "p") and not POP.ativa(w) and path.startswith("/api/neural"):   # v8.2: Jogadora desligada
            return self._send(200, {"ok": False, "desligada": True})
        if path in ("/", ""):
            self.send_response(302); self.send_header("Location", "/lab"); self.end_headers(); return
        if path == "/lab":
            return self._send(200, (ROOT / "examiner" / "lab.html").read_text(encoding="utf-8"), "text/html; charset=utf-8")
        if path == "/professora":   # v8.4: voce joga numa tela grande e as redes aprendem
            return self._send(200, (ROOT / "examiner" / "professora.html").read_text(encoding="utf-8"), "text/html; charset=utf-8")
        if path == "/api/professora":
            hs = NEU.human_stats() if hasattr(NEU, "human_stats") else {}
            return self._send(200, {"on": prof_ativa(), "desde": PROF["desde"], "demos_total": NEU.demos_total(), "humano": hs,
                                    "jogadoras": POP.n})
        if path == "/painel":
            return self._send(200, (ROOT / "examiner" / "painel.html").read_text(encoding="utf-8"), "text/html; charset=utf-8")
        if path == "/api/neural/demos":  # V7-2: suas jogadas guardadas
            from urllib.parse import parse_qs
            q = parse_qs(urlparse(self.path).query)
            try:
                lim = int((q.get("limit") or ["20000"])[0])
            except ValueError:
                lim = 20000
            return self._send(200, NEU.demos(lim))
        if path == "/api/pop":  # V8: as Jogadoras (v8.1: ate 10)
            r = POP.resumo()
            r["hosts"] = (STATE.get("hosts") or [])[:POP.n]
            now = time.time()
            for j in r["jogadoras"]:
                b = BEATS.get(j["slot"])
                j["conectada"] = bool(b and now - b["t"] < 20)
                j["pausada"] = bool(b and b.get("paused"))
                j["spd"] = b.get("spd") if b else None
            return self._send(200, r)
        if path == "/api/neural":  # NEURAL-V7 (v8.4: a tela da professora usa a campea so para mostrar a concordancia)
            if w == "p":
                c = POP.campea_get()
                if not c.get("weights"):
                    c = {**S.get(), "campea": False}
                return self._send(200, c)
            return self._send(200, POP.campea_get() if w == "c" else S.get())
        if path == "/api/neural/sync":
            if w in ("c", "p"):
                c = POP.campea_get(); c.pop("weights", None)
                if w == "p":
                    c["demos_total"] = NEU.demos_total()
                return self._send(200, c)
            q = _UP.parse_qs(_UP.urlparse(self.path).query)
            try:
                h = int((q.get("h") or [""])[0])
            except ValueError:
                h = None
            r = S.sync(h)
            r["escola_seq"] = int(POP.st.get("escola_seq", 0))
            r["professora"] = prof_ativa()
            return self._send(200, r)
        if path == "/api/neural/escola":  # V8.1: trechos das vidas que passaram de area (de todas)
            q = _UP.parse_qs(_UP.urlparse(self.path).query)
            try:
                since = int((q.get("since") or ["0"])[0])
            except ValueError:
                since = 0
            return self._send(200, POP.get_escola(since))
        if path == "/api/neural/stats":
            return self._send(200, S.stats())
        if path == "/api/brain":
            code = versions.read_brain()
            return self._send(200, {"version": versions.version_of(code), "code": code})
        if path == "/api/chat":
            import examiner as exmod
            return self._send(200, {"busy": CHAT["busy"] or not CHAT_Q.empty(), "itens": exmod.chat_history(80)})
        if path == "/api/exam":
            last = EX.last_result or {}
            return self._send(200, {"busy": bool(EX.busy or STATE["pending"]), "id": STATE["pending"],
                                    "brain_version": BRAIN.current_version(), "vision_version": VISION.current_version(),
                                    "last": {k: last.get(k) for k in ("ok", "versao", "modulo", "morte")} if last else None})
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
        w = slot_q(self.path)
        if path == "/api/professora":   # v8.4: liga/desliga a tela da professora (e o sinal de vida dela)
            on = bool(data.get("on"))
            if on and not PROF["on"]:
                PROF["desde"] = now_iso()
                log("professora: VOCE vai jogar; todas as redes PARARAM e vao aprender com as suas jogadas")
            elif not on and PROF["on"]:
                log("professora: fim do ensino; as redes voltaram a jogar (vida nova da Area 1)")
                PROF["desde"] = None
            PROF["on"] = on; PROF["t"] = time.time()
            return self._send(200, {"ok": True, "on": PROF["on"], "demos_total": NEU.demos_total()})
        if w == "p":   # v8.4: a aba da tela da professora (voce jogando)
            if path == "/api/heartbeat":
                if PROF["on"]:
                    PROF["t"] = time.time()
                return self._send(200, {"ok": True, "trainer": {**trainer_cfg(), "pauseOnDeath": False}, "professora": prof_ativa()})
            if path in ("/api/death", "/api/stall"):
                nd = data.get("neural")
                if isinstance(nd, dict) and nd.get("humano"):
                    NEU.record_life(nd, "morte" if path == "/api/death" else "parada", data.get("aliveMs", 0))
                return self._send(200, {"ok": True, "pause": False, "humano": True})
            if path == "/api/neural/demo":
                return self._send(200, NEU.add_demos(data))
            if path == "/api/neural/sessao":
                return self._send(200, NEU.sessao(data))
            if path.startswith("/api/neural/"):
                return self._send(200, {"ok": False, "erro": "a tela da professora nao salva pesos"})
            if path in ("/api/event", "/api/brain-error"):
                return self._send(200, {"ok": True})
        if w == "c":  # V8: a campea so joga (nao treina, nao manda mortes para ninguem)
            if path == "/api/heartbeat":
                return self._send(200, {"ok": True, "trainer": {**trainer_cfg(), "pauseOnDeath": False}})
            if path in ("/api/death", "/api/stall"):
                return self._send(200, {"ok": True, "pause": False, "campea": True})
            if path.startswith("/api/neural/"):
                return self._send(200, {"ok": False, "erro": "a campea so joga"})
        if path == "/api/pop/jogadoras":  # v8.2: botoes - e + do /lab
            try:
                n = int(data.get("n"))
            except (TypeError, ValueError):
                return self._send(400, {"ok": False, "erro": "n invalido"})
            n = POP.resize(n)
            CFG["jogadoras"] = n
            salvar_jogadoras(n)
            return self._send(200, {"ok": True, "n": n})
        if not POP.ativa(w):   # v8.2: aba de uma Jogadora que foi desligada: nao mistura com a J1
            return self._send(200, {"ok": False, "desligada": True, "pause": False})
        S = POP.slot(w)
        if path == "/api/pop/rodada":  # V8: selecao agora (pelo painel)
            r = POP.check_round(force=True)
            return self._send(200, r or {"ok": False, "erro": "selecao ja em andamento ou so 1 Jogadora"})
        if path == "/api/neural/sessao":  # V7-3: cada ensino com Q vira uma linha da tabela de impacto
            return self._send(200, S.sessao(data))
        if path == "/api/neural/demo":  # V7-2 (v8.1: as jogadas valem para todas as Jogadoras)
            return self._send(200, NEU.add_demos(data))
        if path == "/api/neural/escola":  # V8.1
            return self._send(200, POP.add_escola(w, data))
        if path == "/api/neural/save":  # NEURAL-V7
            return self._send(200, S.save_weights(data))
        if path == "/api/neural/fase":
            try:
                alvo = POP.slots if data.get("todas") else [S]
                if data.get("auto"):
                    for X in alvo:
                        X.st["fase_auto"] = True; X._auto_phase(); X._save_state()
                    return self._send(200, {"ok": True, "fase": S.tcfg["fase"], "auto": True})
                for X in alvo:
                    X.set_phase(str(data.get("fase")), "manual pelo painel", auto=False)
                return self._send(200, {"ok": True, "fase": S.tcfg["fase"]})
            except Exception as e:
                return self._send(400, {"ok": False, "erro": str(e)})
        if path == "/api/neural/aula":
            return self._send(200, S.start_lesson(str(data.get("pedido") or "").strip()[:600] or None))
        if path == "/api/neural/rollback":
            try:
                return self._send(200, {"ok": True, "version": S.rollback(data.get("version"), "pelo painel")})
            except Exception as e:
                return self._send(400, {"ok": False, "erro": str(e)})
        if path == "/api/neural/reset":
            S.reset("pelo painel")
            return self._send(200, {"ok": True})
        if path == "/api/death":
            if isinstance(data.get("neural"), dict) and data["neural"].get("humano"):  # V7-2: foi VOCE jogando
                S.record_life(data["neural"], "morte", data.get("aliveMs", 0))
                return self._send(200, {"ok": True, "pause": False, "humano": True})
            data.pop("kind", None)
            if w != 0 or prof_ativa():  # V8: J2..J4 so aprendem com a morte (sem exame, sem pausa, sem caixa-preta em disco)
                with LOCK:
                    STATE["deaths"] += int(data.get("count", 1) or 1)
                if not data.get("paused") and not prof_ativa():
                    neural_life(data, "morte", w)
                return self._send(200, {"ok": True, "pause": False, "neural": S.tcfg["fase"], "w": w})
            paused = bool(data.get("paused"))
            ep_id = EX.save_episode(data)
            v = f"b{data.get('brainVersion')}-v{data.get('visionVersion', 0)}"
            with LOCK:
                STATE["deaths"] += int(data.get("count", 1) or 1)
                if not paused:
                    ALIVE.setdefault(v, []).append(score_ms(data))
            if paused:
                neural_life({**data, "neural": None}, "morte")
            if paused:  # morreu parada enquanto esperava o exame: nao e culpa do cerebro
                STATE["skipped"] += 1
                log(f"morte {ep_id} durante a pausa: salva so como cenario")
                return self._send(200, {"ok": True, "id": ep_id, "pause": False})
            rede_joga = neural_life(data, "morte")
            check_probation()
            if rede_joga:  # a rede aprende sozinha com a morte; o brain.js nao e reexaminado
                return self._send(200, {"ok": True, "id": ep_id, "pause": False, "neural": NEU.tcfg["fase"]})
            return self._send(200, queue_exam(ep_id, data, "morte"))
        if path == "/api/chat":
            import examiner as exmod
            msg = str(data.get("msg") or "").strip()[:1000]
            if not msg:
                return self._send(400, {"ok": False, "erro": "mensagem vazia"})
            exmod.chat_add("voce", msg)
            if NEU.tcfg["fase"] != "imitacao":
                threading.Thread(target=neural_chat, args=(msg,), daemon=True).start()
                return self._send(200, {"ok": True, "aviso": " (a Examinadora vai dar uma aula para a rede)"})
            CHAT_Q.put(msg)
            espera = " (a Examinadora esta terminando um exame, ja ja responde)" if EX.busy else ""
            return self._send(200, {"ok": True, "aviso": espera})
        if path == "/api/stall":
            if isinstance(data.get("neural"), dict) and data["neural"].get("humano"):  # V7-2: foi VOCE jogando
                S.record_life(data["neural"], "parada", data.get("aliveMs", 0))
                return self._send(200, {"ok": True, "pause": False, "humano": True})
            if w != 0:  # V8: J2..J4: a parada conta como vida perdida e ela destrava sozinha (pausa curta)
                with LOCK:
                    STATE["stalls"] += 1
                neural_life({**data, "kind": "parada"}, "parada", w)
                return self._send(200, {"ok": True, "pause": True, "force": True, "pause_max_s": 3, "neural": S.tcfg["fase"], "w": w})
            data["kind"] = "parada"
            ep_id = EX.save_episode(data)
            v = f"b{data.get('brainVersion')}-v{data.get('visionVersion', 0)}"
            with LOCK:
                STATE["stalls"] += 1
                ALIVE.setdefault(v, []).append(score_ms(data))
            log(f"PARADA {ep_id}: {int(data.get('stuckMs', 0) or 0) / 1000:.0f}s sem sair do lugar -> punicao (conta como vida perdida no placar)")
            rede_joga = neural_life(data, "parada")
            check_probation()
            if rede_joga:  # pausa curta (~1 s): solta as teclas e zera o rumo para destravar
                return self._send(200, {"ok": True, "id": ep_id, "pause": True, "force": True, "pause_max_s": 3, "neural": NEU.tcfg["fase"]})
            return self._send(200, queue_exam(ep_id, data, "parada"))
        if path == "/api/heartbeat":
            BEATS[w] = {"t": time.time(), "paused": bool(data.get("paused")), "spd": data.get("spd") if isinstance(data.get("spd"), list) else None}
            if w != 0:
                return self._send(200, {"ok": True, "trainer": {**trainer_cfg(), "pauseOnDeath": False}, "professora": prof_ativa()})
            STATE["last_heartbeat"] = now_iso(); STATE["alive_ms"] = data.get("aliveMs", 0); STATE["client_brain"] = data.get("brainVersion"); STATE["client_vision"] = data.get("visionVersion")
            STATE["client_paused"] = bool(data.get("paused"))
            return self._send(200, {"ok": True, "trainer": trainer_cfg(), "professora": prof_ativa()})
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
    threading.Thread(target=chat_worker, daemon=True).start()
    srv = ThreadingHTTPServer(("127.0.0.1", port), H)
    # V8: cada Jogadora num endereco de loopback proprio (127.0.0.2..) = processo proprio no navegador (nao disputam a mesma CPU)
    hosts = []
    from populacao import hosts_padrao
    lista = list(CFG.get("pop_hosts") or [])
    for h in hosts_padrao(10):              # v8.2: abre os 10 enderecos ja (o numero de Jogadoras muda sem reiniciar)
        if h not in lista:
            lista.append(h)
    for h in lista[:10]:
        if h == "127.0.0.1":
            hosts.append(h); continue
        try:
            s2 = ThreadingHTTPServer((h, port), H)
            threading.Thread(target=s2.serve_forever, daemon=True).start()
            hosts.append(h)
        except OSError as e:
            log(f"AVISO: nao consegui abrir {h}:{port} ({e}); essa Jogadora vai usar 127.0.0.1 (fica mais lenta)")
            hosts.append("127.0.0.1")
    while len(hosts) < 10:
        hosts.append("127.0.0.1")
    STATE["hosts"] = hosts
    log(f"Laboratorio v8.4 ativo: http://127.0.0.1:{port}/lab  ({POP.n} Jogadoras: " + ", ".join(f"J{i+1}={h}" for i, h in enumerate(hosts[:POP.n])) + f") | J1: fase {NEU.tcfg['fase']}, pesos v{NEU.st['version']} | rede 326-128-128 (3 quadros + energia, v9.6) | tela da professora: /professora")
    log(f"                   painel http://127.0.0.1:{port}/painel   | cerebro v{BRAIN.current_version()} | visao v{VISION.current_version()} | modelo {CFG['model']} | olheiro {CFG.get('vision_model') or 'desligado'} | selecao a cada {CFG.get('pop_rodada_vidas', 10)} provas da Area 1 (ou {CFG.get('pop_rodada_max_min', 20)} min) | revanches {CFG.get('cur_revanches', 2)}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        log("servidor encerrado")

if __name__ == "__main__":
    main()
