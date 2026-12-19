"""IA EXAMINADORA: analisa cada morte da IA JOGADORA e reescreve player/brain.js (movimento)
ou player/vision.js (visao por pixels), sempre com backup de cada versao.

Fluxo por morte:
  1. diagnostico heuristico da caixa-preta (pixels)
  1b. OLHEIRO: um modelo de visao do Ollama (qwen2.5vl) assiste os ~4 s antes da morte
      (8 quadros da tela) e conta o que aconteceu
  2. pede ao qwen2.5-coder uma correcao: numeros em JSON (modo padrao) ou SEARCH/REPLACE
  3. aplica num candidato, valida (tokens proibidos, limites, execucao) e testa em replay
     contra a morte atual + mortes antigas + cenarios sinteticos
  4. se melhorar sem regredir: backup da versao atual, grava a nova (versao N+1)
  5. no jogo, a versao nova fica em observacao; se sobreviver menos, rollback automatico

Uso pela linha de comando:
  python examiner/examiner.py historico
  python examiner/examiner.py rollback 7          # volta o cerebro ao conteudo da versao 7
  python examiner/examiner.py rollback visao 3    # volta a visao ao conteudo da versao 3
  python examiner/examiner.py testar-visao        # nota da visao atual nos quadros de teste
  python examiner/examiner.py analisar data/deaths/0012.json   # roda uma morte manualmente
  python examiner/examiner.py testar             # replay da versao atual
  python examiner/examiner.py olhar 03100        # so o olheiro assistindo o video dessa morte
  python examiner/examiner.py auditar            # v5.3: quais mortes salvas sao testes validos
  python examiner/examiner.py auditar mover      # v5.3: tira as mortes impossiveis dos testes

v5.3 (juiz honesto):
  - morte impossivel no replay (Jogadora ja comeca dentro de um inimigo, ou nenhuma direcao escapa)
    -> nao vai pro qwen; sai dos testes (data/scenarios_descartados/) e, se havia um "inimigo gigante"
       que o olheiro nao viu, a visao recebe um ajuste de maxTiles (testado e em observacao).
  - morte nao reproduzida no replay -> nao promove nada; fica so como teste de regressao.
  - so promove quando o cerebro novo SOBREVIVE a uma morte que o atual repete no replay.
"""
import base64, json, os, re, shutil, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (BRAIN_PATH, SCEN_DIR, DATA_DIR, DEATHS_DIR, CLIPS_DIR, TOOLS_DIR, TRAINING_LIMITS, load_config,
                    ensure_dirs, log, now_iso, append_jsonl, read_jsonl, CHANGELOG)
import versions
from versions import BRAIN, VISION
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

SYSTEM_VISION = """Voce e a IA EXAMINADORA de um bot que joga Evades.io. A IA JOGADORA morreu sem ENXERGAR o inimigo
que a matou. Voce recebe o arquivo vision.js (a visao: recebe so os pixels RGBA da tela e devolve os inimigos e as
paredes), as cores que estavam perto da Jogadora quando ela morreu (e quanto de cada cor a visao marcou como inimigo)
e a nota atual da visao nos testes. Sua tarefa: alterar vision.js para enxergar melhor sem criar falsos inimigos.

REGRAS OBRIGATORIAS:
- Responda SOMENTE com: uma linha "MOTIVO: ..." (em portugues, curta) e depois 1 a 3 blocos de edicao:
<<<<<<< SEARCH
(linhas copiadas EXATAMENTE do vision.js atual)
=======
(linhas novas)
>>>>>>> REPLACE
- O trecho SEARCH precisa existir exatamente igual no arquivo e ser unico. Copie linhas inteiras.
- Prefira ajustar numeros em VCFG ou as regras de cor em isEnemyPixel/isOutside.
- Limites de VCFG (valores fora sao rejeitados): {limits}
- Chao branco/cinza claro, grade, zona segura cinza, auras claras e a cor "fora da area" NAO sao inimigos.
- Proibido usar: game, window, document, fetch, eval, Function, localStorage, WebSocket, setTimeout,
  setInterval, import, require, deathCounter, inMenu, constructor, prototype. So pixels.
- Mantenha a ultima linha: return {{ VCFG, detect, wallProbeFactory }};
- Precisa rodar rapido (poucos ms por quadro). Nao explique fora do formato. Sem markdown, sem ```.
"""

VCFG_LIMITS_TEXT = ("floorLuma 120-230, floorChroma 4-60, auraLuma 150-245, auraChroma 20-160, outsideLo 36-90, "
                    "outsideHi 30-120, outsideChroma 2-40, erode 0-2, minTiles 0.08-0.35, maxTiles 2-8, maxFillAspect 1.05-3, "
                    "stripFill 0.6-0.99, rectFill 0.8-0.99, roundMin 0.3-0.9, peakMerge 0.5-1.2, wallMargin 0-0.4")

# ---------------------------------------------------------------------------
#  OLHEIRO: modelo de visao do Ollama que assiste os ~4 s antes da morte
# ---------------------------------------------------------------------------
ACT_TXT = ["parada", "direita", "direita+baixo", "baixo", "esquerda+baixo", "esquerda", "esquerda+cima", "cima", "direita+cima"]

OLHEIRO_SYSTEM = """Voce assiste uma partida de Evades.io. A bolinha VERMELHA no CENTRO da tela, com o nome "Sandbox" em cima,
e a IA JOGADORA. Bolinhas de outras cores (cinza, preta, roxa, laranja, verde, azul...) sao INIMIGOS: encostar em
qualquer um mata. Chao branco com grade = area jogavel. Cinza escuro = parede / fora da area. Faixa cinza clara = zona
segura. Faixa amarela = saida para a proxima area.
Voce recebe quadros em ordem, do mais antigo ao ultimo antes da morte, e a tecla que ela segurava em cada um.
inimigo_gigante_perto = true SO se havia perto dela uma bolinha inimiga ENORME (mais de 4 vezes o tamanho da Jogadora).
Descreva SO o que da para ver nas imagens. Nao invente. Responda em portugues, curto, no JSON pedido."""

OLHEIRO_SCHEMA = {
    "type": "object",
    "properties": {
        "o_que_aconteceu": {"type": "string"},
        "inimigo_que_matou": {"type": "string"},
        "de_onde_veio": {"type": "string", "enum": ["cima", "baixo", "esquerda", "direita", "diagonal", "nao_sei"]},
        "erro_da_jogadora": {"type": "string", "enum": ["nao_viu_o_inimigo", "desviou_tarde", "desviou_para_o_lado_errado",
                                                        "ficou_presa_na_parede", "cercada_sem_saida", "ficou_parada",
                                                        "correu_para_cima_do_inimigo", "nao_sei"]},
        "perto_da_parede": {"type": "boolean"},
        "inimigo_gigante_perto": {"type": "boolean"},
        "o_que_devia_ter_feito": {"type": "string"},
    },
    "required": ["o_que_aconteceu", "inimigo_que_matou", "de_onde_veio", "erro_da_jogadora", "perto_da_parede",
                 "inimigo_gigante_perto", "o_que_devia_ter_feito"],
}

class OllamaHTTPError(RuntimeError):
    """v5.6: erro HTTP do Ollama com o motivo real (antes so aparecia 'HTTP Error 400: Bad Request')."""
    def __init__(self, code, detail):
        super().__init__(f"HTTP {code}: {detail[:300]}")
        self.code = code

def ollama_chat(cfg, model, messages, fmt=None, keep_alive=None, num_ctx=None, timeout=None):
    body = {"model": model, "messages": messages, "stream": False,
            "options": {"temperature": cfg.get("temperature", 0.2), "num_ctx": num_ctx or cfg.get("num_ctx", 12288)}}
    if fmt is not None:
        body["format"] = fmt
    if keep_alive is not None:
        body["keep_alive"] = keep_alive
    req = urllib.request.Request(cfg["ollama_url"].rstrip("/") + "/api/chat", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout or cfg.get("llm_timeout_s", 900)) as r:
            return json.loads(r.read().decode("utf-8"))["message"]["content"]
    except urllib.error.HTTPError as e:
        try:
            detail = e.read().decode("utf-8", "replace")
            detail = str(json.loads(detail).get("error", detail))
        except Exception:
            detail = str(e.reason)
        raise OllamaHTTPError(e.code, detail) from None

