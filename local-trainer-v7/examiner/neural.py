"""Cerebro NEURAL da IA JOGADORA (v7): estado, pesos, fases e aulas da Examinadora.

A rede treina no navegador. Aqui o servidor:
  - guarda os pesos (data/neural/atual.json) e versoes numeradas (data/neural/versoes/)
  - registra cada vida (tempo vivo, fase, concordancia com o professor, recompensa)
  - troca de fase sozinho: imitacao -> dagger -> reforco
  - pede AULAS para a Examinadora (Qwen): ela le as estatisticas e ajusta os
    hiperparametros e recompensas da rede; se a aula piorar a rede, desfaz.
  - rollback para o melhor cerebro e reinicio da rede.
v7.2:
  - guarda as SUAS jogadas (voce como professora, tecla Q) em data/neural/demos_voce.jsonl
  - suas mortes/vidas ficam separadas (vidas_voce.jsonl): nao mexem nas fases, aulas nem no melhor cerebro
  - aulas a cada 30 vidas, avaliadas em 20 (menos ruido)
v7.3:
  - tabela "Seu impacto como professora": cada ensino (Q) com a prova antes/depois e a rede sozinha antes/depois
  - Examinadora mais calma: no maximo 2 mudancas por aula, passos pequenos, nao mexe de novo no que mudou
    nas 2 ultimas aulas, so desfaz se piorar mais de 30%, e nao mexe na mecanica do treino nem no seu peso
v8:
  - varias Jogadoras (populacao): cada uma tem a sua pasta (pesos, vidas, aulas); as SUAS jogadas sao de todas
  - a vida guarda a area mais longe que ela chegou (para a selecao da melhor)
v8.1:
  - a vida guarda em que area ela NASCEU e quantas areas ela ATRAVESSOU sem morrer (cruzou)
  - premio grande por atravessar uma area (r_area) e a Escola (peso_escola): todas revisam
    os trechos das vidas que passaram de area, de qualquer Jogadora
  - gravacao que tenta de novo quando o Windows segura o arquivo (WinError 5)
"""
import json, os, statistics, threading, time
from pathlib import Path

from common import DATA_DIR, log, now_iso, append_jsonl, read_jsonl

NDIR = DATA_DIR / "neural"
VDIR = NDIR / "versoes"
WEIGHTS = NDIR / "atual.json"
STATE_F = NDIR / "estado.json"
CFG_F = NDIR / "cfg.json"
LIVES_F = NDIR / "vidas.jsonl"
LESSONS_F = NDIR / "aulas.jsonl"
DEMOS_F = NDIR / "demos_voce.jsonl"
HUMAN_F = NDIR / "vidas_voce.jsonl"
FEAT = "v7-108"
NIN = 108
FASES = ("imitacao", "dagger", "reforco")

