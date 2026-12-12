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

import re as _re
def brain_padrao():
    """brain.js com softRange 1.95 (o cerebro real pode ter sido mudado pela Examinadora)."""
    code = (PKG / "player" / "brain.js").read_text(encoding="utf-8")
    code = _re.sub(r"softRange: [\d.]+,", "softRange: 1.95,", code, count=1)
    return _re.sub(r"hardMargin: [\d.]+,", "hardMargin: 0.24,", code, count=1)  # v5.4

class TestPatches(unittest.TestCase):
    def setUp(self):
        self.code = brain_padrao()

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
        code = _re.sub(r"hardMargin: [\d.]+,", "hardMargin: 0.69,", self.code, count=1)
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
        code = _re.sub(r"\nreturn\s*\{", "\nconst z = game.players;\nreturn {", (PKG / "player" / "brain.js").read_text(encoding="utf-8"), count=1)
        r = self._check(code); self.assertFalse(r["ok"]); self.assertIn("game", r["error"])

    def test_bloqueia_fetch(self):
        code = _re.sub(r"\nreturn\s*\{", "\nfetch('x');\nreturn {", (PKG / "player" / "brain.js").read_text(encoding="utf-8"), count=1)
        self.assertFalse(self._check(code)["ok"])

    def test_limite_fora_e_reportado(self):
        code = _re.sub(r"t1: [\d.]+,", "t1: 0.9,", (PKG / "player" / "brain.js").read_text(encoding="utf-8"), count=1)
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
import re
orig = re.search(r'softRange: [\d.]+,', versions.read_brain()).group(0)
c = versions.read_brain().replace(orig, 'softRange: 9.99,')
v1 = versions.promote(c, {{'source': 'teste', 'motivo': 't'}})
assert 'softRange: 9.99,' in versions.read_brain()
v2 = versions.rollback(v0, 'teste')
assert orig in versions.read_brain(), 'rollback nao restaurou'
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


# ---------------- v5.1: visao editavel ----------------
def vtool(*args):
    r = subprocess.run(["node", str(PKG / "tools" / "vision_tool.js"), *args], capture_output=True, text=True)
    return json.loads(r.stdout.strip().splitlines()[-1])