def save_clip(ep_id, clip):
    """Grava os quadros do clipe em data/clips/<id>/ (para o painel e para o olheiro)."""
    out = []
    if not clip:
        return out
    d = CLIPS_DIR / ep_id
    d.mkdir(parents=True, exist_ok=True)
    for i, c in enumerate(clip[:8]):
        try:
            raw = base64.b64decode(c["img"], validate=False)
        except Exception:
            continue
        if not raw.startswith(b"\xff\xd8") or len(raw) > 400_000:
            continue
        name = f"{i:02d}.jpg"
        (d / name).write_bytes(raw)
        out.append({"file": name, "antesMs": int(c.get("antesMs", 0) or 0), "act": int(c.get("act", 0) or 0)})
    (d / "clip.json").write_text(json.dumps(out), encoding="utf-8")
    return out

_CLIP_LOCK = threading.Lock()

def prune_clips(keep=300):
    """v8.2: com varias mortes ao mesmo tempo duas limpezas apagavam a mesma pasta (WinError 2)"""
    with _CLIP_LOCK:
        dirs = sorted(p for p in CLIPS_DIR.glob("*") if p.is_dir())
        for p in dirs[:-keep]:
            try:
                for f in p.glob("*"):
                    f.unlink(missing_ok=True)
                p.rmdir()
            except OSError:
                pass

def olheiro(cfg, ep):
    """Pede ao modelo de visao uma descricao dos ~4 s antes da morte. Devolve dict ou None."""
    model = cfg.get("vision_model")
    meta = ep.get("clip_meta") or []
    if not model or len(meta) < 2:
        return None
    d = CLIPS_DIR / ep["id"]
    quadros = []
    for m in meta:
        f = d / m["file"]
        if f.exists():
            quadros.append((base64.b64encode(f.read_bytes()).decode(), m))
    if len(quadros) < 2:
        return None
    # v5.6: se o Ollama recusar (HTTP 400/500), tenta de novo com menos quadros e formato mais simples
    planos = [(quadros, OLHEIRO_SCHEMA), (quadros[-4:], OLHEIRO_SCHEMA), (quadros[-4:], "json"), (quadros[-2:], None)]
    t0, reply, erro = time.time(), None, None
    for k, (qs, fmt) in enumerate(planos):
        linhas = []
        for i, (_, m) in enumerate(qs):
            a = m.get("act", 0)
            linhas.append(f"quadro {i + 1}: {m['antesMs'] / 1000:.1f} s antes da morte, tecla: {ACT_TXT[a] if 0 <= a < 9 else '?'}")
        user = ("Estes sao os ultimos segundos antes da IA JOGADORA (bolinha vermelha no centro) morrer.\n" + "\n".join(linhas) +
                "\nO que aconteceu? Qual inimigo a matou, de onde ele veio, qual foi o erro dela e o que ela devia ter feito?" +
                ("" if fmt == OLHEIRO_SCHEMA else "\nResponda em JSON com as chaves: " + ", ".join(OLHEIRO_SCHEMA["required"])))
        log(f"olheiro: assistindo {len(qs)} quadros com {model}..." + (f" (tentativa {k + 1})" if k else ""))
        try:
            reply = ollama_chat(cfg, model, [{"role": "system", "content": OLHEIRO_SYSTEM},
                                             {"role": "user", "content": user, "images": [q[0] for q in qs]}],
                                fmt=fmt, keep_alive=cfg.get("vision_keep_alive", 0),
                                num_ctx=cfg.get("vision_num_ctx", 8192), timeout=cfg.get("vision_timeout_s", 900))
            break
        except OllamaHTTPError as e:
            erro = e
            log(f"olheiro: o Ollama recusou o pedido ({e})")
            if e.code not in (400, 500):
                raise
    if reply is None:
        raise erro
    try:
        res = json.loads(reply)
    except Exception:
        res = {"o_que_aconteceu": reply.strip()[:400]}
    res["segundos"] = round(time.time() - t0, 1)
    log(f"olheiro ({res['segundos']}s): {str(res.get('o_que_aconteceu', ''))[:160]} | erro: {res.get('erro_da_jogadora', '?')}")
    return res

def olheiro_texto(obs):
    if not obs:
        return "(sem video desta morte)"
    keys = [("o_que_aconteceu", "O que aconteceu"), ("inimigo_que_matou", "Inimigo que matou"), ("de_onde_veio", "Veio de"),
            ("erro_da_jogadora", "Erro da Jogadora"), ("perto_da_parede", "Perto da parede"),
            ("inimigo_gigante_perto", "Inimigo gigante perto"), ("o_que_devia_ter_feito", "O que devia ter feito")]
    return "\n".join(f"- {t}: {obs[k]}" for k, t in keys if k in obs)

# ---------------------------------------------------------------------------
#  Edicao por JSON: o modelo so devolve numeros; o laboratorio escreve o codigo
# ---------------------------------------------------------------------------
VCFG_LIMITS = {
    "floorLuma": (120, 230), "floorChroma": (4, 60), "auraLuma": (150, 245), "auraChroma": (20, 160),
    "outsideLo": (36, 90), "outsideHi": (30, 120), "outsideChroma": (2, 40), "erode": (0, 2),
    "minTiles": (0.08, 0.35), "maxTiles": (2, 8), "maxFillAspect": (1.05, 3), "rectFill": (0.8, 0.99), "stripFill": (0.6, 0.99),
    "peakMerge": (0.5, 1.2), "roundMin": (0.3, 0.9), "wallMargin": (0, 0.4),
}

def read_block_values(code, block):
    m = re.search(rf"const {block} = \{{(.*?)\n\}};", code, re.S)
    if not m:
        return {}
    return {k: float(v) for k, v in re.findall(r"^\s*(\w+):\s*(-?[\d.]+)\s*,", m.group(1), re.M)}

def json_schema_for(limits):
    return {"type": "object",
            "properties": {"motivo": {"type": "string"},
                           "mudancas": {"type": "object",
                                        "properties": {k: {"type": "number", "minimum": lo, "maximum": hi} for k, (lo, hi) in limits.items()},
                                        "additionalProperties": False}},
            "required": ["motivo", "mudancas"]}

def apply_json_changes(code, block, limits, reply):
    """Aplica {"motivo":..., "mudancas": {nome: valor}} nos numeros de OVERRIDES/VCFG. Devolve (codigo, motivo, desc)."""
    try:
        j = json.loads(reply)
    except Exception:
        m = re.search(r"\{.*\}", reply, re.S)
        if not m:
            raise ValueError("resposta nao e JSON")
        j = json.loads(m.group(0))
    changes = j.get("mudancas") or {}
    if not isinstance(changes, dict) or not changes:
        raise ValueError("JSON sem 'mudancas'")
    m = re.search(rf"const {block} = \{{(.*?)\n\}};", code, re.S)
    if not m:
        raise ValueError(f"bloco {block} nao encontrado")
    body, desc = m.group(1), []
    for k, v in list(changes.items())[:5]:
        if k not in limits:
            raise ValueError(f"'{k}' nao pode ser ajustado (permitidos: {', '.join(limits)})")
        try:
            v = float(v)
        except Exception:
            raise ValueError(f"valor de {k} nao e numero: {v!r}")
        lo, hi = limits[k]
        if not (lo <= v <= hi):
            raise ValueError(f"{k}={v} fora do limite [{lo}, {hi}]")
        v = round(v, 3)
        txt = str(int(v)) if v == int(v) else str(v)
        rx = re.compile(rf"^(\s*{k}:\s*)(-?[\d.]+)(\s*,)", re.M)
        mm = rx.search(body)
        if mm:
            if float(mm.group(2)) == v:
                continue
            desc.append(f"{k} {mm.group(2)}->{txt}")
            body = body[:mm.start(2)] + txt + body[mm.end(2):]
        else:
            desc.append(f"{k} (novo) {txt}")
            body = body + f"\n  {k}: {txt},"
    if not desc:
        raise ValueError("nenhum valor mudou (os numeros pedidos ja sao os atuais)")
    code = code[:m.start(1)] + body + code[m.end(1):]
    return code, str(j.get("motivo", "sem motivo"))[:240], ", ".join(desc)