# o que a Examinadora pode mexer, com limites seguros
LIMITS = {
    "taxa_aprendizado": (0.00005, 0.005), "lote": (16, 256), "treinar_a_cada": (1, 16), "passos_reforco": (8, 128),
    "gamma": (0.9, 0.995), "entropia": (0.0, 0.05), "peso_valor": (0.1, 1.0), "peso_imitacao": (0.0, 1.0),
    "temperatura": (0.3, 2.0), "exploracao": (0.0, 0.2), "mistura_professor": (0.0, 0.8), "seguranca": (0.0, 1.0),
    "r_avanco": (0.0, 1.0), "r_sobreviver": (0.005, 0.1), "r_perigo": (0.0, 0.5), "r_morte": (0.5, 10.0), "r_parada": (0.0, 5.0),
    "peso_humano": (0.0, 1.0), "taxa_humano": (0.0001, 0.003),
    "r_area": (0.0, 10.0), "peso_escola": (0.0, 1.0),
}
# v7.3: a Examinadora NAO mexe nestes (mecanica do treino e o peso das SUAS jogadas ficam com voce)
TRAVADAS = {"lote", "treinar_a_cada", "passos_reforco", "peso_humano", "taxa_humano", "r_area", "peso_escola"}
MAX_MUDANCAS = 2
INTS = {"lote", "treinar_a_cada", "passos_reforco"}
# o que cada ajuste realmente muda em cada fase (o resto nao tem efeito nela)
FASE_CHAVES = {
    "imitacao": ("taxa_aprendizado",),
    "dagger": ("taxa_aprendizado", "mistura_professor", "seguranca"),
    "reforco": tuple(k for k in LIMITS if k not in TRAVADAS),
}
FASE_EXPLICA = {
    "imitacao": "Fase IMITACAO: o professor (cerebro antigo) joga e a rede so copia as teclas dele. Recompensas, entropia, "
                "exploracao e temperatura NAO tem efeito nesta fase. So vale mexer na velocidade do aprendizado da copia.",
    "dagger": "Fase DAGGER: a rede joga e o professor corrige cada decisao. Recompensas, entropia, exploracao e temperatura "
              "NAO tem efeito nesta fase. Vale mexer na velocidade da copia, na ajuda do professor e na rede de seguranca.",
    "reforco": "Fase REFORCO: a rede aprende pelas recompensas. Todos os ajustes valem.",
}
DEFAULT_CFG = {
    "fase": "imitacao", "taxa_aprendizado": 0.001, "lote": 64, "treinar_a_cada": 4, "passos_reforco": 32,
    "gamma": 0.97, "entropia": 0.01, "peso_valor": 0.5, "peso_imitacao": 0.3, "temperatura": 1.0, "exploracao": 0.02,
    "mistura_professor": 0.15, "seguranca": 0.3, "r_avanco": 0.12, "r_sobreviver": 0.01, "r_perigo": 0.05,
    "r_morte": 3.0, "r_parada": 1.0, "orcamento_ms": 5, "peso_humano": 0.5, "corte_morte_ms": 1500,
    "taxa_humano": 0.0005, "r_area": 4.0, "peso_escola": 0.5,
}
EXPLICA = {
    "taxa_aprendizado": "tamanho do passo do aprendizado (alto = aprende rapido mas instavel)",
    "lote": "exemplos por treino de imitacao", "treinar_a_cada": "treina a cada N decisoes",
    "passos_reforco": "decisoes por atualizacao no reforco", "gamma": "o quanto ela pensa no futuro",
    "entropia": "incentivo a experimentar acoes diferentes", "peso_valor": "peso do critico (previsao de recompensa)",
    "peso_imitacao": "no reforco, o quanto ela ainda copia o professor", "temperatura": "aleatoriedade das escolhas no reforco",
    "exploracao": "chance de acao aleatoria no reforco", "mistura_professor": "no dagger, chance do professor jogar no lugar dela",
    "seguranca": "chance do professor salvar quando ela vai bater num inimigo", "r_avanco": "premio por avancar",
    "r_sobreviver": "premio por segundo vivo", "r_perigo": "castigo por ficar perto de inimigos",
    "r_morte": "castigo por morrer", "r_parada": "castigo por ficar parada",
    "peso_humano": "o quanto ela copia as jogadas do DONO (gravadas pelo teclado) em vez do professor antigo",
    "taxa_humano": "velocidade com que ela aprende as jogadas do DONO",
    "r_area": "premio por ATRAVESSAR uma area inteira (o objetivo de verdade)",
    "peso_escola": "o quanto ela revisa os trechos das vidas que passaram de area (de todas as Jogadoras)",
}

def limitar_passo(k, atual, novo):
    """v7.3: uma aula so da passos pequenos (nada de 0.00005 -> 0.001 de uma vez)"""
    lo, hi = LIMITS[k]
    try:
        atual = float(atual)
    except (TypeError, ValueError):
        return novo
    if k == "taxa_aprendizado":
        v = min(max(novo, atual / 2), atual * 2)
    else:
        d = max(abs(atual) * 0.5, 0.1 * (hi - lo))
        v = min(max(novo, atual - d), atual + d)
    v = min(hi, max(lo, v))
    return int(round(v)) if k in INTS else round(v, 6)

def vida_suspeita(alive_s, cruzou=None, pausa_ms=None):
    """v8.4: vida que nao pode ser de verdade: o jogo ficou parado mais de 3 s no meio dela, ou ela
    durou muito mais do que da para durar sem atravessar areas (uma area leva ~15-30 s)."""
    try:
        if pausa_ms is not None and float(pausa_ms) > 3000:
            return True
        cz = int(cruzou or 0)
        return float(alive_s) > 120 + 60 * cz
    except (TypeError, ValueError):
        return False


def _median(xs):
    return statistics.median(xs) if xs else 0.0

def _int_or_none(v):
    try:
        return max(0, int(v))
    except (TypeError, ValueError):
        return None

def clamp_cfg(changes):
    out = {}
    for k, v in (changes or {}).items():
        if k not in LIMITS:
            continue
        try:
            v = float(v)
        except (TypeError, ValueError):
            continue
        lo, hi = LIMITS[k]
        v = min(hi, max(lo, v))
        out[k] = int(round(v)) if k in INTS else round(v, 6)
    return out