class TestVisao(unittest.TestCase):
    def setUp(self):
        self.code = (PKG / "player" / "vision.js").read_text(encoding="utf-8")

    def _w(self, code, td):
        p = Path(td) / "v.js"; p.write_text(code, encoding="utf-8"); return str(p)

    def test_visao_atual_valida_e_boa(self):
        with tempfile.TemporaryDirectory() as td:
            r = vtool("bench", self._w(self.code, td))
        self.assertTrue(r["ok"], r)
        self.assertGreaterEqual(r["recall"], 0.85)
        self.assertLessEqual(r["falsosPositivos"], 2)
        self.assertGreaterEqual(r["paredes"], 0.95)

    def test_visao_bloqueia_memoria_do_jogo(self):
        code = self.code.replace("const { SQ } = lib;", "const { SQ } = lib; const z = game.enemies;")
        with tempfile.TemporaryDirectory() as td:
            r = vtool("check", self._w(code, td))
        self.assertFalse(r["ok"]); self.assertIn("game", r["error"])

    def test_visao_bloqueia_observer(self):
        code = self.code.replace("const { SQ } = lib;", "const { SQ } = lib; const q = lib.deathCounter;")
        with tempfile.TemporaryDirectory() as td:
            self.assertFalse(vtool("check", self._w(code, td))["ok"])

    def test_visao_vcfg_fora_do_limite(self):
        code = self.code.replace("minTiles: 0.14,", "minTiles: 0.9,")
        with tempfile.TemporaryDirectory() as td:
            self.assertIn("minTiles", vtool("check", self._w(code, td))["rejected"])

    def test_juiz_rejeita_visao_pior(self):
        cur = {"ok": True, "recall": 0.9, "falsosPositivos": 0, "paredes": 0.98, "coresDaMorte": None, "msPorQuadro": 5}
        worse = dict(cur, recall=0.7)
        self.assertFalse(ex.judge_vision({}, cur, worse)[0])
        same = dict(cur)
        self.assertFalse(ex.judge_vision({}, cur, same)[0])
        better = dict(cur, recall=0.93)
        self.assertTrue(ex.judge_vision({}, cur, better)[0])
        fakes = dict(cur, recall=0.95, falsosPositivos=6)
        self.assertFalse(ex.judge_vision({}, cur, fakes)[0])

    def test_cores_da_morte_ignora_chao_e_parede(self):
        ep = {"colors": [{"rgb": [248, 248, 248], "n": 200, "inimigo": 0}, {"rgb": [56, 56, 56], "n": 90, "inimigo": 0},
                         {"rgb": [8, 56, 104], "n": 40, "inimigo": 0.05}, {"rgb": [24, 24, 24], "n": 30, "inimigo": 0.9}]}
        self.assertEqual(ex.death_colors(ep), [{"rgb": [8, 56, 104], "n": 40}])

    def test_visao_ve_inimigo_encostado_na_parede(self):
        # inimigo preto tangente a faixa "fora da area": a visao antiga juntava os dois e perdia o inimigo
        js = r"""
const fs=require('fs');const code=fs.readFileSync(process.argv[1],'utf8');
const V=new Function('lib',code)({SQ:Math.SQRT1_2,clamp:(v,a,b)=>Math.max(a,Math.min(b,v))});
const w=200,h=120,d=new Uint8ClampedArray(w*h*4);
for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4;const out=y>=90;const c=out?51:248;d[i]=d[i+1]=d[i+2]=c;d[i+3]=255;}
const cx=100,cy=90-12,r=12;
for(let y=0;y<h;y++)for(let x=0;x<w;x++){const q=Math.hypot(x-cx,y-cy);if(q<=r){const i=(y*w+x)*4;const c=q>r-2?5:33;d[i]=d[i+1]=d[i+2]=c;}}
const b=V.detect({data:d,w,h},18);
console.log(JSON.stringify(b.some(e=>Math.hypot(e.cx-cx,e.cy-cy)<5&&e.r>8)));
"""
        r = subprocess.run(["node", "-e", js, str(PKG / "player" / "vision.js")], capture_output=True, text=True)
        self.assertEqual(r.stdout.strip(), "true", r.stderr)

class TestVersoesVisao(unittest.TestCase):
    def test_promote_e_rollback_com_backup(self):
        import versions, common
        with tempfile.TemporaryDirectory() as td:
            td = Path(td); (td / "player").mkdir(); (td / "backups").mkdir()
            vp = td / "player" / "vision.js"; vp.write_text("// @vision-version 1\nreturn { VCFG, detect, wallProbeFactory };\n", encoding="utf-8")
            old = (versions.BACKUP_DIR, versions.CHANGELOG)
            versions.BACKUP_DIR = td / "backups"; versions.CHANGELOG = td / "changelog.jsonl"
            try:
                m = versions.Module("vision", vp, "vision")
                v2 = m.promote("// @vision-version 1\n// novo\nreturn { VCFG, detect, wallProbeFactory };\n", {"source": "teste", "motivo": "x"})
                self.assertEqual(v2, 2)
                self.assertTrue(any(p.name.startswith("vision_v0001_") for p in (td / "backups").iterdir()))
                v3 = m.rollback(1, "teste")
                self.assertEqual(v3, 3)
                self.assertNotIn("// novo", vp.read_text(encoding="utf-8"))
                log = [json.loads(l) for l in (td / "changelog.jsonl").read_text(encoding="utf-8").splitlines()]
                self.assertEqual([l["module"] for l in log], ["vision", "vision"])
            finally:
                versions.BACKUP_DIR, versions.CHANGELOG = old