SYSTEM_JSON = """Voce e a IA EXAMINADORA de um bot que joga Evades.io (desviar de bolinhas inimigas e avancar para a direita).
O bot tem um planejador de movimento com numeros ajustaveis. Voce recebe: o que um OLHEIRO viu no video dos
ultimos 4 segundos, o diagnostico da caixa-preta, os valores atuais e o que cada numero faz.
Escolha de 1 a 3 numeros para mudar, para que ela nao morra de novo assim, sem ficar medrosa demais.
Responda SO com JSON: {{"motivo": "frase curta em portugues", "mudancas": {{"nome": valor}}}}
Limites (fora disso e rejeitado): {limits}
O que cada numero faz:
- hardMargin: distancia minima (tiles) que ela aceita de um inimigo. Maior = desvia mais cedo.
- softRange / softWeight: ate onde e com que forca ela foge de inimigos proximos.
- goalWeight: vontade de avancar. Maior = mais corajosa, menor = mais cuidadosa.
- aggression: 0.2 medrosa ... 0.85 ousada.
- t1 / t2: quanto tempo a frente ela preve (s). Maior = enxerga inimigos rapidos mais cedo, mas reage mais devagar.
- fastEnemyPad: margem extra contra inimigos rapidos.
- wallRepelWeight / wallRepelRange: quanto ela evita ficar colada na parede.
- edgeWeight / edgeRange: evitar as bordas da faixa.
- switchPenalty / reversePenalty: custo de trocar / inverter a direcao. Menor = vira mais rapido.
- visionRadiusPadding: folga extra no tamanho visto dos inimigos.
"""

SYSTEM_VISION_JSON = """Voce e a IA EXAMINADORA de um bot de Evades.io. Ele morreu sem ENXERGAR o inimigo que o matou.
A visao separa pixels de inimigo de chao/parede com os numeros de VCFG. Voce recebe o que um OLHEIRO viu no video,
as cores perto da Jogadora na morte (e quanto de cada cor a visao marcou como inimigo) e a nota atual nos testes.
Escolha de 1 a 3 numeros de VCFG para ela passar a ver o inimigo, sem criar inimigos falsos.
Responda SO com JSON: {{"motivo": "frase curta em portugues", "mudancas": {{"nome": valor}}}}
Limites: {limits}
O que cada numero faz:
- floorLuma / floorChroma: pixel mais claro que floorLuma e com cor menor que floorChroma = chao (nao inimigo).
- auraLuma / auraChroma: muito claro e pouco colorido = aura (nao inimigo).
- outsideLo / outsideHi / outsideChroma: faixa de brilho cinza escuro tratada como parede / fora da area.
  Se inimigos pretos ou cinza escuro somem, a faixa da parede pode estar engolindo eles.
- minTiles / maxTiles: tamanho minimo / maximo de inimigo (raio em tiles).
- erode: 0, 1 ou 2. Maior apaga linhas finas, mas pode apagar inimigos pequenos.
- roundMin, stripFill, rectFill, maxFillAspect, peakMerge: filtros de forma (redondo vs faixa/retangulo).
- wallMargin: folga do corpo da Jogadora contra a parede.
"""

def vision_tool(cfg, *args, timeout=120):
    r = subprocess.run([cfg.get("node_bin", "node"), str(TOOLS_DIR / "vision_tool.js"), *args],
                       capture_output=True, text=True, timeout=timeout, encoding="utf-8")
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:
        return {"ok": False, "error": (r.stderr or r.stdout or "sem saida do node")[-500:]}

def vision_bench(cfg, code, colors):
    with tempfile.TemporaryDirectory() as td:
        vp, cp = Path(td) / "vision.js", Path(td) / "cores.json"
        vp.write_text(code, encoding="utf-8")
        cp.write_text(json.dumps(colors), encoding="utf-8")
        return vision_tool(cfg, "bench", str(vp), str(cp), timeout=180)

def death_colors(ep):
    """Cores perto da Jogadora na morte que a visao quase nao marcou como inimigo e nao parecem chao/parede."""
    out = []
    for c in ep.get("colors") or []:
        try:
            r, g, b = c["rgb"]; n = c.get("n", 0); hit = c.get("inimigo", 0)
        except Exception:
            continue
        l = 0.299 * r + 0.587 * g + 0.114 * b; chroma = max(r, g, b) - min(r, g, b)
        if n >= 8 and hit < 0.3 and (l < 165 or chroma >= 40) and not (chroma < 12 and 38 <= l <= 64):
            out.append({"rgb": [r, g, b], "n": n})
    return out[:4]

def judge_vision(cfg, cur, cand):
    if not cand.get("ok"):
        return False, "teste da visao falhou: " + cand.get("error", "?")
    if cand.get("rejected"):
        return False, "VCFG fora dos limites: " + json.dumps(cand["rejected"], ensure_ascii=False)
    if cand["msPorQuadro"] > max(cfg.get("max_vision_ms", 12.0), cur["msPorQuadro"] * 1.8):
        return False, f"lenta demais: {cand['msPorQuadro']} ms por quadro"
    if cand["recall"] < cur["recall"] - 0.01:
        return False, f"passou a perder inimigos: acerto {cur['recall']} -> {cand['recall']}"
    if cand["falsosPositivos"] > cur["falsosPositivos"] + 2:
        return False, f"criou inimigos falsos: {cur['falsosPositivos']} -> {cand['falsosPositivos']}"
    if cand["paredes"] < cur["paredes"] - 0.01:
        return False, f"piorou as paredes: {cur['paredes']} -> {cand['paredes']}"
    better = (cand["recall"] >= cur["recall"] + 0.005 or cand["falsosPositivos"] < cur["falsosPositivos"]
              or cand["paredes"] >= cur["paredes"] + 0.005
              or (cur.get("coresDaMorte") is not None and (cand.get("coresDaMorte") or 0) >= cur["coresDaMorte"] + 0.05))
    msg = (f"acerto {cur['recall']}->{cand['recall']}, falsos {cur['falsosPositivos']}->{cand['falsosPositivos']}, "
           f"paredes {cur['paredes']}->{cand['paredes']}, cores da morte {cur.get('coresDaMorte')}->{cand.get('coresDaMorte')}")
    if not better:
        return False, "nao melhorou nenhum teste (" + msg + ")"
    return True, msg

def audit_opts(cfg):
    return {"tol": cfg.get("repro_tol", 0.1), "earlyMs": cfg.get("impossible_early_ms", 300),
            "delayMs": cfg.get("replay_delay_ms", 72)}

def node_tool(cfg, *args, timeout=120):
    env = {**os.environ, "EVADES_AUDIT": json.dumps(audit_opts(cfg))}
    r = subprocess.run([cfg.get("node_bin", "node"), str(TOOLS_DIR / "brain_tool.js"), *args],
                       capture_output=True, text=True, timeout=timeout, encoding="utf-8", env=env)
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

DISCARD_DIR = DATA_DIR / "scenarios_descartados"

def is_self_blob(e):
    """v5.4: bolha centrada na propria Jogadora (corpo+aura+nome) nao e inimigo."""
    d = (float(e.get('x') or 0) ** 2 + float(e.get('y') or 0) ** 2) ** 0.5
    return d < 0.6 or d < 0.3 * float(e.get('r') or 0)

def strip_self_blobs(ep):
    n = 0
    for f in ep.get('frames') or []:
        near = f.get('near')
        if isinstance(near, list):
            keep = [e for e in near if not is_self_blob(e)]
            n += len(near) - len(keep)
            f['near'] = keep
    if n:
        ep['self_blobs_removidos'] = ep.get('self_blobs_removidos', 0) + n
    return n

def is_impossible(res):
    a = (res or {}).get("audit") or {}
    return bool(a.get("impossible"))

