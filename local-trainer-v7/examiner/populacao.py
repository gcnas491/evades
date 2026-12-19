"""v8 / v8.1: varias IA JOGADORAS treinando ao mesmo tempo (populacao) e a selecao das melhores.

Cada Jogadora (J1..J10) joga um jogo SEPARADO no navegador, com a sua propria rede e os seus ajustes.
Nenhuma ve a outra: a vista com todas juntas no /lab e so para o dono.

v8.1 (o placar mede HABILIDADE, nao onde ela esta no mapa):
  pontos = mediana do tempo vivo (s) + `pop_bonus_area` x areas ATRAVESSADAS por vida, em media
  (antes era a area em que ela morreu; como ela renasce na mesma area, isso so crescia com o tempo)
  - a melhor da rodada vira a CAMPEA (pesos em data/neural/campea.json)
  - as piores (cerca de 1/4 da populacao) copiam as melhores, se fizeram menos que `pop_razao_troca`
    dos pontos delas, e testam ate 2 ajustes um pouco diferentes. A pior copia a campea com a ideia
    da Examinadora (Qwen); as outras copias recebem ajustes sorteados.
  - a Examinadora LEMBRA dos testes: cada teste vira "funcionou" ou "falhou" na rodada seguinte,
    e um teste que ja falhou nao e repetido.
  - a ESCOLA: os trechos das vidas que atravessaram pelo menos 1 area (de qualquer Jogadora) ficam
    guardados e todas revisam esses trechos (aprendem com o sucesso das outras sem ver o jogo delas).
J1 usa a pasta de sempre (data/neural): tudo que a rede ja aprendeu continua nela.

v8.2 (didatica nova: PROVA da Area 1 + REVANCHE no lugar da morte):
  - cada vida que comeca na Area 1 e uma PROVA (o mesmo teste para todas: e o objetivo de passar o
    Central Core inteiro sem morrer). So as provas contam no placar e no recorde.
  - depois de morrer, a Jogadora ganha `cur_revanches` vidas de TREINO no lugar onde morreu (treina
    exatamente o trecho que a matou) e depois volta para a Area 1 para uma prova nova.
    Antes ela renascia para sempre na area onde morreu e ficava presa morrendo em 2 s (100+ vidas).
  - a rodada fecha quando todas tiverem `pop_rodada_vidas` provas OU depois de `pop_rodada_max_min`
    minutos (ai so entram na selecao as que tem pelo menos `pop_rodada_min_vidas` provas). Antes uma
    Jogadora lenta (ou com a aba congelada) segurava a selecao por mais de um dia.
  - numero de Jogadoras muda com o laboratorio aberto (botoes - e + no /lab): quem sai guarda os
    pesos no disco e volta igual quando o numero aumenta de novo.
"""
import json, random, statistics, threading, time
from collections import deque
from pathlib import Path

from common import DATA_DIR, log, now_iso, append_jsonl, read_jsonl
import neural as nm

PDIR = DATA_DIR / "neural" / "pop"
ROUNDS_F = PDIR / "rodadas.jsonl"
POP_F = PDIR / "populacao.json"
CHAMP_F = DATA_DIR / "neural" / "campea.json"
ESCOLA_F = PDIR / "escola.jsonl"
MAX_JOGADORAS = 10
CORES = ["#ff5c7a", "#4ea1ff", "#5fd38d", "#ffb84e", "#c18bff", "#4ee6e6", "#f2e15b", "#ff8fd1", "#9be15d", "#b0b8c8"]
# o que a selecao pode variar entre as Jogadoras (a mecanica do treino, o peso das SUAS jogadas,
# o premio por area e a Escola ficam iguais para todas)
MUTAVEIS = ("taxa_aprendizado", "entropia", "exploracao", "temperatura", "gamma", "peso_imitacao",
            "r_avanco", "r_perigo", "r_morte", "r_parada", "seguranca")
# v8.3: premios e castigos ficam TRAVADOS por algumas rodadas (para saber se a melhora vem da rede ou da sorte)
PREMIOS = ("r_avanco", "r_perigo", "r_morte", "r_parada")
MAX_REPETICOES = 3   # v8.3: um teste (mesmos ajustes, mesma direcao) feito 3 vezes nao e feito de novo

