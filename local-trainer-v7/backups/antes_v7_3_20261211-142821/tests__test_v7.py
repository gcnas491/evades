"""v7: cerebro neural - pesos, fases automaticas, aulas da Examinadora, rollback e ligacao com o servidor."""
import json, subprocess, sys, tempfile, unittest
from pathlib import Path

PKG = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PKG / "examiner"))
import neural as nm

W = {"feat": "v7-108", "nin": 108, "nh": 64, "L1": {"nin": 1, "nout": 1, "W": [0.1], "b": [0]}}

class Base(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        d = Path(self.td.name)
        self.old = {k: getattr(nm, k) for k in ("NDIR", "VDIR", "WEIGHTS", "STATE_F", "CFG_F", "LIVES_F", "LESSONS_F", "DEMOS_F", "HUMAN_F")}
        nm.NDIR = d; nm.VDIR = d / "versoes"; nm.WEIGHTS = d / "atual.json"; nm.STATE_F = d / "estado.json"
        nm.CFG_F = d / "cfg.json"; nm.LIVES_F = d / "vidas.jsonl"; nm.LESSONS_F = d / "aulas.jsonl"
        nm.DEMOS_F = d / "demos_voce.jsonl"; nm.HUMAN_F = d / "vidas_voce.jsonl"
        self.cfg = {"neural_min_amostras": 100, "neural_conc_dagger": 0.8, "neural_vidas_dagger": 3, "neural_razao_reforco": 0.8,
                    "neural_aula_a_cada": 4, "neural_aula_avaliar": 3, "neural_versao_s": 0}
        self.respostas = []
        self.n = nm.Neural(self.cfg, self.ask)

    def ask(self, msgs):
        self.msgs = msgs
        return json.dumps(self.respostas.pop(0))

    def tearDown(self):
        for k, v in self.old.items():
            setattr(nm, k, v)
        self.td.cleanup()

    def vida(self, s, fase=None, agree=0.9, samples=500, kind="morte"):
        return self.n.record_life({"fase": fase or self.n.tcfg["fase"], "agree": agree, "samples": samples, "epoch": self.n.st["epoch"]}, kind, int(s * 1000))

class TestPesos(Base):
    def test_salva_versiona_e_recusa_epoch_velho(self):
        r = self.n.save_weights({"epoch": 0, "weights": W, "stats": {"samples": 50}})
        self.assertTrue(r["ok"]); self.assertEqual(r["version"], 1)
        self.assertEqual(self.n.get()["weights"]["feat"], "v7-108")
        self.assertFalse(self.n.save_weights({"epoch": 7, "weights": W})["ok"])
        self.assertFalse(self.n.save_weights({"epoch": 0, "weights": {"x": 1}})["ok"])

    def test_sem_dados_da_rede_nao_conta(self):
        self.assertIsNone(self.n.record_life(None, "morte", 5000))
        self.assertEqual(self.n.stats()["vidas"], 0)

    def test_parada_desconta_tempo_parado(self):
        l = self.n.record_life({"fase": "imitacao", "epoch": 0}, "parada", 20000, 15000)
        self.assertEqual(l["alive_s"], 5.0)

class TestFases(Base):
    def test_imitacao_para_dagger_para_reforco(self):
        for s in (10, 12, 11):
            self.vida(s)
        self.assertEqual(self.n.tcfg["fase"], "dagger")
        for s in [9] * 9:
            self.vida(s)
        self.vida(0, kind="parada")             # parada nao conta para a referencia
        self.assertEqual(self.n.tcfg["fase"], "dagger")
        self.vida(9)
        self.assertEqual(self.n.tcfg["fase"], "reforco")
        self.vida(0, fase="imitacao", kind="parada")
        self.assertEqual(self.n.teacher_median(), 11)

    def test_concordancia_baixa_fica_na_imitacao(self):
        for s in (10, 12, 11, 9):
            self.vida(s, agree=0.4)
        self.assertEqual(self.n.tcfg["fase"], "imitacao")

    def test_manual_trava(self):
        self.n.set_phase("reforco", auto=False)
        self.assertFalse(self.n.st["fase_auto"])
        self.assertEqual(self.n.sync()["cfg"]["fase"], "reforco")

class TestAulas(Base):
    def test_aula_aplica_dentro_dos_limites_e_desfaz_se_piorar(self):
        self.n.set_phase("reforco", auto=False)
        for s in (10, 10, 10):
            self.vida(s)
        self.respostas = [{"analise": "morre perto de inimigos", "mudancas": {"r_perigo": 9, "taxa_aprendizado": 0.0005, "inventada": 1}}]
        r = self.n.start_lesson("mais cuidado", sync=True)
        self.assertTrue(r["ok"])
        self.assertEqual(self.n.tcfg["r_perigo"], 0.5)          # limitado ao maximo
        self.assertNotIn("inventada", self.n.tcfg)
        self.assertIn("mais cuidado", self.msgs[1]["content"])
        for s in (2, 2, 2):
            self.vida(s)
        self.assertEqual(self.n.tcfg["r_perigo"], 0.05)         # piorou: desfeita
        self.assertIsNone(self.n.st["aula_pendente"])

    def test_aula_na_imitacao_so_mexe_no_que_vale_nela(self):
        self.respostas = [{"analise": "x", "mudancas": {"entropia": 0.03, "r_sobreviver": 0.0, "r_avanco": 0.2, "taxa_aprendizado": 0.002}}]
        r = self.n.start_lesson("anda mais", sync=True)
        self.assertTrue(r["ok"])
        self.assertEqual(r["mudancas"], {"taxa_aprendizado": [0.001, 0.002]})
        self.assertEqual(self.n.tcfg["entropia"], 0.01)
        self.assertIn("IMITACAO", self.msgs[0]["content"])
        self.assertNotIn("r_avanco", self.msgs[0]["content"].split("Chaves permitidas")[1])

    def test_valor_fora_do_limite_volta_ao_padrao(self):
        nm._write(nm.CFG_F, {"version": 3, "cfg": {**nm.DEFAULT_CFG, "r_sobreviver": 0.0, "r_avanco": 0.2}})
        n = nm.Neural(self.cfg, self.ask)
        self.assertEqual(n.tcfg["r_sobreviver"], 0.01)
        self.assertEqual(n.tcfg["r_avanco"], 0.2)

    def test_aula_automatica_a_cada_n_vidas(self):
        self.n.set_phase("dagger", auto=False)
        self.n.ask = None
        for s in range(4):
            self.vida(5)
        import time; time.sleep(0.3)
        self.assertTrue(any(x.get("tipo") == "erro" for x in nm.read_jsonl(nm.LESSONS_F)))

class TestRollback(Base):
    def test_melhor_e_rollback(self):
        self.n.set_phase("dagger", auto=False)
        self.n.save_weights({"epoch": 0, "weights": W})
        for s in (20, 20, 20, 20, 20):
            self.vida(s)
        self.assertEqual(self.n.st["melhor"]["version"], 1)
        self.n.save_weights({"epoch": 0, "weights": {**W, "marca": 2}})
        v = self.n.rollback()
        self.assertEqual(v, 1); self.assertEqual(self.n.st["epoch"], 1)
        self.assertNotIn("marca", self.n.get()["weights"])

    def test_reset(self):
        self.n.save_weights({"epoch": 0, "weights": W})
        self.n.reset()
        self.assertIsNone(self.n.get()["weights"]); self.assertEqual(self.n.tcfg["fase"], "imitacao")

class TestVoceProfessora(Base):
    """v7.2: o dono joga (tecla Q) e a rede copia"""
    def amostra(self, a=1):
        return {"x": [0.1234567] * 108, "t": a}

    def test_guarda_e_devolve_suas_jogadas(self):
        r = self.n.add_demos({"feat": "v7-108", "samples": [self.amostra(1), self.amostra(3), {"x": [1, 2], "t": 1}, {"x": [0] * 108, "t": 9}]})
        self.assertTrue(r["ok"]); self.assertEqual(r["recebidas"], 2)
        d = self.n.demos(10)
        self.assertEqual(d["feat"], "v7-108"); self.assertEqual([s["t"] for s in d["samples"]], [1, 3])
        self.assertEqual(d["samples"][0]["x"][0], 0.123)
        self.assertFalse(self.n.add_demos({"feat": "outra", "samples": [self.amostra()]})["ok"])
        n2 = nm.Neural(self.cfg, self.ask)          # reabrir o servidor: continua sabendo quantas tem
        self.assertEqual(n2.st["demos"], 2)

    def test_guarda_so_as_mais_recentes(self):
        self.cfg["neural_demos_max"] = 10
        for i in range(3):
            self.n.add_demos({"feat": "v7-108", "samples": [self.amostra(i % 9)] * 5})
        self.assertLessEqual(self.n.st["demos"], 12)
        self.assertEqual(len(self.n.demos(100)["samples"]), self.n.st["demos"])

    def test_sua_vida_fica_separada(self):
        self.n.set_phase("dagger", auto=False)
        for s in (5, 5, 5, 5, 5):
            self.vida(s)
        antes = (self.n.st["vidas_desde_aula"], len(self.n.lives), self.n.st.get("melhor"))
        for s in (40, 40, 40, 40, 40, 40):
            self.n.record_life({"humano": True, "agree": 0.7, "recorded": 300, "epoch": 0}, "morte", s * 1000)
        self.assertEqual((self.n.st["vidas_desde_aula"], len(self.n.lives), self.n.st.get("melhor")), antes)
        v = self.n.stats()["voce"]
        self.assertEqual(v["vidas"], 6); self.assertEqual(v["mediana_10_s"], 40); self.assertEqual(v["concordancia"], 0.7)
        self.assertIn("dono_como_professor", self.n.summary())

    def test_peso_humano_e_ajuste_das_aulas(self):
        self.respostas = [{"analise": "x", "mudancas": {"peso_humano": 0.8}}]
        r = self.n.start_lesson(None, sync=True)
        self.assertEqual(r["mudancas"], {"peso_humano": [0.5, 0.8]})

    def test_aulas_menos_frequentes_por_padrao(self):
        n = nm.Neural({}, None)
        self.assertEqual(n.stats()["aula_a_cada"], 30)

class TestInstalacao(unittest.TestCase):
    def test_servidor_e_jogadora_ligados(self):
        srv = (PKG / "examiner" / "server.py").read_text(encoding="utf-8")
        for t in ("/api/neural/stats", "neural_life(data, \"morte\")", "neural_life(data, \"parada\")", "/player/neural.js", "neural_chat"):
            self.assertIn(t, srv)
        js = (PKG / "player" / "evades-ai-jogadora.user.js").read_text(encoding="utf-8")
        for t in ("decideAI(s, now)", "EvadesNeural.onDeath(n, now)", "EvadesNeural.onStall(now)", "EvadesNeural.executed", "j.force"):
            self.assertIn(t, js)
        self.assertIn("NEURAL-V7", (PKG / "examiner" / "painel.html").read_text(encoding="utf-8"))

    def test_v72_ligada(self):
        srv = (PKG / "examiner" / "server.py").read_text(encoding="utf-8")
        for t in ("/api/neural/demos", "/api/neural/demo", "NEU.add_demos", '"humano": True'):
            self.assertIn(t, srv)
        js = (PKG / "player" / "evades-ai-jogadora.user.js").read_text(encoding="utf-8")
        for t in ("V7-2", "function setTeach", "function goArea1", "teachStep(s, now)", "observeHuman"):
            self.assertIn(t, js)
        self.assertIn("Você como professora", (PKG / "examiner" / "painel.html").read_text(encoding="utf-8"))

    def test_tabela_de_inimigos(self):
        d = json.loads((PKG / "data" / "evades_inimigos.json").read_text(encoding="utf-8"))["inimigos"]
        self.assertGreater(len(d), 100)
        self.assertEqual(d["normal_enemy"]["cor"], "#939393")

    def test_rede_js(self):
        r = subprocess.run(["node", str(PKG / "tests" / "test_neural.js")], capture_output=True, text=True, timeout=120)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

if __name__ == "__main__":
    unittest.main()