def judge(cfg, cur, cand, target_id):
    """v5.3 - juiz honesto. Aceita SO se:
      - existe a morte atual no replay, o cerebro ATUAL repete a morte (colide) e o NOVO sobrevive;
      - nenhuma morte antiga valida (ou cenario sintetico) passa a colidir;
      - nao fica lento.
    Mortes impossiveis (auditoria) nao contam como regressao, e morte nao reproduzida nunca aprova nada."""
    if target_id is None:
        return False, "sem cenario da morte: nada para provar (mudanca nao aceita)"
    if not cand.get("ok"):
        return False, "replay falhou: " + cand.get("error", "?")
    if cand.get("rejected"):
        return False, "OVERRIDES fora dos limites: " + json.dumps(cand["rejected"], ensure_ascii=False)
    if cand["avgMs"] > max(cfg.get("max_plan_ms", 8.0), cur.get("avgMs", 0) * 2.5):
        return False, f"lento demais: {cand['avgMs']} ms por decisao (limite {cfg.get('max_plan_ms', 8.0)})"
    c = {r["id"]: r for r in cur["results"]}
    regress, improved, target_msg = [], False, "morte atual nao esta no replay"
    for r in cand["results"]:
        o = c.get(r["id"])
        if not o:
            continue
        if r["id"] == target_id:
            target_msg = f"morte atual: colidiu {o['collided']}->{r['collided']}, folga {o['minClear']}->{r['minClear']}"
            if is_impossible(o):
                return False, "morte impossivel no replay (" + ", ".join(o["audit"]["reasons"]) + ")"
            if not o["collided"]:
                return False, "morte nao reproduzida no replay: nao da para provar que a mudanca ajuda (" + target_msg + ")"
            improved = not r["collided"]
        elif r["collided"] and not o["collided"] and not is_impossible(o):
            regress.append(r["id"])
    if regress:
        return False, f"regrediu em {len(regress)} cenario(s): {', '.join(regress[:4])}"
    if not improved:
        return False, "nao melhorou a situacao da morte (" + target_msg + ")"
    return True, target_msg + " (sobreviveu no replay)"

def judge_no_regress(cfg, cur, cand):
    """v5.6: para mudancas sem morte-alvo (punicao por parada): aceita se nada que hoje desvia passa a bater."""
    if not cand.get("ok"):
        return False, "replay falhou: " + cand.get("error", "?")
    if cand.get("rejected"):
        return False, "OVERRIDES fora dos limites: " + json.dumps(cand["rejected"], ensure_ascii=False)
    if cand["avgMs"] > max(cfg.get("max_plan_ms", 8.0), cur.get("avgMs", 0) * 2.5):
        return False, f"lento demais: {cand['avgMs']} ms por decisao"
    c = {r["id"]: r for r in cur["results"]}
    regress, fixed = [], 0
    for r in cand["results"]:
        o = c.get(r["id"])
        if not o or is_impossible(o):
            continue
        if r["collided"] and not o["collided"]:
            regress.append(r["id"])
        elif o["collided"] and not r["collided"]:
            fixed += 1
    if regress:
        return False, f"regrediu em {len(regress)} cenario(s): {', '.join(regress[:4])}"
    return True, f"sem regressao em {len(cand['results'])} cenarios" + (f", e passou a desviar de {fixed}" if fixed else "")

def judge_vision_no_regress(cfg, cur, cand):
    """v5.7: pedido do chat na visao: aceita se nao piorar nenhum teste (nao precisa melhorar)."""
    if not cand.get("ok"):
        return False, "teste da visao falhou: " + cand.get("error", "?")
    if cand.get("rejected"):
        return False, "VCFG fora dos limites: " + json.dumps(cand["rejected"], ensure_ascii=False)
    if cand["msPorQuadro"] > max(cfg.get("max_vision_ms", 12.0), cur["msPorQuadro"] * 1.8):
        return False, f"lenta demais: {cand['msPorQuadro']} ms por quadro"
    if cand["recall"] < cur["recall"] - 0.01:
        return False, f"passou a perder inimigos: acerto {cur['recall']} -> {cand['recall']}"
    if cand["falsosPositivos"] > cur["falsosPositivos"]:
        return False, f"criou inimigos falsos: {cur['falsosPositivos']} -> {cand['falsosPositivos']}"
    if cand["paredes"] < cur["paredes"] - 0.01:
        return False, f"piorou as paredes: {cur['paredes']} -> {cand['paredes']}"
    return True, (f"acerto {cur['recall']}->{cand['recall']}, falsos {cur['falsosPositivos']}->{cand['falsosPositivos']}, "
                  f"paredes {cur['paredes']}->{cand['paredes']}")

CHAT_FILE = DATA_DIR / "chat.jsonl"

SYSTEM_CHAT = """Voce e a IA EXAMINADORA do Laboratorio Evades IA. Voce conversa em portugues com o DONO do laboratorio.
A IA JOGADORA joga Evades.io so por pixels: a VISAO acha inimigos e paredes na tela (numeros VCFG) e o CEREBRO
planeja o movimento (numeros OVERRIDES). Voce so consegue mudar esses numeros, dentro dos limites.
Toda mudanca que voce propor e TESTADA automaticamente: o cerebro no replay de todas as mortes guardadas (nao pode
passar a bater em nenhuma que hoje desvia) e a visao no teste de imagens (nao pode perder inimigos nem criar falsos).
Se passar, entra no jogo em observacao; se ela viver menos, volta sozinha.

Responda SO com JSON:
{{"resposta": "o que voce entendeu e vai fazer (ou a resposta da pergunta), curto e claro",
  "modulo": "nenhum" | "cerebro" | "visao",
  "motivo": "frase curta para o historico",
  "mudancas": {{"nome": valor}} }}
Use "nenhum" (e mudancas vazio) para perguntas, conversa, ou pedidos que nao da para fazer com esses numeros
(explique o motivo na resposta). Mude no maximo 3 numeros por vez.

CEREBRO (OVERRIDES) - limites: {limits}
- hardMargin: distancia minima (tiles) aceita de um inimigo. Maior = desvia mais cedo.
- softRange / softWeight: ate onde e com que forca foge de inimigos proximos.
- goalWeight: vontade de avancar. Maior = mais corajosa, menor = mais cuidadosa.
- aggression: 0.2 medrosa ... 0.85 ousada.
- t1 / t2: quanto tempo a frente preve (s). Maior = ve inimigos rapidos mais cedo, mas reage mais devagar.
- fastEnemyPad: margem extra contra inimigos rapidos.
- wallRepelWeight / wallRepelRange: quanto evita ficar colada na parede perto de inimigos.
- edgeWeight / edgeRange: evitar as bordas da faixa.
- switchPenalty / reversePenalty: custo de trocar / inverter a direcao. Menor = vira mais rapido.
- visionRadiusPadding: folga extra no tamanho visto dos inimigos.

VISAO (VCFG) - limites: {vlimits}
- floorLuma / floorChroma: mais claro que floorLuma e com pouca cor = chao.
- auraLuma / auraChroma: muito claro e pouco colorido = aura (nao inimigo).
- outsideLo / outsideHi / outsideChroma: cinza escuro tratado como parede (pode engolir inimigos pretos/cinza).
- minTiles / maxTiles: raio minimo / maximo de inimigo (tiles).
- erode, roundMin, stripFill, rectFill, maxFillAspect, peakMerge: filtros de forma.
- wallMargin: folga do corpo contra a parede.
"""

def chat_schema():
    return {"type": "object",
            "properties": {"resposta": {"type": "string"}, "modulo": {"type": "string", "enum": ["nenhum", "cerebro", "visao"]},
                           "motivo": {"type": "string"}, "mudancas": {"type": "object"}},
            "required": ["resposta", "modulo"]}

def chat_history(n=60):
    return read_jsonl(CHAT_FILE)[-n:] if CHAT_FILE.exists() else []

def chat_add(de, texto, **extra):
    item = {"at": now_iso(), "de": de, "texto": texto, **extra}
    append_jsonl(CHAT_FILE, item)
    return item

def discard_scenario(ep_id, motivo):
    """Tira a morte dos testes de regressao (nao apaga: move para data/scenarios_descartados/)."""
    src = SCEN_DIR / f"{ep_id}.json"
    if src.exists():
        DISCARD_DIR.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(DISCARD_DIR / src.name))
        (DISCARD_DIR / f"{ep_id}.motivo.txt").write_text(motivo, encoding="utf-8")

