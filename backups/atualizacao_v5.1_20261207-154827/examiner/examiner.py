"""IA EXAMINADORA: analisa cada morte da IA JOGADORA e reescreve player/brain.js.

Fluxo por morte:
  1. diagnostico heuristico da caixa-preta (pixels)
  2. pede ao modelo local (Ollama, qwen2.5-coder:7b) uma correcao no formato SEARCH/REPLACE
  3. aplica num candidato, valida (tokens proibidos, limites, execucao) e testa em replay
     contra a morte atual + mortes antigas + cenarios sinteticos
  4. se melhorar sem regredir: backup da versao atual, grava a nova (versao N+1)
  5. no jogo, a versao nova fica em observacao; se sobreviver menos, rollback automatico

Uso pela linha de comando:
  python examiner/examiner.py historico
  python examiner/examiner.py rollback 7          # volta ao conteudo da versao 7
  python examiner/examiner.py analisar data/deaths/0012.json   # roda uma morte manualmente
  python examiner/examiner.py testar             # replay da versao atual
"""
import json, re, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (BRAIN_PATH, SCEN_DIR, DEATHS_DIR, TOOLS_DIR, TRAINING_LIMITS, load_config,
                    ensure_dirs, log, now_iso, append_jsonl, CHANGELOG)
import versions
from diagnose import diagnose, summarize_frames, HEURISTIC

BLOCK_RE = re.compile(r"<<<<<<<\s*SEARCH\s*\n(.*?)\n=======\s*\n(.*?)\n>>>>>>>\s*REPLACE", re.S)

SYSTEM = """Voce e a IA EXAMINADORA de um bot que joga Evades.io (desviar de bolinhas inimigas e avancar).
Voce recebe o arquivo brain.js (o planejador de movimento da IA JOGADORA), o diagnostico da ultima morte e
os ultimos quadros que a Jogadora VIU (tudo derivado de pixels da tela). Sua tarefa: alterar brain.js para
que ela nao morra de novo nessa situacao, sem piorar as outras.

REGRAS OBRIGATORIAS:
- Responda SOMENTE com: uma linha "MOTIVO: ..." (em portugues, curta) e depois 1 a 3 blocos de edicao:
<<<<<<< SEARCH
(linhas copiadas EXATAMENTE do brain.js atual)
=======
(linhas novas)
>>>>>>> REPLACE
- O trecho SEARCH precisa existir exatamente igual no arquivo e ser unico. Copie linhas inteiras.
- Prefira ajustar numeros em OVERRIDES. Mude a logica do plan() so se numeros nao resolvem a causa.
- Limites dos OVERRIDES (valores fora sao rejeitados): {limits}
- Proibido usar: game, window, document, fetch, eval, Function, localStorage, WebSocket, setTimeout,
  setInterval, import, require, deathCounter, inMenu, constructor, prototype. Nada de ler memoria do jogo.
- Mantenha a ultima linha: return {{ OVERRIDES, plan }};
- Nao explique fora do formato. Sem markdown, sem ```.
"""

def node_tool(cfg, *args, timeout=120):
    r = subprocess.run([cfg.get("node_bin", "node"), str(TOOLS_DIR / "brain_tool.js"), *args],
                       capture_output=True, text=True, timeout=timeout, encoding="utf-8")
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:
        return {"ok": False, "error": (r.stderr or r.stdout or "sem saida do node")[-500:]}

def strip_header(code):
    """Remove o comentario grande do topo para economizar contexto do modelo."""
    return re.sub(r"\A// @brain-version \d+\n/\*.*?\*/\n", "", code, count=1, flags=re.S)

def apply_blocks(code, reply):
    blocks = BLOCK_RE.findall(reply)
    if not blocks:
        raise ValueError("resposta sem blocos SEARCH/REPLACE validos")
    for search, replace in blocks:
        if code.count(search) == 1:
            code = code.replace(search, replace)
            continue
        # tolerancia: compara linhas sem espacos nas pontas
        s_lines = [l.strip() for l in search.strip("\n").split("\n")]
        c_lines = code.split("\n")
        hits = [i for i in range(len(c_lines) - len(s_lines) + 1)
                if [l.strip() for l in c_lines[i:i + len(s_lines)]] == s_lines]
        if len(hits) != 1:
            raise ValueError(f"trecho SEARCH {'nao encontrado' if not hits else 'repetido'}: {search.strip()[:120]!r}")
        i = hits[0]
        indent = re.match(r"\s*", c_lines[i]).group(0)
        rep = [l if l.startswith(indent) or not l.strip() else indent + l.lstrip() for l in replace.split("\n")]
        c_lines[i:i + len(s_lines)] = rep
        code = "\n".join(c_lines)
    return code, len(blocks)

def ask_llm(cfg, messages):
    body = json.dumps({"model": cfg["model"], "messages": messages, "stream": False,
                       "options": {"temperature": cfg.get("temperature", 0.2), "num_ctx": cfg.get("num_ctx", 12288)}}).encode()
    req = urllib.request.Request(cfg["ollama_url"].rstrip("/") + "/api/chat", data=body,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=cfg.get("llm_timeout_s", 900)) as r:
        return json.loads(r.read().decode("utf-8"))["message"]["content"]

