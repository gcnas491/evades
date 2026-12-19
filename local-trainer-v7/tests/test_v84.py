"""v8.4: vidas com o jogo parado (PC dormindo) nao entram no placar; recorde falso da campea e zerado."""
import sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_v8 import Base, nm, pm

class TestV84(Base):
    def test_vida_suspeita(self):
        self.assertFalse(nm.vida_suspeita(8.0, 0))
        self.assertFalse(nm.vida_suspeita(200.0, 3))          # 3 areas em 200 s e possivel
        self.assertTrue(nm.vida_suspeita(3000.0, 0))          # 50 min sem atravessar nada = jogo parado
        self.assertTrue(nm.vida_suspeita(10.0, 0, 5000))      # jogo ficou parado 5 s no meio
        self.assertFalse(nm.vida_suspeita(10.0, 0, 500))

    def test_recorde_falso_zerado(self):
        P = self.pop()
        P.st["campea"] = {"w": 1, "pontos": 5.0, "recorde": 4096.0, "mediana_s": 9.0}
        P.st.pop("v84", None); P._save()
        P2 = self.pop()
        self.assertEqual(P2.st["campea"]["recorde"], 5.0)
        self.assertTrue(P2.st["v84"])
        P2.st["campea"]["recorde"] = 7.0; P2._save()
        P3 = self.pop()
        self.assertEqual(P3.st["campea"]["recorde"], 7.0)    # so na primeira vez

class TestV84JS(unittest.TestCase):
    def test_rede_maior_js(self):
        import shutil, subprocess
        node = shutil.which("node")
        if not node:
            self.skipTest("sem node")
        r = subprocess.run([node, str(Path(__file__).resolve().parent / "test_v84.js")], capture_output=True, text=True, timeout=120)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

if __name__ == "__main__":
    unittest.main()