def audit_all(cfg):
    files = sorted(SCEN_DIR.glob("*.json"))
    scns = []
    for p in files:
        try:
            scns.append(json.loads(p.read_text(encoding="utf-8")))
        except Exception:
            pass
    with tempfile.TemporaryDirectory() as td:
        sp = Path(td) / "scn.json"
        sp.write_text(json.dumps(scns), encoding="utf-8")
        return node_tool(cfg, "audit", "-", str(sp), timeout=600)

class Examiner:
    def __init__(self):
        ensure_dirs()
        self.cfg = load_config()
        self.busy = False
        self.last_result = None

    def save_episode(self, ep):
        """v5.6: 'parada' (punicao por ficar sem sair do lugar) e salva, mas nao vira teste de replay (nao houve colisao)."""
        strip_self_blobs(ep)
        with _CLIP_LOCK:   # v8.2: duas mortes juntas nao pegam o mesmo numero
            n = len(list(DEATHS_DIR.glob("*.json"))) + 1
            while (DEATHS_DIR / f"{n:05d}.json").exists():
                n += 1
            ep_id = f"{n:05d}"
            (DEATHS_DIR / f"{ep_id}.json").write_text("{}", encoding="utf-8")
        ep["id"] = ep_id
        ep["received_at"] = now_iso()
        clip = ep.pop("clip", None)
        try:
            ep["clip_meta"] = save_clip(ep_id, clip)
            prune_clips(self.cfg.get("clips_keep", 300))
        except Exception as e:
            ep["clip_meta"] = []
            log(f"clipe da morte {ep_id} nao salvo: {e}")
        (DEATHS_DIR / f"{ep_id}.json").write_text(json.dumps(ep, ensure_ascii=False), encoding="utf-8")
        if len(ep.get("frames", [])) >= 4 and ep.get("kind") != "parada":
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
        if ep.get("kind") == "parada":
            return self._handle_stall(ep)
        strip_self_blobs(ep)
        diag = diagnose(ep)
        log(f"morte {ep.get('id')}: {diag['causa']} - {diag['texto']}")
        # v5.6: o olheiro (lento na CPU) so assiste quando a resposta dele vai ser usada:
        # morte sem inimigo visto, morte valida no replay, ou suspeita de inimigo gigante falso.
        cache = {}
        def get_obs():
            if "obs" not in cache:
                cache["obs"] = None
                try:
                    cache["obs"] = olheiro(cfg, ep)
                except Exception as e:
                    dica = f" Rode 'ollama pull {cfg.get('vision_model')}'." if "not found" in str(e).lower() else ""
                    log(f"olheiro: falhou ({type(e).__name__}: {e}).{dica}")
            return cache["obs"]
        if diag["causa"] == "nao_visto" and cfg.get("vision_edit", True):
            obs = get_obs()
            res = self._handle_vision(ep, diag, obs)
            if res.get("ok") or not cfg.get("brain_after_vision_fail", False):
                return {**res, "olheiro": obs, "clip": ep.get("clip_meta") or []}
        res = self._handle_brain(ep, diag, get_obs)
        return {**res, "olheiro": cache.get("obs"), "clip": ep.get("clip_meta") or []}

    def _handle_stall(self, ep):
        """v5.6: PUNICAO por ficar parada. Deixa a Jogadora mais corajosa (goalWeight/aggression), mas so se
        isso nao fizer ela bater em nenhum teste de replay que hoje ela desvia. Depois entra em observacao no jogo."""
        cfg = self.cfg
        secs = round((ep.get("stuckMs") or 0) / 1000)
        diag = {"causa": "parada_longa",
                "texto": f"Ficou {secs}s sem sair do lugar (presa na parede, escondida na zona segura ou indo e voltando).",
                "sinais": {"parada_s": secs, "parada_na_vida_s": round((ep.get("stillMs") or 0) / 1000),
                           "vivo_s": round((ep.get("aliveMs") or 0) / 1000)}}
        log(f"examinadora: parada {ep.get('id')}: {diag['texto']}")
        clip = ep.get("clip_meta") or []
        current = versions.read_brain()
        cand_code, desc = heuristic_patch(current, diag)
        if not cand_code:
            return {"ok": False, "erro": "a coragem ja esta no maximo permitido; a punicao fica so no placar", "diagnostico": diag, "clip": clip}
        scns = load_scenarios(cfg)
        cur = replay(cfg, current, scns)
        if not cur.get("ok"):
            return {"ok": False, "erro": "cerebro atual falhou no replay: " + cur.get("error", "?"), "diagnostico": diag, "clip": clip}
        with tempfile.TemporaryDirectory() as td:
            bp = Path(td) / "brain.js"
            bp.write_text(cand_code, encoding="utf-8")
            chk = node_tool(cfg, "check", str(bp))
        if not chk.get("ok") or chk.get("rejected"):
            return {"ok": False, "erro": "punicao invalida: " + str(chk.get("error") or chk.get("rejected")), "diagnostico": diag, "clip": clip}
        ok, why = judge_no_regress(cfg, cur, replay(cfg, cand_code, scns))
        if not ok:
            log(f"examinadora: punicao ({desc}) rejeitada: {why}")
            return {"ok": False, "erro": f"punicao ({desc}) rejeitada: {why}", "diagnostico": diag, "clip": clip}
        v = versions.promote(cand_code, {"source": "punicao_parada", "motivo": f"parada_longa ({secs}s): {desc}",
                                         "causa": "parada_longa", "morte": ep.get("id"), "teste": why})
        return {"ok": True, "modulo": "brain", "versao": v, "fonte": "punicao", "motivo": f"parada de {secs}s: {desc}",
                "teste": why, "diagnostico": diag, "clip": clip}

    def _handle_brain(self, ep, diag, obs):
        cfg = self.cfg
        current = versions.read_brain()
        target = None if diag["causa"] == "sem_dados" else ep.get("id")
        scns = load_scenarios(cfg)
        cur = replay(cfg, current, scns)
        if not cur.get("ok"):
            return {"ok": False, "erro": "cerebro atual falhou no replay: " + cur.get("error", "?"), "diagnostico": diag}
        gate = self._gate(ep, diag, obs, cur, target)
        if gate is not None:
            return gate
        if callable(obs):  # v5.6: a morte e um teste valido; agora vale a pena o olheiro assistir
            obs = obs()
        recent = [f"v{h.get('to')}: {h.get('motivo', '')}" for h in versions.history(40)
                  if h.get("type") == "promote" and h.get("module", "brain") == "brain"][-5:]
        vals = read_block_values(current, "OVERRIDES")
        base = (f"O QUE O OLHEIRO VIU NO VIDEO DOS ULTIMOS 4 s:\n{olheiro_texto(obs)}\n\n"
                f"DIAGNOSTICO DA CAIXA-PRETA: {diag['causa']} - {diag['texto']}\nSINAIS: {json.dumps(diag['sinais'], ensure_ascii=False)}\n"
                f"Tempo vivo antes da morte: {ep.get('aliveMs', 0) / 1000:.1f}s\n\n"
                f"ULTIMOS QUADROS (posicoes em tiles, jogador em 0,0; +x direita, +y baixo):\n{summarize_frames(ep)}\n\n"
                f"MUDANCAS RECENTES (nao desfaca sem motivo):\n" + ("\n".join(recent) or "(nenhuma)"))
        mode = cfg.get("edit_mode", "json")
        tried = []
        msgs_json = [{"role": "system", "content": SYSTEM_JSON.format(limits=json.dumps(TRAINING_LIMITS))},
                     {"role": "user", "content": base + f"\n\nVALORES ATUAIS: {json.dumps(vals)}"}]
        msgs_free = [{"role": "system", "content": SYSTEM.format(limits=json.dumps(TRAINING_LIMITS))},
                     {"role": "user", "content": base + f"\n\nbrain.js ATUAL:\n{strip_header(current)}"}]
        for attempt in range(1, cfg.get("max_attempts", 3) + 1):
            free = mode == "livre" or (mode == "misto" and attempt == cfg.get("max_attempts", 3))
            messages = msgs_free if free else msgs_json
            try:
                log(f"examinadora: pedindo correcao ao {cfg['model']} (tentativa {attempt}, {'codigo livre' if free else 'numeros JSON'})...")
                reply = ollama_chat(cfg, cfg["model"], messages, fmt=None if free else json_schema_for(TRAINING_LIMITS))
            except Exception as e:
                tried.append(f"ollama indisponivel: {e}")
                log(f"examinadora: Ollama falhou: {e}")
                break
            try:
                if free:
                    motivo = (re.search(r"MOTIVO:\s*(.+)", reply) or [None, "sem motivo"])[1].strip()[:240]
                    cand_code, _ = apply_blocks(current, reply)
                    desc = "codigo livre"
                else:
                    cand_code, motivo, desc = apply_json_changes(current, "OVERRIDES", TRAINING_LIMITS, reply)
                ok, why = self._validate_and_judge(cand_code, cur, scns, target)
            except Exception as e:
                ok, why, motivo, desc = False, str(e), "", ""
            if ok:
                v = versions.promote(cand_code, {"source": cfg["model"], "motivo": f"{motivo} [{desc}]", "causa": diag["causa"],
                                                 "morte": ep.get("id"), "teste": why, "tentativa": attempt,
                                                 "olheiro": (obs or {}).get("o_que_aconteceu")})
                return {"ok": True, "modulo": "brain", "versao": v, "fonte": "modelo", "motivo": f"{motivo} [{desc}]",
                        "teste": why, "diagnostico": diag, "tentativas": tried}
            tried.append(f"tentativa {attempt}: {desc + ' -> ' if desc else ''}{why}")
            log(f"examinadora: rejeitado ({desc + ': ' if desc else ''}{why})")
            fb = (f"Sua mudanca foi REJEITADA: {why}\n" +
                  ("Corrija e responda de novo no mesmo formato, com SEARCH copiado exatamente do brain.js." if free
                   else "Escolha OUTROS numeros ou outra direcao (ex.: se aumentar nao ajudou, tente outro parametro). Responda so o JSON."))
            messages += [{"role": "assistant", "content": reply}, {"role": "user", "content": fb}]
        if cfg.get("heuristic_fallback", True):
            cand_code, desc = heuristic_patch(current, diag)
            if cand_code:
                ok, why = self._validate_and_judge(cand_code, cur, scns, target)
                if ok:
                    v = versions.promote(cand_code, {"source": "heuristica", "motivo": f"{diag['causa']}: {desc}",
                                                     "causa": diag["causa"], "morte": ep.get("id"), "teste": why})
                    return {"ok": True, "modulo": "brain", "versao": v, "fonte": "heuristica", "motivo": desc, "teste": why, "diagnostico": diag, "tentativas": tried}
                tried.append(f"heuristica ({desc}): {why}")
        return {"ok": False, "erro": "nenhuma mudanca passou nos testes", "tentativas": tried, "diagnostico": diag}

    def _gate(self, ep, diag, obs, cur, target):
        """v5.3: so chama o qwen quando a morte e um teste valido. Devolve um resultado para parar, ou None para seguir."""
        if target is None:
            return {"ok": False, "descartada": "sem_dados", "erro": "caixa-preta curta: nada para testar", "diagnostico": diag}
        tgt = next((r for r in cur["results"] if r["id"] == target), None)
        if tgt is None:
            return {"ok": False, "descartada": "sem_cenario", "erro": "morte sem cenario de replay (poucos quadros)", "diagnostico": diag}
        a = tgt.get("audit") or {}
        if a.get("impossible"):
            motivo = (f"impossivel no replay: {', '.join(a.get('reasons', []))} (folga inicial {a.get('startClear')}, "
                      f"maior inimigo perto r={a.get('giantR')}, direcoes que escapam {a.get('escapes')}/9)")
            discard_scenario(target, motivo)
            log(f"examinadora: morte {target} descartada - {motivo}")
            res = {"ok": False, "descartada": "impossivel", "erro": motivo, "auditoria": a, "diagnostico": diag}
            if callable(obs):  # v5.6: so chama o olheiro se ha um inimigo gigante suspeito
                big = float(a.get("giantR") or 0) >= self.cfg.get("max_enemy_r", 2.5) and self.cfg.get("vision_edit", True)
                obs = obs() if big else None
            fix = self._fix_giant(ep, a, obs, diag)
            if fix is not None:
                res["visao"] = fix
                if fix.get("ok"):
                    return {**fix, "auditoria": a, "diagnostico": diag}
            return res
        if not tgt["collided"]:
            if a.get("reproduced"):
                motivo = (f"no replay o cerebro atual DESVIA (folga {tgt['minClear']}), mas o caminho real bateu "
                          f"(folga {a.get('recMin')}): a causa provavel e atraso/velocidade da visao, nao o cerebro. "
                          f"Se isso for frequente, aumente replay_delay_ms no config.json. Guardada so como teste de regressao")
            else:
                motivo = (f"nao reproduzida no replay (folga minima do caminho real {a.get('recMin')}, "
                          f"cerebro atual {tgt['minClear']}): guardada so como teste de regressao")
            log(f"examinadora: morte {target} {motivo}")
            return {"ok": False, "descartada": "nao_reproduzida", "erro": motivo, "auditoria": a, "diagnostico": diag}
        return None

    def _fix_giant(self, ep, a, obs, diag):
        """Inimigo enorme colado na Jogadora desde o inicio = provavel falso inimigo da visao (faixa, area, parede).
        Se o olheiro NAO confirma um inimigo gigante, testa baixar VCFG.maxTiles para abaixo desse tamanho."""
        cfg = self.cfg
        big = float(a.get("giantR") or 0)
        if big < cfg.get("max_enemy_r", 2.5) or not cfg.get("vision_edit", True):
            return None
        if obs and obs.get("inimigo_gigante_perto") is True:
            log(f"examinadora: olheiro confirma inimigo gigante de verdade (r~{big}); visao nao sera mudada")
            return {"ok": False, "erro": "olheiro confirmou inimigo gigante real"}
        # v5.5: a visao v2 enxerga gigantes de verdade; so corta maxTiles se o olheiro VIU que nao tinha gigante
        if not obs or obs.get("inimigo_gigante_perto") is not False:
            log(f"examinadora: inimigo grande (r~{big}) sem o olheiro negar; visao nao sera mudada")
            return None
        current = VISION.read()
        vals = read_block_values(current, "VCFG") or {}
        cur_max = float(vals.get("maxTiles", 4.5))
        pad = float((ep.get("cfg") or {}).get("visionRadiusPadding", 0.15))
        new_max = round(max(VCFG_LIMITS["maxTiles"][0], big + pad - 0.3), 2)
        if new_max >= cur_max - 0.05:
            return {"ok": False, "erro": f"maxTiles ja esta em {cur_max}; nao da para cortar um blob de r={big} sem sair do limite"}
        motivo = f"falso inimigo gigante (r={big}) colado na Jogadora; olheiro {'nao viu gigante' if obs else 'indisponivel'}"
        try:
            cand_code, _, desc = apply_json_changes(current, "VCFG", VCFG_LIMITS,
                                                    json.dumps({"motivo": motivo, "mudancas": {"maxTiles": new_max}}))
            cur_b = vision_bench(cfg, current, [])
            cand_b = vision_bench(cfg, cand_code, [])
            if not (cur_b.get("ok") and cand_b.get("ok")):
                return {"ok": False, "erro": "teste da visao falhou"}
            if cand_b["recall"] < cur_b["recall"] - 0.005 or cand_b["falsosPositivos"] > cur_b["falsosPositivos"] or cand_b["paredes"] < cur_b["paredes"] - 0.005:
                return {"ok": False, "erro": f"maxTiles {cur_max}->{new_max} piorou os testes da visao"}
        except Exception as e:
            return {"ok": False, "erro": f"ajuste de maxTiles falhou: {e}"}
        why = f"acerto {cur_b['recall']}->{cand_b['recall']}, falsos {cur_b['falsosPositivos']}->{cand_b['falsosPositivos']}"
        v = VISION.promote(cand_code, {"source": "auditoria", "motivo": f"{motivo} [{desc}]", "causa": "falso_inimigo_gigante",
                                       "morte": ep.get("id"), "teste": why, "olheiro": (obs or {}).get("o_que_aconteceu")})
        log(f"examinadora: visao v{v} ({desc}) - {why}")
        return {"ok": True, "modulo": "vision", "versao": v, "fonte": "auditoria", "motivo": f"[visao] {motivo} [{desc}]", "teste": why}

    def _handle_vision(self, ep, diag, obs=None):
        cfg = self.cfg
        current = VISION.read()
        colors = death_colors(ep)
        cur = vision_bench(cfg, current, colors)
        if not cur.get("ok"):
            return {"ok": False, "modulo": "vision", "erro": "visao atual falhou no teste: " + cur.get("error", "?"), "diagnostico": diag}
        recent = [f"v{h.get('to')}: {h.get('motivo', '')}" for h in versions.history(60)
                  if h.get("type") == "promote" and h.get("module") == "vision"][-5:]
        cores_txt = "\n".join(f"rgb{tuple(c['rgb'])} amostras={c.get('n')} marcado_como_inimigo={c.get('inimigo')}"
                               for c in (ep.get("colors") or [])[:14]) or "(sem amostra de cores)"
        base = (f"O QUE O OLHEIRO VIU NO VIDEO DOS ULTIMOS 4 s:\n{olheiro_texto(obs)}\n\n"
                f"DIAGNOSTICO: {diag['causa']} - {diag['texto']}\nSINAIS: {json.dumps(diag['sinais'], ensure_ascii=False)}\n\n"
                f"CORES PERTO DA JOGADORA ~0.1 s ANTES DA MORTE (raio 5 tiles; marcado_como_inimigo 0..1):\n{cores_txt}\n\n"
                f"CORES SUSPEITAS (nao marcadas e nao parecem chao/parede): {json.dumps(colors)}\n\n"
                f"NOTA ATUAL NOS TESTES: {json.dumps({k: cur[k] for k in ('recall', 'falsosPositivos', 'paredes', 'coresDaMorte', 'perdidos', 'msPorQuadro')}, ensure_ascii=False)}\n"
                f"(recall = fracao de inimigos achados; perdidos = onde estavam os que ela nao viu)\n\n"
                f"MUDANCAS RECENTES NA VISAO:\n" + ("\n".join(recent) or "(nenhuma)"))
        mode = cfg.get("edit_mode", "json")
        limits_txt = json.dumps({k: list(v) for k, v in VCFG_LIMITS.items()})
        msgs_json = [{"role": "system", "content": SYSTEM_VISION_JSON.format(limits=limits_txt)},
                     {"role": "user", "content": base + f"\n\nVCFG ATUAL: {json.dumps(read_block_values(current, 'VCFG'))}"}]
        msgs_free = [{"role": "system", "content": SYSTEM_VISION.format(limits=VCFG_LIMITS_TEXT)},
                     {"role": "user", "content": base + f"\n\nvision.js ATUAL:\n{current}"}]
        tried = []
        for attempt in range(1, cfg.get("max_attempts", 3) + 1):
            free = mode == "livre" or (mode == "misto" and attempt == cfg.get("max_attempts", 3))
            messages = msgs_free if free else msgs_json
            try:
                log(f"examinadora: pedindo correcao da VISAO ao {cfg['model']} (tentativa {attempt}, {'codigo livre' if free else 'numeros JSON'})...")
                reply = ollama_chat(cfg, cfg["model"], messages, fmt=None if free else json_schema_for(VCFG_LIMITS))
            except Exception as e:
                tried.append(f"ollama indisponivel: {e}")
                log(f"examinadora: Ollama falhou: {e}")
                break
            desc, motivo = "", ""
            try:
                if free:
                    motivo = (re.search(r"MOTIVO:\s*(.+)", reply) or [None, "sem motivo"])[1].strip()[:240]
                    cand_code, _ = apply_blocks(current, reply)
                    desc = "codigo livre"
                else:
                    cand_code, motivo, desc = apply_json_changes(current, "VCFG", VCFG_LIMITS, reply)
                with tempfile.TemporaryDirectory() as td:
                    vp = Path(td) / "vision.js"; vp.write_text(cand_code, encoding="utf-8")
                    chk = vision_tool(cfg, "check", str(vp))
                if not chk.get("ok"):
                    ok, why = False, chk.get("error", "falha na validacao")
                elif chk.get("rejected"):
                    ok, why = False, "VCFG fora dos limites: " + json.dumps(chk["rejected"], ensure_ascii=False)
                else:
                    ok, why = judge_vision(cfg, cur, vision_bench(cfg, cand_code, colors))
            except Exception as e:
                ok, why = False, str(e)
            if ok:
                v = VISION.promote(cand_code, {"source": cfg["model"], "motivo": f"{motivo} [{desc}]", "causa": diag["causa"],
                                               "morte": ep.get("id"), "teste": why, "tentativa": attempt,
                                               "olheiro": (obs or {}).get("o_que_aconteceu")})
                return {"ok": True, "modulo": "vision", "versao": v, "fonte": "modelo", "motivo": f"[visao] {motivo} [{desc}]",
                        "teste": why, "diagnostico": diag, "tentativas": tried}
            tried.append(f"visao tentativa {attempt}: {desc + ' -> ' if desc else ''}{why}")
            log(f"examinadora: visao rejeitada ({desc + ': ' if desc else ''}{why})")
            fb = (f"Sua mudanca foi REJEITADA: {why}\n" +
                  ("Corrija e responda de novo no mesmo formato, com SEARCH copiado exatamente do vision.js." if free
                   else "Escolha OUTROS numeros de VCFG. Responda so o JSON."))
            messages += [{"role": "assistant", "content": reply}, {"role": "user", "content": fb}]
        return {"ok": False, "modulo": "vision", "erro": "nenhuma mudanca na visao passou nos testes", "tentativas": tried, "diagnostico": diag}

    def chat(self, msg, contexto=None):
        """v5.7: conversa com o dono. Pedido de mudanca -> o qwen propoe numeros -> testa no juiz -> promove se passar."""
        self.busy = True
        try:
            return self._chat(msg, contexto or {})
        except Exception as e:
            log(f"chat: erro inesperado: {type(e).__name__}: {e}")
            chat_add("examinadora", f"Deu um erro aqui: {type(e).__name__}: {e}", ok=False)
            return {"ok": False, "erro": str(e)}
        finally:
            self.busy = False

    def _chat(self, msg, contexto):
        cfg = self.cfg
        brain_code, vis_code = versions.read_brain(), VISION.read()
        exames = [h for h in read_jsonl(CHANGELOG)[-200:] if h.get("type") == "exame"][-30:]
        causas = {}
        for h in exames:
            c = (h.get("diagnostico") or {}).get("causa") or ("ok" if h.get("ok") else "?")
            causas[c] = causas.get(c, 0) + 1
        recent = [f"{h.get('module', 'brain')} v{h.get('to')}: {h.get('motivo', '')}" for h in versions.history(40)
                  if h.get("type") in ("promote", "rollback")][-6:]
        estado = (f"CEREBRO v{versions.BRAIN.current_version()} OVERRIDES: {json.dumps(read_block_values(brain_code, 'OVERRIDES'))}\n"
                  f"VISAO v{VISION.current_version()} VCFG: {json.dumps(read_block_values(vis_code, 'VCFG'))}\n"
                  f"CAUSAS DAS ULTIMAS {len(exames)} MORTES EXAMINADAS: {json.dumps(causas, ensure_ascii=False)}\n"
                  f"ULTIMAS MUDANCAS: " + (" | ".join(recent) or "(nenhuma)") + "\n"
                  f"JOGO AGORA: {json.dumps(contexto, ensure_ascii=False)}")
        system = SYSTEM_CHAT.format(limits=json.dumps(TRAINING_LIMITS), vlimits=json.dumps({k: list(v) for k, v in VCFG_LIMITS.items()}))
        messages = [{"role": "system", "content": system}, {"role": "user", "content": "ESTADO ATUAL DO LABORATORIO:\n" + estado}]
        for h in chat_history(12)[:-1]:  # a ultima e a mensagem atual (ja gravada pelo servidor)
            messages.append({"role": "user" if h.get("de") == "voce" else "assistant", "content": h.get("texto", "")})
        messages.append({"role": "user", "content": msg})
        log(f"chat: voce disse: {msg[:120]}")
        tried, resposta = [], ""
        for attempt in range(1, cfg.get("max_attempts", 3) + 1):
            try:
                reply = ollama_chat(cfg, cfg["model"], messages, fmt=chat_schema())
            except Exception as e:
                chat_add("examinadora", f"Nao consegui falar com o {cfg['model']} no Ollama: {e}", ok=False)
                return {"ok": False, "erro": str(e)}
            try:
                j = json.loads(reply)
            except Exception:
                m = re.search(r"\{.*\}", reply, re.S)
                j = json.loads(m.group(0)) if m else {"resposta": reply, "modulo": "nenhum"}
            resposta = str(j.get("resposta") or "").strip() or resposta
            mod = j.get("modulo") or "nenhum"
            mud = j.get("mudancas") or {}
            if mod == "nenhum" or not mud:
                txt = resposta or "(sem resposta)"
                if tried:
                    txt += "\n\nNada foi mudado. Tentativas rejeitadas pelo juiz:\n- " + "\n- ".join(tried)
                chat_add("examinadora", txt, ok=not tried, mudou=False)
                return {"ok": False, "chat": True}
            payload = json.dumps({"motivo": j.get("motivo") or resposta[:200], "mudancas": mud})
            ok, why, desc = False, "", ""
            try:
                if mod == "cerebro":
                    cand, motivo, desc = apply_json_changes(brain_code, "OVERRIDES", TRAINING_LIMITS, payload)
                    scns = load_scenarios(cfg)
                    log(f"chat: testando no replay ({len(scns)} cenarios): {desc}")
                    cur = replay(cfg, brain_code, scns)
                    with tempfile.TemporaryDirectory() as td:
                        bp = Path(td) / "brain.js"; bp.write_text(cand, encoding="utf-8")
                        chk = node_tool(cfg, "check", str(bp))
                    if not chk.get("ok") or chk.get("rejected"):
                        why = "invalido: " + str(chk.get("error") or chk.get("rejected"))
                    elif not cur.get("ok"):
                        why = "cerebro atual falhou no replay: " + cur.get("error", "?")
                    else:
                        ok, why = judge_no_regress(cfg, cur, replay(cfg, cand, scns))
                else:
                    cand, motivo, desc = apply_json_changes(vis_code, "VCFG", VCFG_LIMITS, payload)
                    log(f"chat: testando a visao: {desc}")
                    cur = vision_bench(cfg, vis_code, [])
                    with tempfile.TemporaryDirectory() as td:
                        vp = Path(td) / "vision.js"; vp.write_text(cand, encoding="utf-8")
                        chk = vision_tool(cfg, "check", str(vp))
                    if not chk.get("ok") or chk.get("rejected"):
                        why = "invalida: " + str(chk.get("error") or chk.get("rejected"))
                    elif not cur.get("ok"):
                        why = "visao atual falhou no teste: " + cur.get("error", "?")
                    else:
                        ok, why = judge_vision_no_regress(cfg, cur, vision_bench(cfg, cand, []))
            except Exception as e:
                ok, why = False, str(e)
            if ok:
                info = {"source": "chat", "motivo": f"[chat] {motivo} [{desc}]", "pedido": msg[:300], "teste": why}
                v = versions.promote(cand, info) if mod == "cerebro" else VISION.promote(cand, info)
                modulo = "brain" if mod == "cerebro" else "vision"
                txt = (f"{resposta}\n\nFeito: {'cerebro' if mod == 'cerebro' else 'visao'} v{v} ({desc}). "
                       f"Passou no juiz: {why}. Agora ela entra em observacao no jogo; se viver menos, volta sozinha.")
                chat_add("examinadora", txt, ok=True, mudou=True, modulo=modulo, versao=v)
                return {"ok": True, "modulo": modulo, "versao": v, "fonte": "chat", "motivo": f"[chat] {motivo} [{desc}]", "teste": why}
            tried.append(f"{desc or mod}: {why}")
            log(f"chat: pedido rejeitado pelo juiz ({desc or mod}: {why})")
            messages += [{"role": "assistant", "content": reply},
                         {"role": "user", "content": f"O juiz REJEITOU essa mudanca: {why}. Tente outros numeros ou um ajuste menor "
                                                     f"para o mesmo pedido. Se nao der, responda modulo 'nenhum' explicando."}]
        chat_add("examinadora", (resposta + "\n\n" if resposta else "") + "Nao consegui uma mudanca que passasse no juiz:\n- " + "\n- ".join(tried),
                 ok=False, mudou=False)
        return {"ok": False, "chat": True}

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
        print(f"cerebro atual: v{BRAIN.current_version()} | visao atual: v{VISION.current_version()}")
        for h in versions.history(40):
            if h.get("type") in ("promote", "rollback"):
                print(f"{h['at']}  {h['type']:<8} {h.get('module', 'brain'):<6} v{h.get('from')} -> v{h.get('to')}  {h.get('motivo', '')}")
    elif cmd == "rollback":
        # python examiner/examiner.py rollback 7          -> cerebro
        # python examiner/examiner.py rollback visao 3    -> visao
        mod, ver = (VISION, argv[3]) if argv[2] in ("visao", "vision") else (BRAIN, argv[2])
        v = mod.rollback(int(ver), "rollback manual pela linha de comando")
        print(f"ok: {mod.name} agora em v{v}")
    elif cmd == "testar-visao":
        print(json.dumps(vision_bench(ex.cfg, VISION.read(), []), ensure_ascii=False, indent=2))
    elif cmd == "analisar":
        ep = json.loads(Path(argv[2]).read_text(encoding="utf-8"))
        print(json.dumps(ex.handle(ep), ensure_ascii=False, indent=2))
    elif cmd == "olhar":
        # python examiner/examiner.py olhar 03100  -> roda so o olheiro no video dessa morte
        ep = json.loads((DEATHS_DIR / f"{argv[2]}.json").read_text(encoding="utf-8"))
        print(json.dumps(olheiro(ex.cfg, ep), ensure_ascii=False, indent=2))
    elif cmd == "auditar":
        res = audit_all(ex.cfg)
        if not res.get("ok"):
            print("falhou:", res.get("error")); return
        rows = [r for r in res["results"] if r.get("audit")]
        imp = [r for r in rows if r["audit"]["impossible"]]
        nrep = [r for r in rows if not r["audit"]["impossible"] and not r["audit"]["reproduced"]]
        ok = [r for r in rows if r["audit"]["usable"]]
        print(f"{len(rows)} mortes salvas: {len(ok)} reproduzidas pelo caminho real, {len(nrep)} nao reproduzidas, {len(imp)} impossiveis")
        cur = replay(ex.cfg, versions.read_brain(), load_scenarios({**ex.cfg, "regression_scenarios": 100000}))
        if cur.get("ok"):
            real = [r for r in cur["results"] if not r.get("synthetic") and (r.get("audit") or {}).get("usable")]
            hit = sum(1 for r in real if r["collided"])
            print(f"cerebro atual no replay (atraso {audit_opts(ex.cfg)['delayMs']} ms): repete {hit} de {len(real)} mortes validas "
                  f"(estas sao as que o qwen consegue consertar de verdade)")
        for r in imp[:30]:
            a = r["audit"]
            print(f"  {r['id']}: {', '.join(a['reasons'])} | folga inicial {a['startClear']} | maior inimigo r={a['giantR']} | escapam {a['escapes']}/9")
        if len(argv) > 2 and argv[2] == "mover":
            for r in imp:
                discard_scenario(r["id"], "auditoria manual: " + ", ".join(r["audit"]["reasons"]))
            print(f"{len(imp)} mortes impossiveis movidas para {DISCARD_DIR}")
        elif imp:
            print("Para tirar as impossiveis dos testes: python examiner/examiner.py auditar mover")
    elif cmd == "testar":
        print(json.dumps(replay(ex.cfg, versions.read_brain(), load_scenarios(ex.cfg)), ensure_ascii=False, indent=2))
    else:
        print(__doc__)

if __name__ == "__main__":
    main(sys.argv)
