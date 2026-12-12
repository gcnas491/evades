"""v5.5: visao v2 (gigante tapado pela HUD/borda), juiz do gigante, testes isolados."""
import json, os, subprocess, sys, tempfile, unittest
from pathlib import Path

PKG = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PKG / "examiner"))
import common
import examiner as ex

GIANT_JS = "const fs = require('fs');\nfunction load(p) { return new Function('lib', fs.readFileSync(p, 'utf8'))({ SQ: x => x * x, clamp: (v, a, b) => Math.max(a, Math.min(b, v)) }); }\nconst w = 720, h = 330, ppt = 24, data = new Uint8ClampedArray(w * h * 4);\nconst put = (x, y, c) => { const i = (y * w + x) * 4; data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255; };\nfor (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(x, y, (x % ppt === 0 || y % ppt === 0) ? [222, 222, 222] : [250, 250, 250]);\nconst G = { cx: 400, cy: 250, r: 3.4 * ppt };\nfor (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const d = Math.hypot(x - G.cx, y - G.cy); if (d <= G.r) put(x, y, d > G.r - 2 ? [30, 30, 30] : [146, 146, 146]); }\n// HUD escura por cima, embaixo\nfor (let y = 290; y < h; y++) for (let x = 150; x < 600; x++) put(x, y, [52, 52, 52]);\n// inimigo pequeno colado no gigante, mesma cor, com contorno\nconst S = { cx: G.cx - G.r - 6, cy: 230, r: 12 };\nfor (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const d = Math.hypot(x - S.cx, y - S.cy); if (d <= S.r) put(x, y, d > S.r - 2 ? [30, 30, 30] : [146, 146, 146]); }\nfor (const p of process.argv.slice(2)) {\n  const v = load(p), out = v.detect({ w, h, data }, ppt);\n  const g = out.find(o => Math.hypot(o.cx - G.cx, o.cy - G.cy) < G.r * 0.3);\n  console.log(JSON.stringify({ vis: p, n: out.length, giant: g ? { cx: +g.cx.toFixed(1), cy: +g.cy.toFixed(1), r: +g.r.toFixed(1) } : null, trueR: G.r }));\n}\n"

def node():
    try:
        return json.loads((PKG / "config.json").read_text(encoding="utf-8")).get("node_bin", "node")
    except Exception:
        return "node"

VISION = PKG / "player" / "vision.js"

@unittest.skipUnless("detectRescue" in VISION.read_text(encoding="utf-8"), "vision.js nao e a v2")
class TestVisaoV2(unittest.TestCase):
    def test_gigante_tapado_pela_hud(self):
        with tempfile.TemporaryDirectory() as td:
            js = Path(td) / "giant.js"; js.write_text(GIANT_JS, encoding="utf-8")
            out = subprocess.run([node(), str(js), str(VISION)], capture_output=True, text=True, timeout=60)
            self.assertEqual(out.returncode, 0, out.stderr)
            res = json.loads(out.stdout.strip().splitlines()[-1])
            self.assertIsNotNone(res["giant"], res)
            self.assertLess(abs(res["giant"]["r"] - res["trueR"]) / res["trueR"], 0.15, res)
            self.assertGreaterEqual(res["n"], 2, "o inimigo pequeno colado no gigante tambem precisa aparecer")

    def test_bench_sem_falso_positivo(self):
        out = subprocess.run([node(), str(PKG / "tools" / "vision_tool.js"), "bench", str(VISION)], capture_output=True, text=True, timeout=120)
        b = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertTrue(b["ok"], b); self.assertEqual(b["falsosPositivos"], 0, b); self.assertGreaterEqual(b["recall"], 0.85, b)

class TestJuizDoGigante(unittest.TestCase):
    def _fake(self):
        class F: pass
        f = F(); f.cfg = {"max_enemy_r": 2.5, "vision_edit": True}; return f

    def test_sem_olheiro_nao_mexe_na_visao(self):
        self.assertIsNone(ex.Examiner._fix_giant(self._fake(), {"cfg": {}}, {"giantR": 3.6}, None, {}))

    def test_olheiro_em_duvida_nao_mexe(self):
        self.assertIsNone(ex.Examiner._fix_giant(self._fake(), {"cfg": {}}, {"giantR": 3.6}, {"inimigo_gigante_perto": None}, {}))

class TestLogIsolado(unittest.TestCase):
    def test_teste_nao_suja_eventos_reais(self):
        antes = common.EVENTS.stat().st_size if common.EVENTS.exists() else -1
        common.log("teste v5.5: isto nao pode ir para o painel")
        depois = common.EVENTS.stat().st_size if common.EVENTS.exists() else -1
        self.assertEqual(antes, depois)

if __name__ == "__main__":
    unittest.main()