# ---------------- v5.2: olheiro (video) + edicao por JSON ----------------
class TestJsonEdits(unittest.TestCase):
    def test_json_muda_numero(self):
        code = brain_padrao()
        new, motivo, desc = ex.apply_json_changes(code, "OVERRIDES", ex.TRAINING_LIMITS,
                                                  '{"motivo": "desviar antes", "mudancas": {"softRange": 2.4}}')
        self.assertIn("softRange: 2.4,", new); self.assertEqual(motivo, "desviar antes"); self.assertIn("1.95->2.4", desc)

    def test_json_fora_do_limite(self):
        with self.assertRaises(ValueError):
            ex.apply_json_changes(brain_padrao(), "OVERRIDES", ex.TRAINING_LIMITS, '{"motivo":"x","mudancas":{"t1": 0.9}}')

    def test_json_nome_desconhecido(self):
        with self.assertRaises(ValueError):
            ex.apply_json_changes(brain_padrao(), "OVERRIDES", ex.TRAINING_LIMITS, '{"motivo":"x","mudancas":{"game": 1}}')

    def test_json_visao(self):
        code = (PKG / "player" / "vision.js").read_text(encoding="utf-8")
        new, _, desc = ex.apply_json_changes(code, "VCFG", ex.VCFG_LIMITS, '{"motivo":"x","mudancas":{"outsideLo": 44}}')
        self.assertIn("outsideLo: 44,", new); self.assertIn("->44", desc)

    def test_json_com_texto_em_volta(self):
        new, _, _ = ex.apply_json_changes(brain_padrao(), "OVERRIDES", ex.TRAINING_LIMITS,
                                          'Claro! {"motivo":"x","mudancas":{"hardMargin": 0.3}} pronto')
        self.assertIn("hardMargin: 0.3,", new)

    def test_resultado_passa_no_validador(self):
        new, _, _ = ex.apply_json_changes(brain_padrao(), "OVERRIDES", ex.TRAINING_LIMITS, '{"motivo":"x","mudancas":{"goalWeight": 9}}')
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "b.js"; p.write_text(new, encoding="utf-8")
            r = node("check", str(p))
        self.assertTrue(r["ok"]); self.assertFalse(r.get("rejected"))

class TestOlheiro(unittest.TestCase):
    JPG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=="

    def test_salva_clipe_e_ignora_lixo(self):
        with tempfile.TemporaryDirectory() as td:
            old = ex.CLIPS_DIR; ex.CLIPS_DIR = Path(td)
            try:
                meta = ex.save_clip("00001", [{"antesMs": 3900, "act": 1, "img": self.JPG},
                                              {"antesMs": 3400, "act": 3, "img": "bm90IGpwZw=="}])
                self.assertEqual(len(meta), 1); self.assertTrue((Path(td) / "00001" / "00.jpg").exists())
            finally:
                ex.CLIPS_DIR = old

    def test_olheiro_manda_imagens_e_le_json(self):
        seen = {}
        def fake(cfg, model, messages, fmt=None, keep_alive=None, num_ctx=None, timeout=None):
            seen.update(model=model, n=len(messages[-1].get("images", [])), fmt=fmt, keep=keep_alive)
            return json.dumps({"o_que_aconteceu": "bola preta veio de baixo", "inimigo_que_matou": "preta", "de_onde_veio": "baixo",
                               "erro_da_jogadora": "desviou_tarde", "perto_da_parede": True, "o_que_devia_ter_feito": "subir antes"})
        with tempfile.TemporaryDirectory() as td:
            old, oldc = ex.CLIPS_DIR, ex.ollama_chat; ex.CLIPS_DIR = Path(td); ex.ollama_chat = fake
            try:
                meta = ex.save_clip("00002", [{"antesMs": 4000 - i * 500, "act": 1, "img": self.JPG} for i in range(8)])
                obs = ex.olheiro({"vision_model": "qwen2.5vl:7b"}, {"id": "00002", "clip_meta": meta})
            finally:
                ex.CLIPS_DIR, ex.ollama_chat = old, oldc
        self.assertEqual(seen["n"], 8); self.assertEqual(seen["model"], "qwen2.5vl:7b"); self.assertEqual(seen["keep"], 0)
        self.assertEqual(obs["erro_da_jogadora"], "desviou_tarde")
        self.assertIn("desviou_tarde", ex.olheiro_texto(obs))

    def test_sem_modelo_de_visao_nao_chama(self):
        self.assertIsNone(ex.olheiro({"vision_model": ""}, {"id": "1", "clip_meta": [{"file": "00.jpg"}] * 3}))
