"""v8.2: prova da Area 1 + revanche, rodada com relogio, numero de Jogadoras muda com o laboratorio aberto."""
import sys, time, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_v8 import Base, nm, pm

class TestV82(Base):
    def vida2(self, P, i, s, area0=0, cruzou=0):
        S = P.slots[i]
        nd = {"fase": S.tcfg["fase"], "agree": 0.9, "samples": 500, "epoch": S.st["epoch"],
              "area": (area0 or 0) + cruzou, "area0": area0, "cruzou": cruzou}
        return P.record_life(i, nd, "morte", int(s * 1000))

    def test_so_provas_contam(self):
        self.cfg["pop_rodada_vidas"] = 50
        P = self.pop()
        for _ in range(3):
            self.vida2(P, 0, 5, area0=0, cruzou=1)     # provas
            self.vida2(P, 0, 1, area0=6, cruzou=0)     # revanches na area 7 (morre rapido)
        pl = P.placar(0)
        self.assertEqual(pl["vidas"], 3)
        self.assertEqual(pl["treinos"], 3)
        self.assertEqual(pl["mediana_s"], 5)
        self.assertEqual(pl["cruzou_media"], 1)

    def test_recorde_so_da_prova(self):
        self.cfg["pop_rodada_vidas"] = 50
        P = self.pop()
        self.vida2(P, 1, 30, area0=8, cruzou=5)        # revanche: nao e recorde
        self.assertIsNone(P.st.get("recorde"))
        self.vida2(P, 1, 30, area0=0, cruzou=2)
        self.assertEqual(P.st["recorde"]["areas"], 2)

    def test_relogio_fecha_a_rodada_sem_a_lenta(self):
        self.cfg.update({"pop_rodada_vidas": 50, "pop_rodada_min_vidas": 2, "pop_rodada_max_min": 1})
        P = self.pop()
        P.st["inicio"] = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(time.time() - 120))
        self.vida2(P, 3, 40)                           # J4: so 1 prova (aba lenta)
        for _ in range(2):
            self.vida2(P, 0, 9); self.vida2(P, 2, 2)
        # o tempo da rodada acabou e J1 e J3 ja tem o minimo: fecha sem esperar J2/J4
        u = P.st["ultima"]
        self.assertEqual(P.st["rodada"], 1)
        self.assertEqual(set(u["fora"]), {"J2", "J4"})
        self.assertEqual(u["melhor"], "J1")
        envolvidas = [c["para"] for c in u["copias"]] + [c["de"] for c in u["copias"]]
        self.assertNotIn("J4", envolvidas); self.assertNotIn("J2", envolvidas)

    def test_sem_relogio_espera_todas(self):
        self.cfg.update({"pop_rodada_vidas": 3, "pop_rodada_max_min": 0})
        P = self.pop()
        for _ in range(3):
            for i in range(3):
                self.vida2(P, i, 5)
        self.assertEqual(P.st["rodada"], 0)

    def test_mudar_numero_de_jogadoras(self):
        P = self.pop()
        self.assertEqual(P.n, 4)
        v3 = P.slots[2].st["version"]
        P.resize(2)
        self.assertEqual(P.n, 2)
        self.assertIsNone(P.record_life(3, {"fase": "reforco", "epoch": 0}, "morte", 5000))   # aba velha: ignorada
        self.assertEqual(len(P.resumo()["jogadoras"]), 2)
        P.resize(6)
        self.assertEqual(P.n, 6)
        self.assertEqual(P.slots[2].st["version"], v3)        # J3 voltou com o que tinha
        self.assertTrue((pm.PDIR / "j6" / "estado.json").exists())   # J6 nasceu da campea/J1
        P.resize(99)
        self.assertEqual(P.n, 10)
        P.resize(0)
        self.assertEqual(P.n, 1)

if __name__ == "__main__":
    unittest.main()
