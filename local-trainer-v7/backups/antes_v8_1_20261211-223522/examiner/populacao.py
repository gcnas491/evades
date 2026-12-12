"""v8: varias IA JOGADORAS treinando ao mesmo tempo (populacao) e a selecao da melhor.

Cada Jogadora (J1..J4) joga um jogo SEPARADO no navegador, com a sua propria rede e os seus ajustes.
Nenhuma ve a outra: a vista com as 4 juntas no /lab e so para o dono.

A cada RODADA (todas com pelo menos `pop_rodada_vidas` vidas desde a ultima):
  pontos = mediana do tempo vivo (s) + `pop_bonus_area` x area media alcancada
  - a melhor da rodada vira a CAMPEA (pesos em data/neural/campea.json)
  - a pior, se fez menos que `pop_razao_troca` dos pontos da melhor, COPIA os pesos da melhor
    e recebe ajustes um pouco diferentes (no maximo 2 mudancas pequenas). A Examinadora (Qwen) escolhe
    essas mudancas lendo a tabela das 4; sem Ollama, a mudanca e sorteada.
J1 usa a pasta de sempre (data/neural): tudo que a rede ja aprendeu continua nela.
"""
import json, random, statistics, threading, time
from pathlib import Path

from common import DATA_DIR, log, now_iso, append_jsonl, read_jsonl
import neural as nm

PDIR = DATA_DIR / "neural" / "pop"
ROUNDS_F = PDIR / "rodadas.jsonl"
POP_F = PDIR / "populacao.json"
CHAMP_F = DATA_DIR / "neural" / "campea.json"
CORES = ["#ff5c7a", "#4ea1ff", "#5fd38d", "#ffb84e", "#c18bff", "#4ee6e6"]
# o que a selecao pode variar entre as Jogadoras (a mecanica do treino e o peso das SUAS jogadas ficam iguais)
MUTAVEIS = ("taxa_aprendizado", "entropia", "exploracao", "temperatura", "gamma", "peso_imitacao",
            "r_avanco", "r_perigo", "r_morte", "r_parada", "seguranca")

def _median(xs):
    return statistics.median(xs) if xs else 0.0

def _read(path, default):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return default

def _write(path, obj):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)

