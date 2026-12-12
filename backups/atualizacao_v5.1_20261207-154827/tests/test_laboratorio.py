"""Testes de regressao do laboratorio (rodar: python -m unittest discover tests)."""
import json, shutil, subprocess, sys, tempfile, unittest
from pathlib import Path

PKG = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PKG / "examiner"))
import examiner as ex
from diagnose import diagnose

def node(*args):
    r = subprocess.run(["node", str(PKG / "tools" / "brain_tool.js"), *args], capture_output=True, text=True)
    return json.loads(r.stdout.strip().splitlines()[-1])

class TestPatches(unittest.TestCase):
    def setUp(self):
        self.code = (PKG / "player" / "brain.js").read_text(encoding="utf-8")

    def test_search_replace_exato(self):
        new, n = ex.apply_blocks(self.code, "MOTIVO: x\n<<<<<<< SEARCH\n  softRange: 1.95,\n=======\n  softRange: 2.1,\n>>>>>>> REPLACE")
        self.assertEqual(n, 1); self.assertIn("softRange: 2.1,", new)

    def test_search_tolerante_a_espacos(self):
        new, _ = ex.apply_blocks(self.code, "<<<<<<< SEARCH\nsoftRange: 1.95,\n=======\nsoftRange: 2.2,\n>>>>>>> REPLACE")
        self.assertIn("  softRange: 2.2,", new)

    def test_search_inexistente(self):
        with self.assertRaises(ValueError):
            ex.apply_blocks(self.code, "<<<<<<< SEARCH\nnao existe\n=======\nx\n>>>>>>> REPLACE")

    def test_heuristica_respeita_limites(self):
        code = self.code.replace("hardMargin: 0.24,", "hardMargin: 0.69,")
        new, desc = ex.heuristic_patch(code, {"causa": "margem_curta"})
        self.assertIn("hardMargin: 0.7,", new)

class TestGuarda(unittest.TestCase):
    def _check(self, code):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "b.js"; p.write_text(code, encoding="utf-8")
            return node("check", str(p))

    def test_cerebro_atual_valido(self):
        self.assertTrue(self._check((PKG / "player" / "brain.js").read_text(encoding="utf-8"))["ok"])

    def test_bloqueia_memoria_do_jogo(self):
        code = (PKG / "player" / "brain.js").read_text(encoding="utf-8").replace("const { p, bounds, goal } = state;", "const { p, bounds, goal } = state; const z = game.players;")
        r = self._check(code); self.assertFalse(r["ok"]); self.assertIn("game", r["error"])

    def test_bloqueia_fetch(self):
        code = (PKG / "player" / "brain.js").read_text(encoding="utf-8").replace("const K = tuned();", "const K = tuned(); fetch('x');")
        self.assertFalse(self._check(code)["ok"])

    def test_limite_fora_e_reportado(self):
        code = (PKG / "player" / "brain.js").read_text(encoding="utf-8").replace("t1: 0.22,", "t1: 0.9,")
        self.assertIn("t1", self._check(code)["rejected"])

class TestJulgamento(unittest.TestCase):
    cfg = {"max_plan_ms": 8}
    def test_rejeita_regressao(self):
        cur = {"ok": True, "avgMs": 1, "results": [{"id": "a", "collided": True, "minClear": -0.1}, {"id": "b", "collided": False, "minClear": 0.5}]}
        cand = {"ok": True, "avgMs": 1, "rejected": {}, "results": [{"id": "a", "collided": False, "minClear": 0.2}, {"id": "b", "collided": True, "minClear": -0.2}]}
        self.assertFalse(ex.judge(self.cfg, cur, cand, "a")[0])
    def test_aceita_melhora(self):
        cur = {"ok": True, "avgMs": 1, "results": [{"id": "a", "collided": True, "minClear": -0.1}]}
        cand = {"ok": True, "avgMs": 1, "rejected": {}, "results": [{"id": "a", "collided": False, "minClear": 0.2}]}
        self.assertTrue(ex.judge(self.cfg, cur, cand, "a")[0])
    def test_rejeita_lento(self):
        cur = {"ok": True, "avgMs": 1, "results": []}
        cand = {"ok": True, "avgMs": 30, "rejected": {}, "results": []}
        self.assertFalse(ex.judge(self.cfg, cur, cand, None)[0])

class TestBackupRollback(unittest.TestCase):
    def test_promove_e_volta(self):
        with tempfile.TemporaryDirectory() as td:
            dst = Path(td) / "lab"
            shutil.copytree(PKG, dst, ignore=shutil.ignore_patterns("data", "backups", "changelog.jsonl", ".git", "ravel-sandbox"))
            code = f"""
import sys; sys.path.insert(0, r'{dst / "examiner"}')
import versions
from common import ensure_dirs; ensure_dirs()
v0 = versions.current_version()
c = versions.read_brain().replace('softRange: 1.95,', 'softRange: 2.5,')
v1 = versions.promote(c, {{'source': 'teste', 'motivo': 't'}})
assert 'softRange: 2.5,' in versions.read_brain()
v2 = versions.rollback(v0, 'teste')
assert 'softRange: 1.95,' in versions.read_brain(), 'rollback nao restaurou'
assert v2 > v1 > v0
print('ok', v0, v1, v2, len(list(versions.BACKUP_DIR.glob('*.js'))))
"""
            r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
            self.assertIn("ok", r.stdout, r.stderr)

class TestDiagnostico(unittest.TestCase):
    def test_inimigo_rapido(self):
        frames = [{"t": i * 24, "v": 5, "act": 1, "emg": 0, "clr": 1.0 - i * 0.02, "costs": [10] * 9, "walls": [0] * 8,
                   "near": [{"x": 1, "y": 0, "r": 0.5, "vx": -14, "vy": 0, "d": 0.3}]} for i in range(30)]
        self.assertEqual(diagnose({"frames": frames})["causa"], "inimigo_rapido")

if __name__ == "__main__":
    unittest.main()
