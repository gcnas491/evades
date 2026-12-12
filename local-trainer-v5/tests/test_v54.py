"""v5.4: a visao antiga via a propria Jogadora (corpo + aura) como inimigo gigante colado nela."""
import json, subprocess, sys, tempfile, unittest
from pathlib import Path

PKG = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PKG / "examiner"))
sys.path.insert(0, str(PKG / "tests"))
import examiner as ex
from test_juiz_v53 import frames, audit

FALSO = {"x": 0.0, "y": 0.06, "r": 2.7, "vx": 0, "vy": 0, "d": -2.96}

def com_falso(scn):
    for f in scn["frames"]:
        f["near"] = [dict(FALSO)] + f["near"]
    return scn

class TestFalsoInimigoNaJogadora(unittest.TestCase):
    def test_morte_valida_volta_a_servir(self):
        scn = com_falso({"id": "m", "frames": frames(lambda t, px: (4.0 - px, 0.1, 0, 0))})
        a = audit([scn])["m"]
        self.assertFalse(a["impossible"], a); self.assertTrue(a["usable"], a)

    def test_gigante_de_verdade_fora_do_centro_continua(self):
        scn = {"id": "g", "frames": frames(lambda t, px: (1.5, 0.0, 0, 0), r=3.5)}
        self.assertTrue(audit([scn])["g"]["impossible"])

    def test_limpa_morte_nova(self):
        ep = com_falso({"id": "x", "frames": frames(lambda t, px: (4.0 - px, 0.1, 0, 0), n=10)})
        self.assertEqual(ex.strip_self_blobs(ep), 10)
        self.assertTrue(all(len(f["near"]) == 1 for f in ep["frames"]))
        self.assertEqual(ex.strip_self_blobs(ep), 0)

    def test_inimigo_pequeno_perto_nao_some(self):
        self.assertFalse(ex.is_self_blob({"x": 0.9, "y": 0.0, "r": 0.5}))
        self.assertTrue(ex.is_self_blob({"x": 0.0, "y": 0.1, "r": 0.6}))
        self.assertTrue(ex.is_self_blob({"x": 0.5, "y": 0.5, "r": 2.7}))

if __name__ == "__main__":
    unittest.main()
