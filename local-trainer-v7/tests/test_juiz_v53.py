"""Testes do juiz honesto (v5.3). Rodar: python -m unittest discover tests"""
import json, subprocess, sys, tempfile, unittest
from pathlib import Path

PKG = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PKG / "examiner"))
import examiner as ex

def frames(enemy_at, act=1, v=5.0, n=60, dt=24, r=0.5):
    """Caixa-preta sintetica: enemy_at(t_s, px) -> (x, y, vx, vy) relativo ao jogador."""
    out, px = [], 0.0
    for i in range(n):
        t = i * dt / 1000
        x, y, vx, vy = enemy_at(t, px)
        d = round(((x) ** 2 + y ** 2) ** 0.5 - r - 0.47, 2)
        out.append({"t": i * dt, "v": v, "goal": [1, 0], "act": act, "emg": 0, "clr": d, "costs": [0] * 9,
                    "walls": [0] * 8, "near": [{"x": round(x, 2), "y": round(y, 2), "r": r, "vx": vx, "vy": vy, "d": d}]})
        px += v * dt / 1000 if act == 1 else 0
    return out

def audit(scns):
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "s.json"; p.write_text(json.dumps(scns))
        r = subprocess.run(["node", str(PKG / "tools" / "brain_tool.js"), "audit", "-", str(p)], capture_output=True, text=True)
    return {x["id"]: x["audit"] for x in json.loads(r.stdout.strip().splitlines()[-1])["results"]}

# inimigo parado a 4 tiles na frente; ela anda pra direita e bate (morte real e evitavel)
VALIDA = {"id": "valida", "frames": frames(lambda t, px: (4.0 - px, 0.1, 0, 0))}
# "inimigo" enorme colado nela o tempo todo (falso positivo da visao)
IMPOSSIVEL = {"id": "impossivel", "frames": frames(lambda t, px: (1.5, 0.0, 0, 0), r=3.5)}  # v5.4: fora do centro
# inimigo longe: o replay nao mostra morte nenhuma
NAO_REPRO = {"id": "nao_repro", "frames": frames(lambda t, px: (0.0, 9.0, 0, 0))}

class TestAuditoria(unittest.TestCase):
    def test_classifica_as_tres(self):
        a = audit([VALIDA, IMPOSSIVEL, NAO_REPRO])
        self.assertTrue(a["valida"]["usable"]); self.assertGreater(a["valida"]["escapes"], 0)
        self.assertTrue(a["impossivel"]["impossible"]); self.assertIn("comeca_dentro_do_inimigo", a["impossivel"]["reasons"])
        self.assertGreaterEqual(a["impossivel"]["giantR"], 3)
        self.assertFalse(a["nao_repro"]["reproduced"]); self.assertFalse(a["nao_repro"]["impossible"])

def res(id_, collided, clear=0.5, impossible=False):
    return {"id": id_, "synthetic": False, "collided": collided, "minClear": clear,
            "audit": {"impossible": impossible, "reasons": ["comeca_dentro_do_inimigo"] if impossible else []}}

def run(results):
    return {"ok": True, "avgMs": 1.0, "results": results}

