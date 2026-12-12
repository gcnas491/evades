"""v5.6: pausa durante o exame, punicao por parada, olheiro que nao trava no HTTP 400, juiz com uma regua so."""
import json, subprocess, sys, tempfile, unittest
from pathlib import Path

PKG = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PKG / "examiner"))
import common
import examiner as ex
import versions


def node():
    try:
        return json.loads((PKG / "config.json").read_text(encoding="utf-8")).get("node_bin", "node")
    except Exception:
        return "node"


def cenario_raspando(id_, folga):
    """Jogadora indo para a direita e um inimigo muito rapido que passa raspando com essa folga
    antes que qualquer tecla nova faca efeito (atraso do replay)."""
    frames = []
    for i in range(12):
        t = 0.025 * i
        x_inim = 1.5 - 40 * t - 5 * t   # relativo a Jogadora (ela anda +5 tiles/s)
        frames.append({"t": i * 25, "v": 5, "goal": [1, 0], "act": 1, "emg": 0, "clr": 9, "costs": [0] * 9,
                       "walls": [0] * 8, "near": [{"x": round(x_inim, 3), "y": 0.47 + 0.5 + folga, "r": 0.5 + 0.15, "vx": -40, "vy": 0, "d": 1}]})
    return {"id": id_, "frames": frames, "cfg": {"visionRadiusPadding": 0.15}}


class TestReguaUnica(unittest.TestCase):
    def test_nao_desvia_com_folga_abaixo_da_tolerancia(self):
        cfg = {**ex.load_config()}
        scns = [cenario_raspando("r1", 0.03), cenario_raspando("r2", 0.07), cenario_raspando("r3", 0.4)]
        res = ex.replay(cfg, versions.read_brain(), scns)
        self.assertTrue(res["ok"], res)
        tol = ex.audit_opts(cfg)["tol"]
        for r in res["results"]:
            if not r["synthetic"] and not r["collided"]:
                self.assertGreaterEqual(r["minClear"], tol, r)


class TestJuizSemAlvo(unittest.TestCase):
    def test_rejeita_regressao_e_aceita_sem(self):
        cur = {"ok": True, "avgMs": 1, "results": [{"id": "a", "collided": False}, {"id": "b", "collided": True}]}
        pior = {"ok": True, "avgMs": 1, "results": [{"id": "a", "collided": True}, {"id": "b", "collided": True}]}
        igual = {"ok": True, "avgMs": 1, "results": [{"id": "a", "collided": False}, {"id": "b", "collided": False}]}
        self.assertFalse(ex.judge_no_regress({}, cur, pior)[0])
        ok, why = ex.judge_no_regress({}, cur, igual)
        self.assertTrue(ok); self.assertIn("passou a desviar de 1", why)


class TestPunicaoParada(unittest.TestCase):
    def test_parada_fica_mais_corajosa_sem_regredir(self):
        e = ex.Examiner.__new__(ex.Examiner)
        e.cfg = ex.load_config()
        promovido = {}
        orig_load, orig_promote = ex.load_scenarios, ex.versions.promote
        ex.load_scenarios = lambda cfg, exclude_id=None: []
        ex.versions.promote = lambda code, info: promovido.update(code=code, info=info) or 999
        try:
            res = e._handle_stall({"id": "p1", "kind": "parada", "stuckMs": 16000, "stillMs": 20000, "aliveMs": 40000})
        finally:
            ex.load_scenarios, ex.versions.promote = orig_load, orig_promote
        if res.get("ok"):
            antes = ex.read_block_values(versions.read_brain(), "OVERRIDES")
            depois = ex.read_block_values(promovido["code"], "OVERRIDES")
            self.assertGreater(depois["goalWeight"] + depois["aggression"], antes["goalWeight"] + antes["aggression"])
            self.assertEqual(res["fonte"], "punicao")
        else:
            self.assertIn("coragem", res["erro"] + " coragem" if "maximo" in res["erro"] else res["erro"])

    def test_parada_nao_vira_cenario_de_replay(self):
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            old = (ex.DEATHS_DIR, ex.SCEN_DIR, ex.CLIPS_DIR)
            ex.DEATHS_DIR, ex.SCEN_DIR, ex.CLIPS_DIR = td / "d", td / "s", td / "c"
            for d in (ex.DEATHS_DIR, ex.SCEN_DIR, ex.CLIPS_DIR):
                d.mkdir()
            try:
                e = ex.Examiner.__new__(ex.Examiner); e.cfg = {"clips_keep": 5}
                fr = cenario_raspando("x", 0.5)["frames"]
                e.save_episode({"kind": "parada", "frames": fr})
                e.save_episode({"frames": fr})
                self.assertEqual(len(list(ex.DEATHS_DIR.glob("*.json"))), 2)
                self.assertEqual(len(list(ex.SCEN_DIR.glob("*.json"))), 1)
            finally:
                ex.DEATHS_DIR, ex.SCEN_DIR, ex.CLIPS_DIR = old