def heuristic_patch(code, diag):
    deltas = HEURISTIC.get(diag["causa"])
    if not deltas:
        return None, ""
    changes = []
    for k, d in deltas.items():
        m = re.search(rf"^(\s*{k}:\s*)(-?[\d.]+)(,)", code, re.M)
        if not m:
            continue
        lo, hi = TRAINING_LIMITS[k]
        new = round(min(hi, max(lo, float(m.group(2)) + d)), 3)
        if new != float(m.group(2)):
            code = code[:m.start(2)] + str(new) + code[m.end(2):]
            changes.append(f"{k} {m.group(2)}->{new}")
    return (code, ", ".join(changes)) if changes else (None, "")

def load_scenarios(cfg, exclude_id=None):
    files = sorted(SCEN_DIR.glob("*.json"))[-cfg.get("regression_scenarios", 40):]
    out = []
    for p in files:
        try:
            s = json.loads(p.read_text(encoding="utf-8"))
            if s.get("id") != exclude_id:
                out.append(s)
        except Exception:
            pass
    return out

def replay(cfg, brain_code, scenarios):
    with tempfile.TemporaryDirectory() as td:
        bp, sp = Path(td) / "brain.js", Path(td) / "scn.json"
        bp.write_text(brain_code, encoding="utf-8")
        sp.write_text(json.dumps(scenarios), encoding="utf-8")
        return node_tool(cfg, "replay", str(bp), str(sp), timeout=300)

def judge(cfg, cur, cand, target_id):
    """Aceita se melhora a morte atual e nao cria colisao nova nas outras."""
    if not cand.get("ok"):
        return False, "replay falhou: " + cand.get("error", "?")
    if cand.get("rejected"):
        return False, "OVERRIDES fora dos limites: " + json.dumps(cand["rejected"], ensure_ascii=False)
    if cand["avgMs"] > max(cfg.get("max_plan_ms", 8.0), cur.get("avgMs", 0) * 2.5):
        return False, f"lento demais: {cand['avgMs']} ms por decisao (limite {cfg.get('max_plan_ms', 8.0)})"
    c = {r["id"]: r for r in cur["results"]}
    regress, target_msg, not_reproduced = [], "sem cenario da morte (so regressao)", False
    improved = target_id is None
    for r in cand["results"]:
        o = c.get(r["id"])
        if not o:
            continue
        if r["id"] == target_id:
            if (o["collided"] and not r["collided"]) or (r["minClear"] > o["minClear"] + 0.05 and not r["collided"]):
                improved = True
            elif not o["collided"] and not r["collided"] and r["minClear"] >= o["minClear"] - 0.02:
                # O replay nao reproduziu a morte (visao/reconstrucao aproximada): aceita se nao piorar
                # e deixa a decisao final para a observacao no jogo (rollback automatico se viver menos).
                improved, not_reproduced = True, True
            target_msg = f"morte atual: colidiu {o['collided']}->{r['collided']}, folga {o['minClear']}->{r['minClear']}"
            if not_reproduced:
                target_msg += " (morte nao reproduzida no replay; validacao final no jogo)"
        elif r["collided"] and not o["collided"]:
            regress.append(r["id"])
    if regress:
        return False, f"regrediu em {len(regress)} cenario(s): {', '.join(regress[:4])}"
    if not improved:
        return False, "nao melhorou a situacao da morte (" + target_msg + ")"
    return True, target_msg

