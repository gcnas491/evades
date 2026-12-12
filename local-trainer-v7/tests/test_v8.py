"""v8: populacao de Jogadoras (cada uma com a sua pasta), selecao da melhor, campea e servidor por slot."""
import json, random, sys, tempfile, unittest
from pathlib import Path

PKG = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PKG / "examiner"))
import neural as nm
import populacao as pm

W = {"feat": "v7-108", "nin": 108, "nh": 64, "L1": {"nin": 1, "nout": 1, "W": [0.1], "b": [0]}}
NAMES = ("NDIR", "VDIR", "WEIGHTS", "STATE_F", "CFG_F", "LIVES_F", "LESSONS_F", "DEMOS_F", "HUMAN_F")

class Base(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        d = Path(self.td.name) / "neural"
        d.mkdir()
        self.old = {k: getattr(nm, k) for k in NAMES}
        self.oldp = {k: getattr(pm, k) for k in ("PDIR", "ROUNDS_F", "POP_F", "CHAMP_F", "ESCOLA_F")}
        nm.NDIR = d; nm.VDIR = d / "versoes"; nm.WEIGHTS = d / "atual.json"; nm.STATE_F = d / "estado.json"
        nm.CFG_F = d / "cfg.json"; nm.LIVES_F = d / "vidas.jsonl"; nm.LESSONS_F = d / "aulas.jsonl"
        nm.DEMOS_F = d / "demos_voce.jsonl"; nm.HUMAN_F = d / "vidas_voce.jsonl"
        pm.PDIR = d / "pop"; pm.ROUNDS_F = pm.PDIR / "rodadas.jsonl"; pm.POP_F = pm.PDIR / "populacao.json"; pm.CHAMP_F = d / "campea.json"
        pm.ESCOLA_F = pm.PDIR / "escola.jsonl"
        # J1 ja treinada (como a sua v7.3): pesos v1 e fase reforco
        j1 = nm.Neural({}, None)
        j1.save_weights({"epoch": 0, "weights": W, "stats": {"samples": 9000}})
        j1.set_phase("reforco", "teste", auto=False)
        self.cfg = {"jogadoras": 4, "pop_rodada_vidas": 3, "pop_bonus_area": 2.0, "pop_razao_troca": 0.85, "neural_versao_s": 0}

    def tearDown(self):
        for k, v in self.old.items():
            setattr(nm, k, v)
        for k, v in self.oldp.items():
            setattr(pm, k, v)
        self.td.cleanup()

    def pop(self, ask=None):
        return pm.Populacao(self.cfg, ask, rng=random.Random(1))

    def vida(self, P, i, s, area=0, cruzou=None):
        S = P.slots[i]
        nd = {"fase": S.tcfg["fase"], "agree": 0.9, "samples": 500, "epoch": S.st["epoch"], "area": area}
        if cruzou is not None:
            nd["cruzou"] = cruzou
        return P.record_life(i, nd, "morte", int(s * 1000))

class TestPopulacao(Base):
    def test_j1_mantem_tudo_e_as_outras_nascem_dela(self):
        P = self.pop()
        self.assertEqual(P.n, 4)
        self.assertEqual(P.slots[0].NDIR, nm.NDIR)                    # J1 = pasta de sempre
        self.assertEqual(P.slots[0].st["version"], 1)
        for i in (1, 2, 3):
            S = P.slots[i]
            self.assertNotEqual(S.NDIR, nm.NDIR)
            self.assertEqual(S.get()["weights"]["feat"], "v7-108")   # copiou os pesos da J1
            self.assertEqual(S.tcfg["fase"], "reforco")
            self.assertEqual(S.DEMOS_F, nm.DEMOS_F)                  # suas jogadas sao de todas
            dif = [k for k in pm.MUTAVEIS if S.tcfg.get(k) != P.slots[0].tcfg.get(k)]
            self.assertLessEqual(len(dif), 2)
        self.assertFalse(P.slots[0].auto_aulas)

    def test_reabrir_nao_semeia_de_novo(self):
        P = self.pop()
        cfg2 = dict(P.slots[2].tcfg)
        P2 = self.pop()
        self.assertEqual(P2.slots[2].tcfg, cfg2)

    def test_vidas_separadas(self):
        P = self.pop()
        self.vida(P, 1, 10)
        self.assertEqual(len(P.slots[1].lives), 1)
        self.assertEqual(len(P.slots[0].lives), 0)
        self.assertEqual(P.slots[1].lives[0]["area"], 0)

    def test_rodada_seleciona_e_pior_copia_a_melhor(self):
        P = self.pop()
        tempos = {0: 5, 1: 20, 2: 8, 3: 2}
        for _ in range(3):
            for i in range(4):
                self.assertIsNone(P.st.get("ultima"))
                self.vida(P, i, tempos[i], area=2 if i == 1 else 0)
        u = P.st["ultima"]
        self.assertIsNotNone(u)
        self.assertEqual(u["melhor"], "J2"); self.assertEqual(u["pior"], "J4")
        self.assertTrue(u["trocou"]); self.assertEqual(u["por"], "sorteio")
        self.assertGreaterEqual(len(u["mudancas"]), 1); self.assertLessEqual(len(u["mudancas"]), 2)
        self.assertEqual(P.st["campea"]["jogadora"], "J2")
        self.assertTrue(pm.CHAMP_F.exists())
        self.assertEqual(P.st["geracao"]["3"], P.st["geracao"]["1"] + 1)
        self.assertEqual(P.placar(0)["vidas"], 0)                    # rodada nova comeca do zero
        # a J4 recebe epoch novo: o navegador dela recarrega os pesos da J2
        self.assertGreater(P.slots[3].st["epoch"], 1)

    def test_pontos_area_conta(self):
        P = self.pop()
        for _ in range(3):
            self.vida(P, 0, 10, area=0)
            self.vida(P, 1, 9, area=3, cruzou=1)       # v8.1: conta a area ATRAVESSADA, nao onde ela esta
        self.assertGreater(P.placar(1)["pontos"], P.placar(0)["pontos"])

    def test_diferenca_pequena_ninguem_copiado(self):
        P = self.pop()
        for _ in range(3):
            for i in range(4):
                self.vida(P, i, 10 + i * 0.3)
        self.assertFalse(P.st["ultima"]["trocou"])

    def test_examinadora_escolhe_no_maximo_2_pequenas(self):
        import threading
        ask_calls = []
        def ask(msgs):
            ask_calls.append(msgs)
            return json.dumps({"analise": "a melhor castiga mais a morte", "mudancas": {"r_morte": 9.9, "entropia": 0.02, "gamma": 0.99, "lote": 200}})
        P = self.pop(ask)
        for _ in range(3):
            for i in range(4):
                self.vida(P, i, [5, 20, 8, 2][i])
        for t in threading.enumerate():
            if t is not threading.current_thread() and t.daemon:
                t.join(timeout=5)
        u = P.st["ultima"]
        self.assertEqual(u["por"], "examinadora")
        self.assertLessEqual(len(u["mudancas"]), 2)
        self.assertNotIn("lote", u["mudancas"])
        base = P.slots[1].tcfg["r_morte"]
        if "r_morte" in u["mudancas"]:
            self.assertLessEqual(u["mudancas"]["r_morte"], base + max(abs(base) * 0.5, 0.95) + 1e-6)
        self.assertEqual(len(ask_calls), 1)                          # UMA aula por rodada, nao uma por Jogadora

    def test_campea_so_joga(self):
        P = self.pop()
        for _ in range(3):
            for i in range(4):
                self.vida(P, i, [5, 20, 8, 2][i])
        c = P.campea_get()
        self.assertEqual(c["weights"]["feat"], "v7-108")
        self.assertEqual(c["cfg"]["exploracao"], 0.0)
        self.assertEqual(c["cfg"]["fase"], "reforco")

    def test_resumo_para_o_painel(self):
        P = self.pop()
        self.vida(P, 2, 7, area=1)
        r = P.resumo()
        self.assertEqual(len(r["jogadoras"]), 4)
        self.assertEqual(r["jogadoras"][2]["ultima_area"], 2)
        self.assertEqual(r["faltam"], 3)
        json.dumps(r)

    def test_mutar_respeita_limites(self):
        rng = random.Random(3)
        for _ in range(200):
            ch = pm.mutar(nm.DEFAULT_CFG, rng)
            self.assertLessEqual(len(ch), 2)
            for k, v in ch.items():
                lo, hi = nm.LIMITS[k]
                self.assertTrue(lo <= v <= hi, (k, v))

class TestArquivos(unittest.TestCase):
    def test_userscript_e_rede_v8(self):
        u = (PKG / "player" / "evades-ai-jogadora.user.js").read_text(encoding="utf-8")
        self.assertIn("POP_SLOT", u); self.assertIn("evades-pos", u); self.assertIn("PopView.endLife()", u)
        n = (PKG / "player" / "neural.js").read_text(encoding="utf-8")
        self.assertIn("CAMPEA", n); self.assertIn("demos_total", n)
        lab = (PKG / "examiner" / "lab.html").read_text(encoding="utf-8")
        self.assertIn("w=${i}", lab); self.assertIn("/painel", lab)

    def test_config_sem_olheiro(self):
        c = json.loads((PKG / "config.json").read_text(encoding="utf-8"))
        self.assertEqual(c.get("vision_model"), "")
        self.assertTrue(1 <= int(c.get("jogadoras")) <= 10)

if __name__ == "__main__":
    unittest.main()