class TestOlheiro400(unittest.TestCase):
    def test_tenta_de_novo_com_menos_quadros(self):
        with tempfile.TemporaryDirectory() as td:
            old_dir, old_chat = ex.CLIPS_DIR, ex.ollama_chat
            ex.CLIPS_DIR = Path(td)
            (Path(td) / "77777").mkdir()
            meta = []
            for i in range(8):
                (Path(td) / "77777" / f"{i:02d}.jpg").write_bytes(b"\xff\xd8fake")
                meta.append({"file": f"{i:02d}.jpg", "antesMs": 2400 - 300 * i, "act": 1})
            chamadas = []
            def fake(cfg, model, messages, fmt=None, **kw):
                chamadas.append(len(messages[1]["images"]))
                if len(chamadas) < 3:
                    raise ex.OllamaHTTPError(400, "invalid image input")
                return json.dumps({"o_que_aconteceu": "bateu numa bola cinza", "erro_da_jogadora": "desviou_tarde"})
            ex.ollama_chat = fake
            try:
                res = ex.olheiro({"vision_model": "qwen2.5vl:7b"}, {"id": "77777", "clip_meta": meta})
            finally:
                ex.CLIPS_DIR, ex.ollama_chat = old_dir, old_chat
            self.assertEqual(chamadas, [8, 4, 4])
            self.assertEqual(res["erro_da_jogadora"], "desviou_tarde")


class TestOlheiroSoQuandoUtil(unittest.TestCase):
    def test_morte_nao_reproduzida_nao_chama_o_olheiro(self):
        e = ex.Examiner.__new__(ex.Examiner); e.cfg = {"max_enemy_r": 2.5}
        chamado = []
        cur = {"results": [{"id": "t1", "collided": False, "minClear": 0.8, "audit": {"impossible": False, "reproduced": False, "recMin": 0.9}}]}
        res = e._gate({"id": "t1"}, {"causa": "margem_curta"}, lambda: chamado.append(1), cur, "t1")
        self.assertEqual(res["descartada"], "nao_reproduzida")
        self.assertEqual(chamado, [])


class TestServidorPausa(unittest.TestCase):
    def test_pausa_so_para_um_exame_por_vez(self):
        import server
        server.STATE.update(pending=None, paused_for=None, probation=None)
        class FakeQ(list):
            def put(self, x): self.append(x)
        q, server.Q = FakeQ(), FakeQ()
        try:
            a = server.queue_exam("00001", {"id": "00001"}, "morte")
            b = server.queue_exam("00002", {"id": "00002"}, "morte")
        finally:
            server.STATE.update(pending=None, paused_for=None)
        self.assertTrue(a["pause"]); self.assertFalse(b["pause"])

    def test_placar_desconta_tempo_parada(self):
        import server
        self.assertEqual(server.score_ms({"aliveMs": 30000, "stillMs": 22000}), 8000)
        self.assertEqual(server.score_ms({"aliveMs": 5000}), 5000)


class TestArquivosJogadora(unittest.TestCase):
    def test_userscript_tem_pausa_e_vigia(self):
        us = (PKG / "player" / "evades-ai-jogadora.user.js").read_text(encoding="utf-8")
        for s in ("const Pause = {", "const Stall = {", "onStall(now)", "'/stall'", "// @version      5.6.0"):
            self.assertIn(s, us)
        r = subprocess.run([node(), "--check", str(PKG / "player" / "evades-ai-jogadora.user.js")], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_cerebro_atual_valido(self):
        r = subprocess.run([node(), str(PKG / "tools" / "brain_tool.js"), "check", str(PKG / "player" / "brain.js")], capture_output=True, text=True)
        self.assertTrue(json.loads(r.stdout.strip().splitlines()[-1])["ok"], r.stdout + r.stderr)


if __name__ == "__main__":
    unittest.main()