class Examiner:
    def __init__(self):
        ensure_dirs()
        self.cfg = load_config()
        self.busy = False
        self.last_result = None

    def save_episode(self, ep):
        n = len(list(DEATHS_DIR.glob("*.json"))) + 1
        ep_id = f"{n:05d}"
        ep["id"] = ep_id
        ep["received_at"] = now_iso()
        (DEATHS_DIR / f"{ep_id}.json").write_text(json.dumps(ep, ensure_ascii=False), encoding="utf-8")
        if len(ep.get("frames", [])) >= 4:
            scn = {"id": ep_id, "frames": ep["frames"], "cfg": ep.get("cfg", {}), "brainVersion": ep.get("brainVersion")}
            (SCEN_DIR / f"{ep_id}.json").write_text(json.dumps(scn), encoding="utf-8")
        return ep_id

    def handle(self, ep):
        self.busy = True
        t0 = time.time()
        try:
            res = self._handle(ep)
        except Exception as e:
            res = {"ok": False, "erro": f"{type(e).__name__}: {e}"}
            log(f"examinadora: erro inesperado: {res['erro']}")
        res["segundos"] = round(time.time() - t0, 1)
        res["morte"] = ep.get("id")
        self.last_result = res
        append_jsonl(CHANGELOG, {"at": now_iso(), "type": "exame", **res})
        self.busy = False
        return res

    def _handle(self, ep):
        cfg = self.cfg
        diag = diagnose(ep)
        log(f"morte {ep.get('id')}: {diag['causa']} - {diag['texto']}")
        current = versions.read_brain()
        target = None if diag["causa"] == "sem_dados" else ep.get("id")
        scns = load_scenarios(cfg)
        cur = replay(cfg, current, scns)
        if not cur.get("ok"):
            return {"ok": False, "erro": "cerebro atual falhou no replay: " + cur.get("error", "?"), "diagnostico": diag}
        recent = [f"v{h.get('to')}: {h.get('motivo', '')}" for h in versions.history(40) if h.get("type") == "promote"][-5:]
        user = (f"DIAGNOSTICO: {diag['causa']} - {diag['texto']}\nSINAIS: {json.dumps(diag['sinais'], ensure_ascii=False)}\n"
                f"Tempo vivo antes da morte: {ep.get('aliveMs', 0) / 1000:.1f}s\n\n"
                f"ULTIMOS QUADROS (posicoes em tiles, jogador em 0,0; +x direita, +y baixo):\n{summarize_frames(ep)}\n\n"
                f"MUDANCAS RECENTES (nao desfaca sem motivo):\n" + ("\n".join(recent) or "(nenhuma)") +
                f"\n\nbrain.js ATUAL:\n{strip_header(current)}")
        messages = [{"role": "system", "content": SYSTEM.format(limits=json.dumps(TRAINING_LIMITS))},
                    {"role": "user", "content": user}]
        tried = []
        for attempt in range(1, cfg.get("max_attempts", 3) + 1):
            try:
                log(f"examinadora: pedindo correcao ao {cfg['model']} (tentativa {attempt})...")
                reply = ask_llm(cfg, messages)
            except Exception as e:
                tried.append(f"ollama indisponivel: {e}")
                log(f"examinadora: Ollama falhou: {e}")
                break
            motivo = (re.search(r"MOTIVO:\s*(.+)", reply) or [None, "sem motivo"])[1].strip()[:240]
            try:
                cand_code, nblocks = apply_blocks(current, reply)
                ok, why = self._validate_and_judge(cand_code, cur, scns, target)
            except Exception as e:
                ok, why = False, str(e)
            if ok:
                v = versions.promote(cand_code, {"source": cfg["model"], "motivo": motivo, "causa": diag["causa"],
                                                 "morte": ep.get("id"), "teste": why, "tentativa": attempt})
                return {"ok": True, "versao": v, "fonte": "modelo", "motivo": motivo, "teste": why, "diagnostico": diag}
            tried.append(f"tentativa {attempt}: {why}")
            log(f"examinadora: rejeitado ({why})")
            messages += [{"role": "assistant", "content": reply},
                         {"role": "user", "content": f"Sua edicao foi REJEITADA: {why}\nCorrija e responda de novo no mesmo formato, com SEARCH copiado exatamente do brain.js."}]
        if cfg.get("heuristic_fallback", True):
            cand_code, desc = heuristic_patch(current, diag)
            if cand_code:
                ok, why = self._validate_and_judge(cand_code, cur, scns, target)
                if ok:
                    v = versions.promote(cand_code, {"source": "heuristica", "motivo": f"{diag['causa']}: {desc}",
                                                     "causa": diag["causa"], "morte": ep.get("id"), "teste": why})
                    return {"ok": True, "versao": v, "fonte": "heuristica", "motivo": desc, "teste": why, "diagnostico": diag, "tentativas": tried}
                tried.append(f"heuristica ({desc}): {why}")
        return {"ok": False, "erro": "nenhuma mudanca passou nos testes", "tentativas": tried, "diagnostico": diag}

    def _validate_and_judge(self, cand_code, cur, scns, target):
        with tempfile.TemporaryDirectory() as td:
            bp = Path(td) / "brain.js"
            bp.write_text(cand_code, encoding="utf-8")
            chk = node_tool(self.cfg, "check", str(bp))
        if not chk.get("ok"):
            return False, chk.get("error", "falha na validacao")
        if chk.get("rejected"):
            return False, "OVERRIDES invalidos: " + json.dumps(chk["rejected"], ensure_ascii=False)
        cand = replay(self.cfg, cand_code, scns)
        return judge(self.cfg, cur, cand, target)


def main(argv):
    ex = Examiner()
    cmd = argv[1] if len(argv) > 1 else "historico"
    if cmd == "historico":
        print(f"versao atual: v{versions.current_version()}")
        for h in versions.history(30):
            if h.get("type") in ("promote", "rollback"):
                print(f"{h['at']}  {h['type']:<8} v{h.get('from')} -> v{h.get('to')}  {h.get('motivo', '')}")
    elif cmd == "rollback":
        v = versions.rollback(int(argv[2]), "rollback manual pela linha de comando")
        print(f"ok: agora em v{v}")
    elif cmd == "analisar":
        ep = json.loads(Path(argv[2]).read_text(encoding="utf-8"))
        print(json.dumps(ex.handle(ep), ensure_ascii=False, indent=2))
    elif cmd == "testar":
        print(json.dumps(replay(ex.cfg, versions.read_brain(), load_scenarios(ex.cfg)), ensure_ascii=False, indent=2))
    else:
        print(__doc__)

if __name__ == "__main__":
    main(sys.argv)
