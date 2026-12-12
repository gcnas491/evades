"""v8.1: placar por areas ATRAVESSADAS, ate 10 Jogadoras, varias copias por rodada, a Examinadora lembra
dos testes que falharam, a Escola, recorde, gravacao com nova tentativa e stats no maximo."""
import json, os, random, sys, threading, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_v8 import Base, PKG, nm, pm

X = [0.0] * 108

class TestV81(Base):
    def test_ate_10_jogadoras(self):
        self.cfg["jogadoras"] = 12
        P = self.pop()
        self.assertEqual(P.n, 10)
        self.assertEqual(len(P.resumo()["jogadoras"]), 10)
        self.assertEqual(pm.hosts_padrao(10)[-1], "127.0.0.10")

    def test_placar_nao_conta_onde_ela_esta(self):
        P = self.pop()
        for _ in range(3):
            self.vida(P, 0, 6, area=25, cruzou=0)     # longe no mapa, mas nao atravessou nada
            self.vida(P, 1, 6, area=2, cruzou=2)      # perto do comeco, atravessou 2 areas
        self.assertEqual(P.placar(0)["cruzou_media"], 0)
        self.assertGreater(P.placar(1)["pontos"], P.placar(0)["pontos"])
        self.assertEqual(P.placar(1)["sem_morrer_1"], 3)

    def test_varias_copias_por_rodada(self):
        self.cfg["jogadoras"] = 8
        P = self.pop()
        tempos = [30, 25, 12, 11, 10, 9, 3, 2]
        for _ in range(3):
            for i in range(8):
                self.vida(P, i, tempos[i])
        u = P.st["ultima"]
        self.assertEqual(len(u["copias"]), 2)                       # 8 x 0.25
        self.assertEqual({c["para"] for c in u["copias"]}, {"J8", "J7"})
        self.assertEqual({c["de"] for c in u["copias"]}, {"J1", "J2"})
        self.assertEqual(u["copias"][0]["para"], "J8"); self.assertEqual(u["copias"][0]["de"], "J1")
        self.assertEqual(len(P.st["pendentes"]), 2)

    def test_examinadora_lembra_do_que_falhou(self):
        P = self.pop()
        tempos = [5, 20, 8, 2]
        for _ in range(3):
            for i in range(4):
                self.vida(P, i, tempos[i])
        pend = P.st["ultima"]["copias"][0]
        sig = P.st["pendentes"][0]["assinatura"]
        for _ in range(3):                                          # a copia (J4) continua ruim
            for i in range(4):
                self.vida(P, i, tempos[i])
        t = P.st["testes"][-1]
        self.assertEqual(t["resultado"], "falhou")
        self.assertIn(sig, P._falhas())
        # a Examinadora sugere o MESMO teste: vira sorteio
        base = P.slots[1].tcfg
        mud = {k: v for k, v in pend["mudancas"].items()}
        P.ask = lambda msgs: json.dumps({"analise": "x", "mudancas": mud})
        ch, an = P._pedir_mudancas(1, [])
        self.assertIsNone(ch)
        self.assertIn("ja falhou", an)
        # o historico vai junto para a Examinadora
        visto = []
        P.ask = lambda msgs: (visto.append(msgs), json.dumps({"mudancas": {}}))[1]
        P._pedir_mudancas(1, [])
        self.assertIn("historico_de_testes", visto[0][1]["content"])
        self.assertNotEqual(pm.assinatura(base, P._sorteio_novo(base)), sig)

    def test_selecao_grava_antes_e_depois(self):
        P = self.pop()
        for _ in range(3):
            for i in range(4):
                self.vida(P, i, [5, 20, 8, 2][i])
        aulas = [json.loads(l) for l in P.slots[3].LESSONS_F.read_text(encoding="utf-8").splitlines()]
        sel = [a for a in aulas if a.get("tipo") == "selecao"][-1]
        for v in sel["mudancas"].values():
            self.assertIsInstance(v, list); self.assertEqual(len(v), 2)

    def test_escola(self):
        P = self.pop()
        self.assertFalse(P.add_escola(1, {"feat": nm.FEAT, "cruzou": 0, "samples": [{"x": X, "t": 1}]})["ok"])
        r = P.add_escola(1, {"feat": nm.FEAT, "cruzou": 2, "samples": [{"x": X, "t": 1}, {"x": X, "t": 3}, {"x": [1], "t": 2}]})
        self.assertTrue(r["ok"]); self.assertEqual(r["recebidos"], 2)
        g = P.get_escola(0)
        self.assertEqual(g["seq"], 2); self.assertEqual(len(g["samples"]), 2)
        self.assertEqual(len(P.get_escola(1)["samples"]), 1)
        self.assertEqual(P.st["escola_por"]["J2"], 2)
        P2 = self.pop()                                              # reabrir: a Escola continua
        self.assertEqual(len(P2.escola), 2); self.assertEqual(P2.get_escola(0)["seq"], 2)
        self.assertEqual(len(P2.get_escola(99)["samples"]), 2)       # navegador com seq de outro arquivo

    def test_recorde(self):
        P = self.pop()
        self.vida(P, 2, 30, area=4, cruzou=3)
        self.vida(P, 1, 30, area=4, cruzou=1)
        self.assertEqual(P.st["recorde"]["areas"], 3)
        self.assertEqual(P.st["recorde"]["jogadora"], "J3")
        self.assertEqual(P.slots[2].lives[-1]["cruzou"], 3)
        self.assertEqual(P.resumo()["jogadoras"][2]["recorde_areas"], 3)

    def test_gravacao_tenta_de_novo(self):
        real = os.replace
        falhas = {"n": 0}
        def flaky(a, b):
            if falhas["n"] < 2:
                falhas["n"] += 1
                raise PermissionError(5, "Acesso negado")
            return real(a, b)
        f = Path(self.td.name) / "x.json"
        nm.os.replace = flaky
        try:
            nm._write(f, {"ok": 1})
        finally:
            nm.os.replace = real
        self.assertEqual(json.loads(f.read_text(encoding="utf-8")), {"ok": 1})
        self.assertEqual(falhas["n"], 2)
        self.assertEqual(list(f.parent.glob("x.json.*.tmp")), [])

    def test_premio_area_e_escola_travados(self):
        self.assertIn("r_area", nm.TRAVADAS); self.assertIn("peso_escola", nm.TRAVADAS)
        self.assertGreater(nm.DEFAULT_CFG["r_area"], nm.DEFAULT_CFG["r_morte"])
        self.assertNotIn("r_area", pm.MUTAVEIS)

    def test_jogadas_contadas_juntas(self):
        P = self.pop()
        P.slots[3].add_demos({"feat": nm.FEAT, "samples": [{"x": X, "t": 1}] * 5})
        self.assertEqual(P.slots[0].demos_total(), 5)                # a J1 ve as jogadas ensinadas na J4
        self.assertEqual(P.slots[0].sync()["demos_total"], 5)

class TestArquivosV81(unittest.TestCase):
    def test_stats_no_maximo(self):
        sys.path.insert(0, str(PKG / "examiner"))
        src = (PKG / "examiner" / "server.py").read_text(encoding="utf-8")
        self.assertIn("localStorage.max_stats = 'true'", src)
        u = (PKG / "player" / "evades-ai-jogadora.user.js").read_text(encoding="utf-8")
        self.assertIn("upgradeToMaxStats", u); self.assertIn("area: PopView.area", u)
        n = (PKG / "player" / "neural.js").read_text(encoding="utf-8")
        self.assertIn("r_area", n); self.assertIn("/escola", n); self.assertIn("cruzou: L.crossed", n)

    def test_injecao_antes_do_jogo(self):
        import server
        html = '<head><script src="listeners.js"></script></head><body></body>'
        out = server.inject_player(html)
        self.assertLess(out.index("max_stats"), out.index('src="listeners.js"'))

if __name__ == "__main__":
    unittest.main()