def _median(xs):
    return statistics.median(xs) if xs else 0.0

def _read(path, default):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return default

def _write(path, obj):
    nm._write(Path(path), obj)

def _eh_prova(l):
    """v8.2: a vida comecou na Area 1 (area0 = 0). Vidas antigas sem area0 contam como prova."""
    a0 = l.get("area0")
    if l.get("prova") is not None:
        return bool(l.get("prova"))
    try:
        return a0 is None or int(a0) == 0
    except (TypeError, ValueError):
        return True

def _segundos_desde(iso):
    try:
        return time.time() - time.mktime(time.strptime(str(iso), "%Y-%m-%dT%H:%M:%S"))
    except Exception:
        return 0.0

def hosts_padrao(n):
    return [f"127.0.0.{i + 1}" for i in range(n)]

def assinatura(base, mud):
    """o 'jeito' de um teste: quais ajustes sobem e quais descem (para nao repetir o que ja falhou)"""
    out = []
    for k, v in sorted((mud or {}).items()):
        try:
            out.append(f"{k}{'+' if float(v) > float(base.get(k, nm.DEFAULT_CFG.get(k, 0))) else '-'}")
        except (TypeError, ValueError):
            out.append(k)
    return ",".join(out)

def mutar(cfg, rng=random, n=None, chaves=MUTAVEIS):
    """sorteia 1-2 mudancas pequenas (dentro dos limites da rede)"""
    chaves = list(chaves) or list(MUTAVEIS)
    n = min(len(chaves), n or rng.choice((1, 2)))
    out = {}
    for k in rng.sample(chaves, n):
        atual = float(cfg.get(k, nm.DEFAULT_CFG[k]))
        lo, hi = nm.LIMITS[k]
        if k == "taxa_aprendizado":
            novo = atual * rng.choice((0.5, 0.7, 1.4, 2.0))
        elif atual == 0:
            novo = lo + (hi - lo) * rng.uniform(0.05, 0.2)
        else:
            novo = atual * rng.uniform(0.7, 1.4)
        v = nm.limitar_passo(k, atual, min(hi, max(lo, novo)))
        if v != cfg.get(k):
            out[k] = v
    return out