def mutar(cfg, rng=random, n=None):
    """sorteia 1-2 mudancas pequenas (dentro dos limites da rede)"""
    n = n or rng.choice((1, 2))
    out = {}
    for k in rng.sample(MUTAVEIS, n):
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
        self.n = max(1, min(6, int(cfg.get("jogadoras", 4) or 1)))
        self.lock = threading.RLock()
        self.busy = False
        PDIR.mkdir(parents=True, exist_ok=True)
        st = _read(POP_F, {})
        self.st = {"rodada": 0, "inicio": now_iso(), "desde": {}, "campea": None, "geracao": {}, "ultima": None, **st}
        self.slots = []
        for i in range(self.n):
            base = None if i == 0 else PDIR / f"j{i + 1}"
            nova = i > 0 and not (Path(base) / "estado.json").exists()
            s = nm.Neural(cfg, ask, base=base, nome=f"J{i + 1}", auto_aulas=False)
            self.slots.append(s)
            if nova:
                self._semear(i)
        self._save()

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
        append_jsonl(B.LESSONS_F, {"at": now_iso(), "tipo": "selecao", "de": A.nome, "mudancas": cfg_novo, "motivo": motivo})

    def _semear(self, i):
        """primeira vez: a Jogadora nova nasce da J1 (o que ela ja aprendeu) com ajustes um pouco diferentes"""
        ch = mutar(self.slots[0].tcfg, self.rng, n=2)
        self._copiar(0, i, ch, "nasceu da J1")
        log(f"populacao: J{i + 1} nasceu da J1 com " + (", ".join(f"{k}={v}" for k, v in ch.items()) or "os mesmos ajustes"))

    # ---------- vidas e rodadas ----------
    def record_life(self, w, nd, kind, alive_ms, still_ms=0):
        s = self.slot(w)
        life = s.record_life(nd, kind, alive_ms, still_ms)
        if life and isinstance(nd, dict) and not nd.get("humano"):
            with self.lock:
                d = self.st["desde"]
                k = str(self.slots.index(s))
                d[k] = int(d.get(k, 0)) + 1
                self._save()
            self.check_round()
        return life

    def _vidas_rodada(self, i):
        s = self.slots[i]
        k = int(self.st["desde"].get(str(i), 0))     # vidas desta Jogadora desde o comeco da rodada
        return [l for l in (s.lives[-k:] if k else []) if l.get("fase") != "imitacao"]

    def placar(self, i):
        vs = self._vidas_rodada(i)
        alive = [l["alive_s"] for l in vs]
        areas = [int(l.get("area") or 0) + 1 for l in vs if l.get("area") is not None]
        med = _median(alive)
        area = sum(areas) / len(areas) if areas else 1.0
        bonus = float(self.cfg.get("pop_bonus_area", 2.0))
        return {"vidas": len(vs), "mediana_s": round(med, 2), "area_media": round(area, 2),
                "area_max": max(areas) if areas else 1, "pontos": round(med + bonus * (area - 1), 2) if vs else 0.0}

    def check_round(self, force=False):
        alvo = int(self.cfg.get("pop_rodada_vidas", 20))
        with self.lock:
            if self.busy or self.n < 2:
                return None
            pl = [self.placar(i) for i in range(self.n)]
            if not force and min(p["vidas"] for p in pl) < alvo:
                return None
            self.busy = True
        if self.ask and self.cfg.get("pop_examinadora", True) and not force:
            threading.Thread(target=self._rodada, args=(pl,), daemon=True).start()
            return {"ok": True, "aviso": "selecao comecou"}
        return self._rodada(pl)

    def _pedir_mudancas(self, best, tabela):
        """a Examinadora escolhe ate 2 mudancas para a copia da melhor (None = sorteio)"""
        if not self.ask:
            return None, ""
        chaves = [k for k in MUTAVEIS]
        sistema = ("Voce e a EXAMINADORA de uma populacao de redes neurais que aprendem um bullet hell (Evades). "
                   "Varias Jogadoras treinam ao mesmo tempo, cada uma com ajustes diferentes. A melhor da rodada sera copiada "
                   "para o lugar da pior, e voce escolhe NO MAXIMO 2 mudancas PEQUENAS nos ajustes dessa copia, "
                   "para testar uma ideia nova. Compare a tabela: o que as melhores tem de diferente das piores? "
                   "r_morte e r_parada sao CASTIGOS, r_avanco e PREMIO. Responda SO JSON: "
                   "{\"analise\": \"...em portugues, curto\", \"mudancas\": {\"chave\": valor}}. "
                   "Chaves permitidas (min, max): " + json.dumps({k: [nm.LIMITS[k][0], nm.LIMITS[k][1], nm.EXPLICA[k]] for k in chaves}, ensure_ascii=False))
        user = {"tabela": tabela, "ajustes_da_melhor": {k: self.slots[best].tcfg.get(k) for k in chaves}}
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
            return (ch or None), str(rep.get("analise") or "")[:400]
        except Exception as e:
            log(f"populacao: Examinadora nao respondeu ({e}); a mudanca vai ser sorteada")
            return None, ""

    def _rodada(self, pl):
        try:
            ordem = sorted(range(self.n), key=lambda i: pl[i]["pontos"], reverse=True)
            best, worst = ordem[0], ordem[-1]
            tabela = [{"jogadora": f"J{i + 1}", **pl[i], "ajustes": {k: self.slots[i].tcfg.get(k) for k in MUTAVEIS}} for i in ordem]
            razao = float(self.cfg.get("pop_razao_troca", 0.85))
            trocou, mud, analise, por = False, {}, "", ""
            if pl[best]["pontos"] > 0 and pl[worst]["pontos"] < pl[best]["pontos"] * razao and best != worst:
                mud, analise = self._pedir_mudancas(best, tabela)
                por = "examinadora" if mud else "sorteio"
                if not mud:
                    mud = mutar(self.slots[best].tcfg, self.rng)
                self._copiar(best, worst, mud, f"rodada {self.st['rodada'] + 1}: J{worst + 1} fez {pl[worst]['pontos']} pontos, J{best + 1} fez {pl[best]['pontos']}")
                trocou = True
            with self.lock:
                self.st["rodada"] = int(self.st.get("rodada", 0)) + 1
                B = self.slots[best]
                w = _read(B.WEIGHTS, None) if B.WEIGHTS.exists() else None
                ant = self.st.get("campea") or {}
                if w:
                    _write(CHAMP_F, w)
                self.st["campea"] = {"jogadora": f"J{best + 1}", "slot": best, "pontos": pl[best]["pontos"],
                                     "mediana_s": pl[best]["mediana_s"], "area_media": pl[best]["area_media"],
                                     "rodada": self.st["rodada"], "at": now_iso(), "cfg": dict(B.tcfg),
                                     "recorde": max(float(ant.get("recorde", 0) or 0), pl[best]["pontos"])}
                item = {"at": now_iso(), "rodada": self.st["rodada"], "placar": {f"J{i + 1}": pl[i] for i in range(self.n)},
                        "melhor": f"J{best + 1}", "pior": f"J{worst + 1}", "trocou": trocou, "mudancas": mud, "por": por, "analise": analise}
                append_jsonl(ROUNDS_F, item)
                self.st["ultima"] = item
                self.st["inicio"] = now_iso()
                self.st["desde"] = {}
                self._save()
            msg = (f"populacao: rodada {item['rodada']}: campea J{best + 1} ({pl[best]['pontos']} pontos)"
                   + (f"; J{worst + 1} copiou a J{best + 1} com " + ", ".join(f"{k}={v}" for k, v in mud.items()) + f" ({por})" if trocou
                      else "; ninguem copiado (diferenca pequena)"))
            log(msg)
            return {"ok": True, **item}
        except Exception as e:
            log(f"populacao: erro na rodada: {e}")
            return {"ok": False, "erro": str(e)}
        finally:
            self.busy = False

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
        alvo = int(self.cfg.get("pop_rodada_vidas", 20))
        js = []
        lider = None
        pls = [self.placar(i) for i in range(self.n)]
        if any(p["vidas"] for p in pls):
            lider = max(range(self.n), key=lambda i: pls[i]["pontos"])
        base = self.slots[0].tcfg
        for i, s in enumerate(self.slots):
            t = s.st.get("ultimo_treino") or {}
            last = s.lives[-1] if s.lives else None
            js.append({"slot": i, "nome": s.nome, "cor": CORES[i % len(CORES)], "fase": s.tcfg["fase"], "versao": s.st["version"],
                       "epoch": s.st["epoch"], "geracao": int(self.st["geracao"].get(str(i), 0)), "rodada": pls[i],
                       "lider": i == lider, "vidas_total": len(s.lives),
                       "mediana_10_s": round(_median([l["alive_s"] for l in s.lives if l["kind"] == "morte"][-10:]), 1),
                       "ultima_area": (int(last.get("area")) + 1) if last and last.get("area") is not None else None,
                       "treinos": t.get("updates"), "exemplos": s.st.get("amostras", 0),
                       "diferente": {k: s.tcfg.get(k) for k in MUTAVEIS if s.tcfg.get(k) != base.get(k)} if i else {},
                       "cfg": {k: s.tcfg.get(k) for k in MUTAVEIS},
                       "grafico": [{"s": l["alive_s"], "f": l["fase"]} for l in s.lives[-120:]]})
        return {"jogadoras": js, "n": self.n, "rodada": self.st.get("rodada", 0), "alvo": alvo, "selecionando": self.busy,
                "faltam": max(0, alvo - min(p["vidas"] for p in pls)) if pls else alvo,
                "campea": self.st.get("campea"), "ultima": self.st.get("ultima"),
                "rodadas": read_jsonl(ROUNDS_F, last=30)[::-1], "cores": CORES[:self.n]}