def _read(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default

def _write(path, obj):
    """v8.1: no Windows o antivirus/indexador as vezes segura o arquivo um instante (WinError 5).
    Cada thread usa o seu .tmp e tenta de novo; no fim grava direto (nunca perde a vida)."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    txt = json.dumps(obj, ensure_ascii=False)
    tmp = path.with_name(f"{path.name}.{threading.get_ident()}.tmp")
    for tent in range(8):
        try:
            tmp.write_text(txt, encoding="utf-8")
            os.replace(tmp, path)
            return
        except OSError:
            time.sleep(0.05 * (tent + 1))
    try:
        path.write_text(txt, encoding="utf-8")
    finally:
        try:
            tmp.unlink()
        except OSError:
            pass

DEMO_LOCK = threading.Lock()
_DEMOS_N = {}

def _write_text(path, txt):
    tmp = Path(path).with_name(f"{Path(path).name}.{threading.get_ident()}.tmp")
    for tent in range(8):
        try:
            tmp.write_text(txt, encoding="utf-8"); os.replace(tmp, path); return
        except OSError:
            time.sleep(0.05 * (tent + 1))
    Path(path).write_text(txt, encoding="utf-8")

class Neural:
    def __init__(self, cfg, ask=None, base=None, nome="J1", auto_aulas=True):
        """cfg: config.json; ask(messages) -> texto JSON da Examinadora (None = sem Ollama).
        v8: base = pasta desta Jogadora (None = data/neural, a J1 de sempre); as SUAS jogadas ficam sempre em data/neural."""
        g = globals()
        self.NDIR = Path(base) if base else g["NDIR"]
        self.VDIR = self.NDIR / "versoes"
        for k, f in (("WEIGHTS", "atual.json"), ("STATE_F", "estado.json"), ("CFG_F", "cfg.json"), ("LIVES_F", "vidas.jsonl"),
                     ("LESSONS_F", "aulas.jsonl"), ("HUMAN_F", "vidas_voce.jsonl")):
            setattr(self, k, (self.NDIR / f) if base else g[k])
        if not base:
            self.VDIR = g["VDIR"]
        self.DEMOS_F = g["DEMOS_F"]
        self.nome = nome
        self.auto_aulas = auto_aulas
        self.cfg = cfg
        self.ask = ask
        self.lock = threading.RLock()
        self.busy = False
        self.NDIR.mkdir(parents=True, exist_ok=True)
        self.VDIR.mkdir(parents=True, exist_ok=True)
        st = _read(self.STATE_F, {})
        self.st = {"epoch": 0, "version": 0, "fase_auto": True, "melhor": None, "last_version_at": 0,
                   "aula_pendente": None, "vidas_desde_aula": 0, "ultimo_treino": None, "amostras": 0, **st}
        c = _read(self.CFG_F, {})
        self.tcfg = {**DEFAULT_CFG, **{k: v for k, v in c.get("cfg", {}).items() if k in DEFAULT_CFG}}
        if self.tcfg.get("fase") not in FASES:
            self.tcfg["fase"] = "imitacao"
        for k, (lo, hi) in LIMITS.items():          # valor fora dos limites (ex.: aula antiga) volta ao padrao
            try:
                if not lo <= float(self.tcfg[k]) <= hi:
                    self.tcfg[k] = DEFAULT_CFG[k]
            except (TypeError, ValueError):
                self.tcfg[k] = DEFAULT_CFG[k]
        self.cfg_version = int(c.get("version", 0))
        self.lives = read_jsonl(self.LIVES_F, last=400)
        self.human = read_jsonl(self.HUMAN_F, last=200)
        self.demo_lock = DEMO_LOCK          # v8.1: o mesmo cadeado e a mesma contagem para todas as Jogadoras
        self.nav_humanos = None          # v8.1: quantas jogadas suas o navegador desta Jogadora ja carregou
        if "demos" not in self.st:
            self.st["demos"] = self._count_demos()

    # ---------- persistencia ----------
    def _save_state(self):
        _write(self.STATE_F, self.st)

    def _save_cfg(self):
        self.cfg_version += 1
        _write(self.CFG_F, {"version": self.cfg_version, "cfg": self.tcfg})

    def c(self, k, d):
        return self.cfg.get(k, d)

    # ---------- API para o navegador ----------
    def get(self):
        with self.lock:
            w = _read(self.WEIGHTS, None) if self.WEIGHTS.exists() else None
            return {"epoch": self.st["epoch"], "version": self.st["version"], "cfg": self.tcfg,
                    "cfg_version": self.cfg_version, "weights": w}

    def demos_bytes(self):
        try:
            return os.path.getsize(self.DEMOS_F)
        except OSError:
            return 0

    def sync(self, humanos=None):
        if humanos is not None:
            self.nav_humanos = humanos
        return {"epoch": self.st["epoch"], "version": self.st["version"], "cfg": self.tcfg, "cfg_version": self.cfg_version,
                "demos_bytes": self.demos_bytes(), "demos_total": self.demos_total()}

    def save_weights(self, data):
        with self.lock:
            if int(data.get("epoch", -1)) != self.st["epoch"]:
                return {"ok": False, "erro": "pesos de uma rede antiga (houve rollback/reinicio)", "epoch": self.st["epoch"]}
            w = data.get("weights")
            if not isinstance(w, dict) or "L1" not in w:
                return {"ok": False, "erro": "pesos invalidos"}
            _write(self.WEIGHTS, w)
            if isinstance(data.get("stats"), dict):
                self.st["ultimo_treino"] = data["stats"]
                self.st["amostras"] = max(int(self.st.get("amostras", 0)), int(data["stats"].get("samples", 0) or 0))
            if time.time() - self.st.get("last_version_at", 0) >= float(self.c("neural_versao_s", 120)):
                self.st["version"] += 1
                self.st["last_version_at"] = time.time()
                _write(self.VDIR / f"v{self.st['version']:04d}.json", w)
                self._prune_versions()
            self._save_state()
            return {"ok": True, "version": self.st["version"]}

    def _prune_versions(self):
        keep = int(self.c("neural_versoes_guardar", 60))
        best = (self.st.get("melhor") or {}).get("version")
        files = sorted(self.VDIR.glob("v*.json"))
        for f in files[:-keep]:
            if best is None or f.name != f"v{best:04d}.json":
                f.unlink(missing_ok=True)

    # ---------- v7.2: VOCE como professora ----------
    def _count_demos(self):
        try:
            with open(self.DEMOS_F, "rb") as f:
                return sum(1 for _ in f)
        except OSError:
            return 0

    def add_demos(self, data):
        """recebe um lote de jogadas suas: [{x: [108 numeros], t: 0..8}]"""
        if not isinstance(data, dict) or data.get("feat") != FEAT:
            return {"ok": False, "erro": "jogadas de outra versao da rede"}
        good = []
        for s in (data.get("samples") or [])[:5000]:
            try:
                x, a = s["x"], int(s["t"])
                if isinstance(x, list) and len(x) == NIN and 0 <= a <= 8:
                    good.append(json.dumps({"x": [round(float(v), 3) for v in x], "t": a, "p": 1}, separators=(",", ":")))
            except (KeyError, TypeError, ValueError):
                continue
        if not good:
            return {"ok": False, "erro": "nenhuma jogada valida"}
        with self.demo_lock:
            self.DEMOS_F.parent.mkdir(parents=True, exist_ok=True)
            with open(self.DEMOS_F, "a", encoding="utf-8") as f:
                f.write("\n".join(good) + "\n")
            key = str(self.DEMOS_F)
            if key not in _DEMOS_N:
                _DEMOS_N[key] = self._count_demos() - len(good)
            _DEMOS_N[key] += len(good)
            self.st["demos"] = _DEMOS_N[key]
            mx = int(self.c("neural_demos_max", 60000))
            if self.st["demos"] > mx * 1.2:          # guarda so as mais recentes
                lines = self.DEMOS_F.read_text(encoding="utf-8").splitlines()[-mx:]
                _write_text(self.DEMOS_F, "\n".join(lines) + "\n")
                self.st["demos"] = _DEMOS_N[key] = len(lines)
        with self.lock:
            self._save_state()
        return {"ok": True, "recebidas": len(good), "total": self.st["demos"]}

    def demos_total(self):
        with self.demo_lock:
            key = str(self.DEMOS_F)
            if key not in _DEMOS_N:
                _DEMOS_N[key] = self._count_demos()
            return _DEMOS_N[key]

    def demos(self, limit=20000):
        limit = max(0, min(int(limit or 0), 60000))
        out = []
        with self.demo_lock:
            if self.DEMOS_F.exists() and limit:
                for ln in self.DEMOS_F.read_text(encoding="utf-8").splitlines()[-limit:]:
                    try:
                        out.append(json.loads(ln))
                    except ValueError:
                        pass
        return {"feat": FEAT, "total": self.st.get("demos", 0), "samples": out}

    def record_human_life(self, nd, kind, alive_ms):
        with self.lock:
            life = {"at": now_iso(), "kind": kind, "alive_s": round(max(0, int(alive_ms or 0)) / 1000, 2),
                    "agree": nd.get("agree"), "recorded": nd.get("recorded"), "cortados": nd.get("cortados")}
            self.human.append(life); self.human = self.human[-200:]
            append_jsonl(self.HUMAN_F, life)
            return life

    def human_stats(self):
        mortes = [l["alive_s"] for l in self.human if l.get("kind") == "morte"][-10:]
        last = self.human[-1] if self.human else None
        return {"exemplos": self.st.get("demos", 0), "vidas": len(self.human), "mediana_10_s": round(_median(mortes), 1),
                "concordancia": last.get("agree") if last else None}

    # ---------- v7.3: sessoes de ensino (tabela de impacto) ----------
    def _net_lives(self):
        """vidas em que a REDE jogou (fora da imitacao, onde quem joga e o professor antigo)"""
        return [l for l in self.lives if l.get("fase") != "imitacao"]

    def sessao(self, data):
        data = data if isinstance(data, dict) else {}
        def num(k):
            try:
                v = data.get(k)
                return None if v is None else round(float(v), 3)
            except (TypeError, ValueError):
                return None
        with self.lock:
            ev = data.get("evento")
            aberta = self.st.get("sessao_aberta")
            if ev == "inicio":
                if aberta:                            # a anterior nao foi fechada (pagina recarregada): fecha sem prova final
                    self._fechar_sessao(aberta, {})
                antes = [l["alive_s"] for l in self._net_lives()[-10:]]
                self.st["sessao_aberta"] = {
                    "id": int(self.st.get("sessoes_n", 0)) + 1, "inicio": now_iso(), "acc_antes": num("acc"),
                    "rede_antes_s": round(_median(antes), 1) if antes else None, "rede_antes_n": len(antes),
                    "fase": self.tcfg["fase"], "versao": self.st["version"]}
                self.st["sessoes_n"] = self.st["sessao_aberta"]["id"]
            elif ev == "fim":
                if not aberta:
                    return {"ok": False, "erro": "nenhum ensino aberto"}
                self._fechar_sessao(aberta, {"acc_antes": num("acc_antes"), "acc_depois": num("acc_depois"),
                                             "jogadas": int(num("jogadas") or 0), "dur_s": int(num("dur_s") or 0),
                                             "prova": int(num("prova") or 0)})
            else:
                return {"ok": False, "erro": "evento deve ser inicio ou fim"}
            self._save_state()
            return {"ok": True}

    def _fechar_sessao(self, s, extra):
        s = {**s, **{k: v for k, v in extra.items() if v is not None}, "fim": now_iso()}
        self.st["sessoes"] = (self.st.get("sessoes") or [])[-39:] + [s]
        self.st["sessao_aberta"] = None
        log(f"ensino {s['id']}: {s.get('jogadas', 0)} jogadas suas, prova {s.get('acc_antes')} -> {s.get('acc_depois')}")

    def tabela_impacto(self):
        """uma linha por ensino: o que a rede aprendeu de voce e o que mudou quando ela voltou a jogar sozinha"""
        aulas = [a for a in read_jsonl(self.LESSONS_F, last=300) if a.get("tipo") == "aula" and a.get("mudancas")]
        net = self._net_lives()
        alvo = int(self.c("neural_impacto_vidas", 10))
        linhas = []
        todas = list(self.st.get("sessoes") or [])
        if self.st.get("sessao_aberta"):
            todas.append({**self.st["sessao_aberta"], "aberta": True})
        for s in todas[::-1][:15]:
            ini, fim = s.get("inicio", ""), s.get("fim") or "9999"
            suas = [h["alive_s"] for h in self.human if ini <= h.get("at", "") <= fim and h.get("kind") == "morte"]
            depois = [l for l in net if l.get("at", "") > fim][:alvo]
            dep = [l["alive_s"] for l in depois]
            ate = depois[-1]["at"] if len(depois) >= alvo else "9999"
            no_meio = sum(1 for a in aulas if fim < a.get("at", "") <= ate)
            a0, a1 = s.get("acc_antes"), s.get("acc_depois")
            r0 = s.get("rede_antes_s")
            if s.get("aberta"):
                ver = "ensinando agora"
            elif not s.get("rede_antes_n") or s.get("rede_antes_n", 0) < 5 or not r0:
                ver = "sem base: a rede ainda nao jogava sozinha antes"
            elif (s.get("dur_s") or 0) < int(self.c("neural_impacto_min_s", 60)):
                ver = "curto demais para medir (ensine pelo menos 1 minuto)"
            elif len(dep) < alvo:
                ver = f"medindo ({len(dep)}/{alvo} vidas dela)"
            else:
                m = _median(dep)
                ver = "ajudou" if m >= r0 * 1.2 else ("piorou" if m <= r0 * 0.8 else "sem diferenca clara")
            if no_meio and not s.get("aberta"):
                ver += f" (houve {no_meio} aula(s) da Examinadora no meio)"
            linhas.append({
                "id": s.get("id"), "inicio": ini, "dur_s": s.get("dur_s"), "jogadas": s.get("jogadas"), "aberta": bool(s.get("aberta")),
                "suas_vidas": len(suas), "sua_mediana_s": round(_median(suas), 1) if suas else None,
                "acc_antes": a0, "acc_depois": a1, "prova": s.get("prova"),
                "rede_antes_s": r0, "rede_antes_n": s.get("rede_antes_n", 0),
                "rede_depois_s": round(_median(dep), 1) if dep else None, "rede_depois_n": len(dep),
                "fase": s.get("fase"), "veredito": ver, "aulas_no_meio": no_meio})
        return linhas

    # ---------- vidas ----------
    def record_life(self, nd, kind, alive_ms, still_ms=0):
        """nd = dados que a rede mandou junto com a morte/parada (pode ser None)."""
        if not isinstance(nd, dict):
            return None
        if nd.get("humano"):                         # v7.2: foi VOCE jogando: fica separado
            return self.record_human_life(nd, kind, alive_ms)
        # v8.4: tempo de jogo de verdade (o navegador soma so o tempo com o jogo rodando).
        # Vida com buraco grande (PC dormindo, aba parada) fica marcada e nao conta no placar.
        alive_ms = int(alive_ms or 0)
        if isinstance(nd.get("ativoMs"), (int, float)) and nd["ativoMs"] >= 0:
            alive_ms = min(alive_ms, int(nd["ativoMs"])) if alive_ms > 0 else int(nd["ativoMs"])
        pausa = vida_suspeita(alive_ms / 1000, nd.get("cruzou"), nd.get("pausaMs"))
        with self.lock:
            life = {"at": now_iso(), "kind": kind, "fase": nd.get("fase") or self.tcfg["fase"],
                    "alive_s": round(max(0, alive_ms - int(still_ms or 0)) / 1000, 2), "pausa": pausa,
                    "agree": nd.get("agree"), "netActs": nd.get("netActs"), "ticks": nd.get("ticks"),
                    "overrides": nd.get("overrides"), "reward": nd.get("reward"), "progress": nd.get("progress"),
                    "area": nd.get("area"), "area0": nd.get("area0"), "cruzou": _int_or_none(nd.get("cruzou")),
                    "version": self.st["version"], "aula": self.st.get("aula_pendente", {}) and self.st["aula_pendente"].get("id")}
            if int(nd.get("epoch", self.st["epoch"])) != self.st["epoch"]:
                return None
            self.lives.append(life); self.lives = self.lives[-400:]
            append_jsonl(self.LIVES_F, life)
            self.st["amostras"] = max(int(self.st.get("amostras", 0)), int(nd.get("samples", 0) or 0))
            for k in ("updates", "lossBC", "lossV", "entropy", "samples", "buffer"):
                if k in nd:
                    self.st.setdefault("ultimo_treino", {}) 
                    self.st["ultimo_treino"] = {**(self.st["ultimo_treino"] or {}), k: nd[k]}
            self.st["vidas_desde_aula"] = int(self.st.get("vidas_desde_aula", 0)) + 1
            self._update_best(life)
            self._auto_phase()
            self._check_lesson()
            self._save_state()
            return life

    def _phase_lives(self, fase, n=None):
        xs = [l for l in self.lives if l.get("fase") == fase]
        return xs[-n:] if n else xs

    def teacher_median(self):
        # so mortes: numa parada o tempo "se mexendo" e quase zero e derrubaria a referencia
        return _median([l["alive_s"] for l in self._phase_lives("imitacao") if l["kind"] == "morte"][-20:])

    def _update_best(self, life):
        if life["fase"] == "imitacao" or life.get("pausa"):
            return
        recent = [l["alive_s"] for l in self.lives[-10:] if l["fase"] != "imitacao" and not l.get("pausa") and l.get("version") == self.st["version"]]
        if len(recent) < 5:
            return
        m = _median(recent)
        best = self.st.get("melhor")
        if not best or m > best["mediana_s"]:
            if not (self.VDIR / f"v{self.st['version']:04d}.json").exists() and self.WEIGHTS.exists():
                _write(self.VDIR / f"v{self.st['version']:04d}.json", _read(self.WEIGHTS, {}))
            self.st["melhor"] = {"version": self.st["version"], "mediana_s": round(m, 2), "fase": life["fase"], "at": now_iso()}

    def _auto_phase(self):
        if not self.st.get("fase_auto", True):
            return
        fase = self.tcfg["fase"]
        if fase == "imitacao":
            im = self._phase_lives("imitacao", int(self.c("neural_vidas_dagger", 10)))
            conc = _median([l.get("agree") or 0 for l in im])
            if (self.st.get("amostras", 0) >= int(self.c("neural_min_amostras", 20000))
                    and len(im) >= int(self.c("neural_vidas_dagger", 10)) and conc >= float(self.c("neural_conc_dagger", 0.8))):
                self.set_phase("dagger", f"auto: {self.st['amostras']} exemplos e concordancia {conc:.0%} com o professor")
        elif fase == "dagger":
            dg = [l for l in self._phase_lives("dagger") if l["kind"] == "morte"][-10:]
            tm = self.teacher_median()
            if len(dg) >= 10 and tm > 0 and _median([l["alive_s"] for l in dg]) >= tm * float(self.c("neural_razao_reforco", 0.8)):
                self.set_phase("reforco", f"auto: sozinha ja vive {_median([l['alive_s'] for l in dg]):.1f}s (professor {tm:.1f}s)")

    def set_phase(self, fase, motivo="manual", auto=None):
        if fase not in FASES:
            raise ValueError("fase invalida: " + str(fase))
        with self.lock:
            if auto is not None:
                self.st["fase_auto"] = bool(auto)
            if self.tcfg["fase"] != fase:
                self.tcfg["fase"] = fase
                self.st["vidas_desde_aula"] = 0   # a primeira aula da fase nova espera algumas vidas dela
                self._save_cfg()
                log(f"rede neural: fase -> {fase} ({motivo})")
                append_jsonl(self.LESSONS_F, {"at": now_iso(), "tipo": "fase", "fase": fase, "motivo": motivo})
            self._save_state()
            return self.tcfg["fase"]

    # ---------- rollback / reinicio ----------
    def rollback(self, version=None, motivo="manual"):
        with self.lock:
            if version is None:
                best = self.st.get("melhor")
                if not best:
                    raise ValueError("ainda nao existe um melhor cerebro")
                version = best["version"]
            f = self.VDIR / f"v{int(version):04d}.json"
            if not f.exists():
                raise ValueError(f"versao v{version} nao existe mais")
            _write(self.WEIGHTS, _read(f, {}))
            self.st["epoch"] += 1
            self.st["version"] = int(version)
            self.st["last_version_at"] = time.time()
            self._save_state()
            log(f"rede neural: voltou para os pesos v{version} ({motivo})")
            append_jsonl(self.LESSONS_F, {"at": now_iso(), "tipo": "rollback", "versao": int(version), "motivo": motivo})
            return int(version)

    def reset(self, motivo="manual"):
        with self.lock:
            self.WEIGHTS.unlink(missing_ok=True)
            self.st.update({"epoch": self.st["epoch"] + 1, "version": 0, "melhor": None, "amostras": 0,
                            "ultimo_treino": None, "aula_pendente": None, "vidas_desde_aula": 0, "fase_auto": True})
            self.tcfg = dict(DEFAULT_CFG)
            self._save_cfg()
            self._save_state()
            self.lives = []
            self.LIVES_F.unlink(missing_ok=True)
            log(f"rede neural reiniciada do zero ({motivo})")
            append_jsonl(self.LESSONS_F, {"at": now_iso(), "tipo": "reset", "motivo": motivo})

    # ---------- aulas da Examinadora ----------
    def _check_lesson(self):
        p = self.st.get("aula_pendente")
        if p:
            depois = [l["alive_s"] for l in self.lives if l.get("aula") == p["id"]]
            if len(depois) >= int(self.c("neural_aula_avaliar", 20)):
                m = _median(depois)
                if p["antes_s"] > 0 and m < p["antes_s"] * 0.7:      # v7.3: so desfaz se piorar mais de 30%
                    self.tcfg.update(p["cfg_antes"]); self._save_cfg()
                    res = f"piorou ({p['antes_s']:.1f}s -> {m:.1f}s): aula desfeita"
                else:
                    res = f"aprovada ({p['antes_s']:.1f}s -> {m:.1f}s)"
                log(f"aula {p['id']}: {res}")
                append_jsonl(self.LESSONS_F, {"at": now_iso(), "tipo": "resultado", "id": p["id"], "resultado": res})
                self.st["aula_pendente"] = None
            return
        if (self.auto_aulas and self.tcfg["fase"] != "imitacao"
                and self.st["vidas_desde_aula"] >= int(self.c("neural_aula_a_cada", 30))):
            self.start_lesson()

    def summary(self):
        recent = self.lives[-30:]
        by = {}
        for f in FASES:
            xs = [l["alive_s"] for l in recent if l["fase"] == f]
            if xs:
                by[f] = {"vidas": len(xs), "mediana_s": round(_median(xs), 1)}
        return {
            "fase": self.tcfg["fase"], "versao_pesos": self.st["version"], "exemplos": self.st.get("amostras", 0),
            "por_fase_ultimas_30": by, "professor_mediana_s": round(self.teacher_median(), 1),
            "ultimas_vidas": [{k: l.get(k) for k in ("fase", "kind", "alive_s", "agree", "overrides", "reward", "progress")} for l in recent[-10:]],
            "treino": self.st.get("ultimo_treino"), "melhor": self.st.get("melhor"),
            "paradas_recentes": sum(1 for l in recent if l["kind"] == "parada"),
            "dono_como_professor": self.human_stats(),
        }

    def start_lesson(self, pedido=None, sync=False):
        with self.lock:
            if self.busy:
                return {"ok": False, "erro": "a Examinadora ja esta dando uma aula"}
            self.busy = True
            self.st["vidas_desde_aula"] = 0
        if sync:
            return self._lesson(pedido)
        threading.Thread(target=self._lesson, args=(pedido,), daemon=True).start()
        return {"ok": True, "aviso": "aula comecou"}

    def _lesson(self, pedido):
        try:
            resumo = self.summary()
            fase = self.tcfg["fase"]
            chaves = FASE_CHAVES.get(fase, FASE_CHAVES["reforco"])
            recentes = self._chaves_recentes() if not pedido else set()
            chaves = tuple(k for k in chaves if k not in recentes) or chaves
            atual = {k: self.tcfg[k] for k in chaves}
            sistema = ("Voce e a EXAMINADORA, professora de uma rede neural pequena que aprende a jogar um bullet hell (Evades). "
                       "Voce NAO joga e NAO controla o jogo: voce ajusta como a rede aprende. "
                       + FASE_EXPLICA.get(fase, "") + " "
                       "Leia as estatisticas e decida NO MAXIMO 2 mudancas, pequenas, SO nas chaves permitidas abaixo. Mexer em muitas coisas de uma vez "
                       "impede saber o que funcionou. Se nada precisa mudar, mande mudancas vazio (isso e uma boa resposta). "
                       + ("Nao mexa agora em " + ", ".join(sorted(recentes)) + ": mudaram nas ultimas aulas e ainda estao sendo avaliadas. " if recentes else "") +
                       "Atencao: r_morte e r_parada sao CASTIGOS (valor maior = ela evita mais morrer/ficar parada); r_avanco e r_sobreviver sao PREMIOS. "
                       "Sinais: morrendo muito perto de inimigos -> mais r_perigo/r_morte ou seguranca; parada muito -> mais r_avanco/r_parada; "
                       "erro/entropia instaveis -> menor taxa_aprendizado; sem progresso no reforco -> mais peso_imitacao ou exploracao. "
                       "Responda SO JSON: {\"analise\": \"...em portugues, curto\", \"mudancas\": {\"chave\": valor}}. "
                       "Chaves permitidas (min, max): " + json.dumps({k: [LIMITS[k][0], LIMITS[k][1], EXPLICA[k]] for k in chaves}, ensure_ascii=False))
            user = {"estatisticas": resumo, "configuracao_atual": atual}
            if pedido:
                user["pedido_do_dono"] = pedido
            msgs = [{"role": "system", "content": sistema}, {"role": "user", "content": json.dumps(user, ensure_ascii=False)}]
            if not self.ask:
                raise RuntimeError("Examinadora (Ollama) indisponivel")
            txt = self.ask(msgs)
            try:
                rep = json.loads(txt)
            except Exception:
                import re
                m = re.search(r"\{.*\}", txt or "", re.S)
                rep = json.loads(m.group(0)) if m else {}
            ch = {k: v for k, v in clamp_cfg(rep.get("mudancas") or {}).items() if k in chaves}
            ch = {k: limitar_passo(k, self.tcfg.get(k), v) for k, v in ch.items()}
            ch = dict(list({k: v for k, v in ch.items() if self.tcfg.get(k) != v}.items())[:MAX_MUDANCAS])
            with self.lock:
                antes = {k: self.tcfg[k] for k in ch}
                aid = len([1 for x in read_jsonl(self.LESSONS_F) if x.get("tipo") == "aula"]) + 1
                recent = [l["alive_s"] for l in self.lives if l["fase"] == self.tcfg["fase"]][-20:]
                if ch:
                    self.tcfg.update(ch); self._save_cfg()
                    self.st["aula_pendente"] = {"id": aid, "cfg_antes": antes, "antes_s": round(_median(recent), 2)}
                    self._save_state()
                item = {"at": now_iso(), "tipo": "aula", "id": aid, "fase": self.tcfg["fase"], "pedido": pedido,
                        "analise": str(rep.get("analise") or "")[:600], "mudancas": {k: [antes[k], ch[k]] for k in ch}}
                append_jsonl(self.LESSONS_F, item)
            log(f"aula {aid}: " + (", ".join(f"{k} {antes[k]}->{ch[k]}" for k in ch) or "sem mudancas") + " | " + item["analise"][:120])
            return {"ok": True, **item}
        except Exception as e:
            log(f"aula falhou: {e}")
            append_jsonl(self.LESSONS_F, {"at": now_iso(), "tipo": "erro", "erro": str(e)[:300]})
            return {"ok": False, "erro": str(e)}
        finally:
            self.busy = False

    def _chaves_recentes(self):
        """chaves mudadas nas 2 ultimas aulas: ficam paradas ate a avaliacao terminar"""
        aulas = [a for a in read_jsonl(self.LESSONS_F, last=200) if a.get("tipo") == "aula" and a.get("mudancas")][-2:]
        return {k for a in aulas for k in a["mudancas"]}

    # ---------- painel ----------
    def stats(self):
        with self.lock:
            fase = self.tcfg["fase"]
            cur = [l["alive_s"] for l in self.lives if l["fase"] == fase and l["kind"] == "morte"][-10:]
            par = [l for l in self.lives[-30:] if l["fase"] == fase]
            last = self.lives[-1] if self.lives else None
            return {
                "nome": self.nome, "aulas_auto": self.auto_aulas,
                "fase": fase, "fase_auto": self.st.get("fase_auto", True), "versao": self.st["version"], "epoch": self.st["epoch"],
                "vidas": len(self.lives), "amostras": self.st.get("amostras", 0),
                "mediana_10_s": round(_median(cur), 1), "professor_mediana_s": round(self.teacher_median(), 1),
                "concordancia": last.get("agree") if last else None,
                "paradas_30": sum(1 for l in par if l["kind"] == "parada"), "vidas_fase_30": len(par), "melhor": self.st.get("melhor"),
                "ultimo_treino": self.st.get("ultimo_treino"), "aula_ocupada": self.busy,
                "aula_pendente": self.st.get("aula_pendente"), "vidas_desde_aula": self.st.get("vidas_desde_aula", 0),
                "aula_a_cada": int(self.c("neural_aula_a_cada", 30)), "cfg": self.tcfg, "voce": self.human_stats(),
                "impacto": self.tabela_impacto(), "ensinando": bool(self.st.get("sessao_aberta")),
                "grafico": [{"s": l["alive_s"], "f": l["fase"]} for l in self.lives[-120:]],
                "aulas": [x for x in read_jsonl(self.LESSONS_F, last=40)][::-1][:15],
                "versoes": [int(f.stem[1:]) for f in sorted(self.VDIR.glob("v*.json"))][-30:],
            }