class TestJuizHonesto(unittest.TestCase):
    CFG = {"max_plan_ms": 8.0}

    def test_aprova_so_quando_sobrevive(self):
        ok, msg = ex.judge(self.CFG, run([res("m", True, -0.2)]), run([res("m", False, 0.3)]), "m")
        self.assertTrue(ok, msg)

    def test_nao_aprova_morte_nao_reproduzida(self):
        ok, msg = ex.judge(self.CFG, run([res("m", False, 0.4)]), run([res("m", False, 0.4)]), "m")
        self.assertFalse(ok); self.assertIn("nao reproduzida", msg)

    def test_nao_aprova_sem_cenario(self):
        ok, _ = ex.judge(self.CFG, run([res("x", False)]), run([res("x", False)]), None)
        self.assertFalse(ok)

    def test_morte_impossivel_nao_e_julgada(self):
        ok, msg = ex.judge(self.CFG, run([res("m", True, -2.96, True)]), run([res("m", True, -2.96, True)]), "m")
        self.assertFalse(ok); self.assertIn("impossivel", msg)

    def test_impossivel_antiga_nao_conta_como_regressao(self):
        cur = run([res("m", True, -0.1), res("velha", False, 0.2, True)])
        cand = run([res("m", False, 0.2), res("velha", True, -1.0, True)])
        self.assertTrue(ex.judge(self.CFG, cur, cand, "m")[0])

    def test_regressao_valida_reprova(self):
        cur = run([res("m", True, -0.1), res("velha", False, 0.2)])
        cand = run([res("m", False, 0.2), res("velha", True, -0.1)])
        ok, msg = ex.judge(self.CFG, cur, cand, "m")
        self.assertFalse(ok); self.assertIn("regrediu", msg)

class TestPortao(unittest.TestCase):
    def test_impossivel_sai_dos_testes_sem_chamar_o_qwen(self):
        chamou = []
        with tempfile.TemporaryDirectory() as td:
            old = (ex.SCEN_DIR, ex.DISCARD_DIR, ex.ollama_chat)
            ex.SCEN_DIR, ex.DISCARD_DIR = Path(td) / "scn", Path(td) / "desc"
            ex.ollama_chat = lambda *a, **k: chamou.append(1) or "{}"
            ex.SCEN_DIR.mkdir()
            (ex.SCEN_DIR / "impossivel.json").write_text(json.dumps(IMPOSSIVEL))
            try:
                E = ex.Examiner.__new__(ex.Examiner); E.cfg = {"max_enemy_r": 99}
                cur = {"results": [{"id": "impossivel", "collided": True, "minClear": -2.9,
                                    "audit": audit([IMPOSSIVEL])["impossivel"]}]}
                out = E._gate({"id": "impossivel"}, {"causa": "encurralado_parede"}, None, cur, "impossivel")
                self.assertEqual(out["descartada"], "impossivel")
                self.assertFalse((ex.SCEN_DIR / "impossivel.json").exists())
                self.assertTrue((ex.DISCARD_DIR / "impossivel.json").exists())
                self.assertEqual(chamou, [])
            finally:
                ex.SCEN_DIR, ex.DISCARD_DIR, ex.ollama_chat = old

    def test_nao_reproduzida_para_antes_do_qwen(self):
        E = ex.Examiner.__new__(ex.Examiner); E.cfg = {}
        cur = {"results": [{"id": "n", "collided": False, "minClear": 0.8, "audit": audit([NAO_REPRO])["nao_repro"]}]}
        out = E._gate({"id": "n"}, {"causa": "margem_curta"}, None, cur, "n")
        self.assertEqual(out["descartada"], "nao_reproduzida")

    def test_valida_segue_para_o_qwen(self):
        E = ex.Examiner.__new__(ex.Examiner); E.cfg = {}
        cur = {"results": [{"id": "valida", "collided": True, "minClear": -0.1, "audit": audit([VALIDA])["valida"]}]}
        self.assertIsNone(E._gate({"id": "valida"}, {"causa": "margem_curta"}, None, cur, "valida"))

class TestFalsoGigante(unittest.TestCase):
    def test_olheiro_confirma_gigante_nao_mexe_na_visao(self):
        E = ex.Examiner.__new__(ex.Examiner); E.cfg = {"max_enemy_r": 2.5}
        out = E._fix_giant({"id": "x"}, {"giantR": 3.35}, {"inimigo_gigante_perto": True}, {})
        self.assertFalse(out["ok"])

    def test_inimigo_normal_nao_mexe_na_visao(self):
        E = ex.Examiner.__new__(ex.Examiner); E.cfg = {"max_enemy_r": 2.5}
        self.assertIsNone(E._fix_giant({"id": "x"}, {"giantR": 0.8}, None, {}))

if __name__ == "__main__":
    unittest.main()