class Populacao:
    def __init__(self, cfg, ask=None, rng=None):
        self.cfg = cfg
        self.ask = ask
        self.rng = rng or random.Random()
        self.n = max(1, min(MAX_JOGADORAS, int(cfg.get("jogadoras", 4) or 1)))
        self.lock = threading.RLock()
        self.busy = False
        PDIR.mkdir(parents=True, exist_ok=True)
        st = _read(POP_F, {})
        self.st = {"rodada": 0, "inicio": now_iso(), "desde": {}, "campea": None, "geracao": {}, "ultima": None,
                   "testes": [], "pendentes": [], "recorde": None, "escola_seq": 0, "escola_por": {}, **st}
        if not self.st.get("v83"):
            # v8.3: trava os premios a partir de agora por pop_trava_premios_rodadas rodadas
            self.st["v83"] = True
            self.st["trava_premios_ate"] = int(self.st.get("rodada", 0)) + int(cfg.get("pop_trava_premios_rodadas", 10))
        self.slots = []
        self._criar_slots(self.n)
        self._v84_limpar()
        # v8.1: a Escola (trechos das vidas que passaram de area)
        self.escola_lock = threading.Lock()
        self.escola_max = int(cfg.get("pop_escola_max", 30000))
        self.escola = deque(maxlen=self.escola_max)
        for it in read_jsonl(ESCOLA_F, last=self.escola_max):
            if isinstance(it, dict) and isinstance(it.get("x"), list):
                self.escola.append(it)
        if self.escola:
            self.st["escola_seq"] = max(int(self.st.get("escola_seq", 0)), int(self.escola[-1].get("seq", 0)))
        self._save()

    def _v84_limpar(self):
        """v8.4: vidas de horas (PC dormindo / aba parada) ficam marcadas e saem do placar; o recorde de
        pontos da campea que veio dessas rodadas volta para um valor de verdade."""
        for sl in self.slots:
            for l in sl.lives:
                if "pausa" not in l:
                    l["pausa"] = nm.vida_suspeita(l.get("alive_s", 0), l.get("cruzou"))
        if not self.st.get("v84"):
            self.st["v84"] = True
            c = self.st.get("campea") or {}
            lim = float(self.cfg.get("pop_pontos_suspeitos", 300))
            if c and float(c.get("recorde", 0) or 0) > lim:
                c["recorde"] = float(c.get("pontos", 0) or 0) if float(c.get("pontos", 0) or 0) <= lim else 0.0
                c["suspeita"] = float(c.get("pontos", 0) or 0) > lim or float(c.get("mediana_s", 0) or 0) > 120
                log("populacao v8.4: recorde da campea vinha de rodadas com o jogo parado; zerado (a proxima rodada escolhe de novo)")

    def _criar_slots(self, n):
        novas = []
        for i in range(len(self.slots), n):
            base = None if i == 0 else PDIR / f"j{i + 1}"
            if i > 0 and not (Path(base) / "estado.json").exists():
                novas.append(i)
            self.slots.append(nm.Neural(self.cfg, self.ask, base=base, nome=f"J{i + 1}", auto_aulas=False))
        self.n = len(self.slots)
        for i in novas:
            self._semear(i, novas)

    def resize(self, n):
        """v8.2: muda o numero de Jogadoras com o laboratorio aberto (os pesos de quem sai ficam no disco)."""
        n = max(1, min(MAX_JOGADORAS, int(n)))
        with self.lock:
            if n > len(self.slots):
                self._criar_slots(n)
            elif n < len(self.slots):
                for s in self.slots[n:]:
                    try:
                        with s.lock:
                            s._save_state()
                    except Exception:
                        pass
                self.slots = self.slots[:n]
                self.n = n
                for k in list(self.st.get("desde", {})):
                    if int(k) >= n:
                        self.st["desde"].pop(k, None)
            self.cfg["jogadoras"] = n
            self._save()
        log(f"populacao: agora sao {n} Jogadoras")
        return n

    def ativa(self, w):
        try:
            return 0 <= int(w) < self.n
        except (TypeError, ValueError):
            return False

    # ---------- persistencia ----------
    def _save(self):
        _write(POP_F, self.st)

    def slot(self, w):
        try:
            i = int(w)
        except (TypeError, ValueError):
            i = 0
        return self.slots[i] if 0 <= i < self.n else self.slots[0]

    def _copiar(self, de, para, cfg_novo, motivo):
        """a Jogadora `para` recebe os pesos de `de` e ajustes novos; o navegador dela recarrega sozinho (epoch muda)"""
        A, B = self.slots[de], self.slots[para]
        with A.lock, B.lock:
            w = _read(A.WEIGHTS, None) if A.WEIGHTS.exists() else None
            if w:
                _write(B.WEIGHTS, w)
            else:
                B.WEIGHTS.unlink(missing_ok=True)
            B.st["epoch"] = int(B.st.get("epoch", 0)) + 1
            B.st["amostras"] = max(int(B.st.get("amostras", 0)), int(A.st.get("amostras", 0)))
            B.st["fase_auto"] = A.st.get("fase_auto", True)
            B.st["aula_pendente"] = None
            B.st["melhor"] = None
            B.tcfg = {**A.tcfg, **cfg_novo}
            B._save_cfg(); B._save_state()
        g = self.st["geracao"]
        g[str(para)] = int(g.get(str(de), 0)) + 1
        # v8.1: [antes, depois] (o painel mostrava "undefined -> undefined")
        mud = {k: [A.tcfg.get(k), v] for k, v in (cfg_novo or {}).items()}
        append_jsonl(B.LESSONS_F, {"at": now_iso(), "tipo": "selecao", "de": A.nome, "mudancas": mud, "motivo": motivo})

    def _semear(self, i, novas=()):
        """primeira vez: a Jogadora nova nasce da campea (ou da J1) com ajustes um pouco diferentes"""
        c = self.st.get("campea") or {}
        de = c.get("slot") if isinstance(c.get("slot"), int) else 0
        if not (0 <= de < self.n) or de in novas or de == i:
            de = 0
        ch = mutar(self.slots[de].tcfg, self.rng, n=2)
        self._copiar(de, i, ch, f"nasceu da J{de + 1}")
        log(f"populacao: J{i + 1} nasceu da J{de + 1} com " + (", ".join(f"{k}={v}" for k, v in ch.items()) or "os mesmos ajustes"))

    # ---------- vidas e rodadas ----------
    def record_life(self, w, nd, kind, alive_ms, still_ms=0):
        if not self.ativa(w):                    # v8.2: Jogadora que saiu (numero diminuiu): ignora
            return None
        s = self.slot(w)
        life = s.record_life(nd, kind, alive_ms, still_ms)
        if life and isinstance(nd, dict) and not nd.get("humano"):
            life["prova"] = _eh_prova(life)
            with self.lock:
                d = self.st["desde"]
                k = str(self.slots.index(s))
                d[k] = int(d.get(k, 0)) + 1
                cz = life.get("cruzou")
                rec = self.st.get("recorde") or {}
                if life["prova"] and not life.get("pausa") and cz and cz > int(rec.get("areas", 0) or 0):
                    self.st["recorde"] = {"areas": cz, "jogadora": s.nome, "at": now_iso(), "alive_s": life.get("alive_s"),
                                          "de_area": (int(life["area0"]) + 1) if life.get("area0") is not None else None}
                    log(f"populacao: RECORDE {s.nome} atravessou {cz} areas seguidas sem morrer")
                self._save()
            self.check_round()
        return life

    def _vidas_rodada(self, i):
        s = self.slots[i]
        k = int(self.st["desde"].get(str(i), 0))     # vidas desta Jogadora desde o comeco da rodada
        return [l for l in (s.lives[-k:] if k else []) if l.get("fase") != "imitacao" and _eh_prova(l) and not l.get("pausa")]   # v8.4

    def placar(self, i):
        vs = self._vidas_rodada(i)
        alive = [l["alive_s"] for l in vs]
        areas = [int(l.get("area") or 0) + 1 for l in vs if l.get("area") is not None]
        cruz = [int(l["cruzou"]) for l in vs if l.get("cruzou") is not None]
        med = _median(alive)
        cz = sum(cruz) / len(cruz) if cruz else 0.0
        bonus = float(self.cfg.get("pop_bonus_area", 10.0))
        s = self.slots[i]
        k = int(self.st["desde"].get(str(i), 0))
        treinos = sum(1 for l in (s.lives[-k:] if k else []) if not _eh_prova(l))
        return {"vidas": len(vs), "treinos": max(0, treinos), "mediana_s": round(med, 2), "cruzou_media": round(cz, 2),
                "cruzou_max": max(cruz) if cruz else 0, "sem_morrer_1": sum(1 for c in cruz if c >= 1),
                "area_media": round(sum(areas) / len(areas), 2) if areas else 1.0, "area_max": max(areas) if areas else 1,
                "pontos": round(med + bonus * cz, 2) if vs else 0.0}

    def _minimo(self):
        return max(1, int(self.cfg.get("pop_rodada_min_vidas", 4)))

    def _tempo_rodada_s(self):
        return _segundos_desde(self.st.get("inicio"))

    def check_round(self, force=False):
        alvo = int(self.cfg.get("pop_rodada_vidas", 10))
        lim_s = float(self.cfg.get("pop_rodada_max_min", 20)) * 60
        with self.lock:
            if self.busy or self.n < 2:
                return None
            pl = [self.placar(i) for i in range(self.n)]
            cheia = min(p["vidas"] for p in pl) >= alvo
            # v8.2: o relogio fecha a rodada se pelo menos 2 Jogadoras tiverem o minimo de provas
            relogio = lim_s > 0 and self._tempo_rodada_s() >= lim_s and sum(1 for p in pl if p["vidas"] >= self._minimo()) >= 2
            if not force and not cheia and not relogio:
                return None
            self.busy = True
        if self.ask and self.cfg.get("pop_examinadora", True) and not force:
            threading.Thread(target=self._rodada, args=(pl,), daemon=True).start()
            return {"ok": True, "aviso": "selecao comecou"}
        return self._rodada(pl)

    def premios_travados(self):
        return int(self.st.get("rodada", 0)) < int(self.st.get("trava_premios_ate", 0) or 0)

    def chaves_livres(self):
        return [k for k in MUTAVEIS if not (self.premios_travados() and k in PREMIOS)]

    def _falhas(self):
        """v8.3: testes proibidos = todo teste que ja falhou + todo teste ja feito MAX_REPETICOES vezes"""
        todos = self.st.get("testes", []) + self.st.get("pendentes", [])
        cont = {}
        for t in todos:
            a = t.get("assinatura")
            if a:
                cont[a] = cont.get(a, 0) + 1
        falhou = {t["assinatura"] for t in self.st.get("testes", []) if t.get("assinatura") and t.get("resultado") == "falhou"}
        return falhou | {a for a, n in cont.items() if n >= MAX_REPETICOES}

    def _sorteio_novo(self, base):
        falhas = self._falhas()
        mud = {}
        for _ in range(40):
            mud = mutar(base, self.rng, chaves=self.chaves_livres())
            if mud and assinatura(base, mud) not in falhas:
                return mud
        return mud

    def _pedir_mudancas(self, best, tabela):
        """a Examinadora escolhe ate 2 mudancas para a copia da campea (None = sorteio)"""
        if not self.ask:
            return None, ""
        chaves = self.chaves_livres()
        hist = [{"rodada": t.get("rodada"), "teste": t.get("mudancas"), "resultado": t.get("resultado")}
                for t in self.st.get("testes", [])[-8:]]
        proibidos = sorted(self._falhas())
        sistema = ("Voce e a EXAMINADORA de uma populacao de redes neurais que aprendem um bullet hell (Evades). "
                   "O objetivo e atravessar o maximo de areas SEM MORRER. Pontos = mediana do tempo vivo + bonus x areas "
                   "atravessadas por vida. A campea sera copiada para o lugar da pior, e voce escolhe NO MAXIMO 2 mudancas "
                   "PEQUENAS nos ajustes dessa copia, para testar uma ideia nova. Compare a tabela: o que as melhores tem de "
                   "diferente das piores? r_morte e r_parada sao CASTIGOS, r_avanco e PREMIO. "
                   "Leia o historico: NUNCA repita um teste que 'falhou' (mesmos ajustes indo na mesma direcao). "
                   "Os 'testes_proibidos' (ajuste+ sobe, ajuste- desce) ja falharam ou ja foram feitos 3 vezes: escolha OUTRA ideia. "
                   + ("Premios e castigos (r_*) estao TRAVADOS nesta fase: mexa so nos ajustes de aprendizado. " if self.premios_travados() else "") +
                   "Responda SO JSON: {\"analise\": \"...em portugues, curto\", \"mudancas\": {\"chave\": valor}}. "
                   "Chaves permitidas (min, max): " + json.dumps({k: [nm.LIMITS[k][0], nm.LIMITS[k][1], nm.EXPLICA[k]] for k in chaves}, ensure_ascii=False))
        user = {"tabela": tabela, "ajustes_da_campea": {k: self.slots[best].tcfg.get(k) for k in chaves}, "historico_de_testes": hist,
                "testes_proibidos": proibidos}
        try:
            txt = self.ask([{"role": "system", "content": sistema}, {"role": "user", "content": json.dumps(user, ensure_ascii=False)}])
            try:
                rep = json.loads(txt)
            except Exception:
                import re
                m = re.search(r"\{.*\}", txt or "", re.S)
                rep = json.loads(m.group(0)) if m else {}
            base = self.slots[best].tcfg
            ch = {k: v for k, v in nm.clamp_cfg(rep.get("mudancas") or {}).items() if k in chaves}
            ch = {k: nm.limitar_passo(k, base.get(k), v) for k, v in ch.items()}
            ch = dict(list({k: v for k, v in ch.items() if base.get(k) != v}.items())[:nm.MAX_MUDANCAS])
            if ch and assinatura(base, ch) in self._falhas():
                log(f"populacao: a Examinadora sugeriu um teste proibido ({assinatura(base, ch)}); vai sorteado")
                return None, str(rep.get("analise") or "")[:300] + " [repetia um teste que ja falhou ou ja foi feito 3 vezes: trocado por sorteio]"
            return (ch or None), str(rep.get("analise") or "")[:400]
        except Exception as e:
            log(f"populacao: Examinadora nao respondeu ({e}); a mudanca vai ser sorteada")
            return None, ""

    def _avaliar_testes(self, pl):
        """os testes da rodada passada: a copia chegou perto de quem ela copiou?"""
        rest = []
        for t in self.st.get("pendentes", []):
            para, de = t.get("para"), t.get("de")
            if not (isinstance(para, int) and isinstance(de, int) and para < self.n and de < self.n):
                continue
            a, b = pl[para]["pontos"], pl[de]["pontos"]
            t = {**t, "pontos_copia": a, "pontos_origem": b, "resultado": "funcionou" if a >= 0.95 * b else "falhou"}
            rest.append(t)
        self.st["testes"] = (self.st.get("testes", []) + rest)[-200:]
        self.st["pendentes"] = []
        return rest

    def _rodada(self, pl):
        try:
            mn = self._minimo()
            validas = [i for i in range(self.n) if pl[i]["vidas"] >= mn] or list(range(self.n))
            fora = [i for i in range(self.n) if i not in validas]
            ordem = sorted(validas, key=lambda i: pl[i]["pontos"], reverse=True)
            best, worst = ordem[0], ordem[-1]
            avaliados = self._avaliar_testes(pl)
            tabela = [{"jogadora": f"J{i + 1}", **pl[i], "ajustes": {k: self.slots[i].tcfg.get(k) for k in MUTAVEIS}} for i in ordem]
            razao = float(self.cfg.get("pop_razao_troca", 0.85))
            k = max(1, min(len(ordem) // 2, int(round(len(ordem) * float(self.cfg.get("pop_fracao_troca", 0.25))))))
            topo, fundo = ordem[:k], ordem[::-1][:k]
            copias, analise = [], ""
            for j, (para, de) in enumerate(zip(fundo, topo)):
                if para == de or para in topo or not (pl[de]["pontos"] > 0 and pl[para]["pontos"] < pl[de]["pontos"] * razao):
                    continue
                base = self.slots[de].tcfg
                mud, por = None, "sorteio"
                if j == 0:
                    mud, analise = self._pedir_mudancas(de, tabela)
                    por = "examinadora" if mud else "sorteio"
                if not mud:
                    mud = self._sorteio_novo(base)
                self.st.setdefault("pendentes", []).append({"rodada": self.st["rodada"] + 1, "para": para, "de": de,
                                                            "mudancas": mud, "assinatura": assinatura(base, mud), "por": por})
                self._copiar(de, para, mud, f"rodada {self.st['rodada'] + 1}: J{para + 1} fez {pl[para]['pontos']} pontos, J{de + 1} fez {pl[de]['pontos']}")
                copias.append({"para": f"J{para + 1}", "de": f"J{de + 1}", "mudancas": mud, "por": por})
            trocou = bool(copias)
            with self.lock:
                self.st["rodada"] = int(self.st.get("rodada", 0)) + 1
                B = self.slots[best]
                w = _read(B.WEIGHTS, None) if B.WEIGHTS.exists() else None
                ant = self.st.get("campea") or {}
                if w:
                    _write(CHAMP_F, w)
                self.st["campea"] = {"jogadora": f"J{best + 1}", "slot": best, "pontos": pl[best]["pontos"],
                                     "mediana_s": pl[best]["mediana_s"], "area_media": pl[best]["area_media"],
                                     "cruzou_media": pl[best]["cruzou_media"], "cruzou_max": pl[best]["cruzou_max"],
                                     "rodada": self.st["rodada"], "at": now_iso(), "cfg": dict(B.tcfg),
                                     "recorde": max(float(ant.get("recorde", 0) or 0), pl[best]["pontos"])}
                c0 = copias[0] if copias else {}
                item = {"at": now_iso(), "rodada": self.st["rodada"], "placar": {f"J{i + 1}": pl[i] for i in range(self.n)},
                        "melhor": f"J{best + 1}", "pior": f"J{worst + 1}", "trocou": trocou, "copias": copias,
                        "fora": [f"J{i + 1}" for i in fora],
                        "mudancas": c0.get("mudancas", {}), "por": c0.get("por", ""), "analise": analise,
                        "testes": [{"para": f"J{t['para'] + 1}", "mudancas": t.get("mudancas"), "resultado": t["resultado"]} for t in avaliados]}
                append_jsonl(ROUNDS_F, item)
                self.st["ultima"] = item
                self.st["inicio"] = now_iso()
                self.st["desde"] = {}
                self._save()
            msg = (f"populacao: rodada {item['rodada']}: campea J{best + 1} ({pl[best]['pontos']} pontos, "
                   f"{pl[best]['cruzou_media']} areas por vida)"
                   + ("; " + "; ".join(f"{c['para']} copiou a {c['de']} com " + ", ".join(f"{k}={v}" for k, v in c["mudancas"].items()) + f" ({c['por']})" for c in copias)
                      if trocou else "; ninguem copiado (diferenca pequena)"))
            log(msg)
            return {"ok": True, **item}
        except Exception as e:
            log(f"populacao: erro na rodada: {e}")
            return {"ok": False, "erro": str(e)}
        finally:
            self.busy = False

    # ---------- a Escola (v8.1) ----------
    def add_escola(self, w, data):
        """trechos de uma vida que atravessou pelo menos 1 area (cortado antes da morte pelo navegador)"""
        if not self.ativa(w):
            return {"ok": False, "erro": "Jogadora desligada"}
        s = self.slot(w)
        try:
            cruzou = int((data or {}).get("cruzou") or 0)
        except (TypeError, ValueError):
            cruzou = 0
        if cruzou < 1 or (data or {}).get("feat") != nm.FEAT:
            return {"ok": False, "erro": "so entram vidas que atravessaram uma area"}
        good = []
        for it in ((data or {}).get("samples") or [])[:4000]:
            x, t = it.get("x"), it.get("t")
            if isinstance(x, list) and len(x) == nm.NIN and isinstance(t, int) and 0 <= t < 9:
                good.append((x, t))
        if not good:
            return {"ok": False, "erro": "sem exemplos"}
        with self.escola_lock:
            seq = int(self.st.get("escola_seq", 0))
            linhas = []
            for x, t in good:
                seq += 1
                it = {"seq": seq, "x": x, "t": t, "j": s.nome, "c": cruzou}
                self.escola.append(it)
                linhas.append(json.dumps(it, separators=(",", ":")))
            try:
                with open(ESCOLA_F, "a", encoding="utf-8") as f:
                    f.write("\n".join(linhas) + "\n")
                if ESCOLA_F.stat().st_size > 400_000_000 // 4:     # ~100 MB: guarda so o que esta na memoria
                    nm._write_text(ESCOLA_F, "\n".join(json.dumps(i, separators=(",", ":")) for i in self.escola) + "\n")
            except OSError as e:
                log(f"escola: nao consegui gravar ({e})")
            with self.lock:
                self.st["escola_seq"] = seq
                por = self.st.setdefault("escola_por", {})
                por[s.nome] = int(por.get(s.nome, 0)) + len(good)
        return {"ok": True, "recebidos": len(good), "seq": seq, "total": len(self.escola)}

    def get_escola(self, since=0, limit=6000):
        with self.escola_lock:
            seq = int(self.st.get("escola_seq", 0))
            if since > seq:                  # o servidor foi reiniciado com outro arquivo: manda do comeco
                since = 0
            xs = [i for i in self.escola if int(i.get("seq", 0)) > since]
        xs = xs[-limit:]
        return {"feat": nm.FEAT, "seq": seq, "total": len(self.escola), "samples": [{"x": i["x"], "t": i["t"]} for i in xs]}

    # ---------- campea (a IA final para o Tampermonkey) ----------
    def campea_get(self):
        w = _read(CHAMP_F, None) if CHAMP_F.exists() else None
        c = self.st.get("campea") or {}
        cfg = {**self.slots[0].tcfg, **(c.get("cfg") or {})}
        cfg.update({"fase": "reforco", "exploracao": 0.0, "temperatura": 0.3, "taxa_aprendizado": 0.00005,
                    "taxa_humano": 0.0001, "seguranca": 0.0})
        return {"epoch": 0, "version": c.get("rodada", 0), "cfg": cfg, "cfg_version": c.get("rodada", 0), "weights": w, "campea": True}

    # ---------- painel ----------
    def resumo(self):
        alvo = int(self.cfg.get("pop_rodada_vidas", 10))
        js = []
        lider = None
        pls = [self.placar(i) for i in range(self.n)]
        if any(p["vidas"] for p in pls):
            lider = max(range(self.n), key=lambda i: pls[i]["pontos"])
        base = self.slots[0].tcfg
        por = self.st.get("escola_por", {})
        for i, s in enumerate(self.slots):
            t = s.st.get("ultimo_treino") or {}
            last = s.lives[-1] if s.lives else None
            cz = [int(l["cruzou"]) for l in s.lives if l.get("cruzou") is not None and _eh_prova(l)]
            js.append({"slot": i, "nome": s.nome, "cor": CORES[i % len(CORES)], "fase": s.tcfg["fase"], "versao": s.st["version"],
                       "epoch": s.st["epoch"], "geracao": int(self.st["geracao"].get(str(i), 0)), "rodada": pls[i],
                       "lider": i == lider, "vidas_total": len(s.lives),
                       "mediana_10_s": round(_median([l["alive_s"] for l in s.lives if l["kind"] == "morte"][-10:]), 1),
                       "ultima_area": (int(last.get("area")) + 1) if last and last.get("area") is not None else None,
                       "recorde_areas": max(cz) if cz else 0, "cruzou_10": round(sum(cz[-10:]) / len(cz[-10:]), 2) if cz else 0,
                       "treinos": t.get("updates"), "exemplos": s.st.get("amostras", 0),
                       "humanos_nav": s.nav_humanos, "escola_deu": int(por.get(s.nome, 0)),
                       "diferente": {k: s.tcfg.get(k) for k in MUTAVEIS if s.tcfg.get(k) != base.get(k)} if i else {},
                       "cfg": {k: s.tcfg.get(k) for k in MUTAVEIS},
                       "grafico": [{"s": l["alive_s"], "f": l["fase"], "c": l.get("cruzou")} for l in s.lives[-120:]]})
        return {"jogadoras": js, "n": self.n, "rodada": self.st.get("rodada", 0), "alvo": alvo, "selecionando": self.busy,
                "faltam": max(0, alvo - min(p["vidas"] for p in pls)) if pls else alvo,
                "max_jogadoras": MAX_JOGADORAS, "minimo": self._minimo(), "revanches": int(self.cfg.get("cur_revanches", 2)),
                "tempo_rodada_s": round(self._tempo_rodada_s()), "limite_rodada_s": round(float(self.cfg.get("pop_rodada_max_min", 20)) * 60),
                "campea": self.st.get("campea"), "ultima": self.st.get("ultima"), "recorde": self.st.get("recorde"),
                "escola": {"total": len(self.escola), "seq": int(self.st.get("escola_seq", 0)), "por": por},
                "testes": self.st.get("testes", [])[-10:][::-1], "bonus_area": float(self.cfg.get("pop_bonus_area", 10.0)),
                "premios_travados": self.premios_travados(), "trava_premios_ate": int(self.st.get("trava_premios_ate", 0) or 0),
                "testes_proibidos": len(self._falhas()),
                "demos_total": self.slots[0].demos_total(),
                "rodadas": read_jsonl(ROUNDS_F, last=30)[::-1], "cores": CORES[:self.n]}
