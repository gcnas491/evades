"""v5.7: conversar com a Examinadora pelo painel; pedidos de mudanca passam pelo juiz antes de entrar."""
import json, sys, tempfile, unittest
from pathlib import Path

PKG = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PKG / "examiner"))
import examiner as ex
import versions


class Base(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.old = (ex.CHAT_FILE, ex.ollama_chat, ex.load_scenarios, ex.versions.promote, ex.VISION.promote)
        ex.CHAT_FILE = Path(self.td.name) / "chat.jsonl"
        ex.load_scenarios = lambda cfg, exclude_id=None: []
        self.promovido = {}
        ex.versions.promote = lambda code, info: self.promovido.update(mod="brain", code=code, info=info) or 901
        ex.VISION.promote = lambda code, info: self.promovido.update(mod="vision", code=code, info=info) or 902
        self.e = ex.Examiner.__new__(ex.Examiner); self.e.cfg = ex.load_config(); self.e.busy = False

    def tearDown(self):
        ex.CHAT_FILE, ex.ollama_chat, ex.load_scenarios, ex.versions.promote, ex.VISION.promote = self.old
        self.td.cleanup()

    def respostas(self, *rs):
        fila = list(rs)
        def fake(cfg, model, messages, fmt=None, **kw):
            self.ultimas = messages
            return json.dumps(fila.pop(0))
        ex.ollama_chat = fake

    def falar(self, msg):
        ex.chat_add("voce", msg)
        return self.e.chat(msg, {"mortes_nesta_sessao": 3})


class TestChat(Base):
    def test_pergunta_nao_muda_nada(self):
        self.respostas({"resposta": "Ela morre mais por reacao tardia.", "modulo": "nenhum", "mudancas": {}})
        res = self.falar("por que ela esta morrendo?")
        self.assertFalse(res["ok"]); self.assertEqual(self.promovido, {})
        h = ex.chat_history()
        self.assertEqual([m["de"] for m in h], ["voce", "examinadora"])
        self.assertIn("reacao tardia", h[-1]["texto"])

    def test_pedido_no_cerebro_passa_no_juiz_e_entra(self):
        atual = ex.read_block_values(versions.read_brain(), "OVERRIDES")
        novo = round(min(ex.TRAINING_LIMITS["hardMargin"][1], atual["hardMargin"] + 0.03), 3)
        self.respostas({"resposta": "Vou deixar ela desviar um pouco mais cedo.", "modulo": "cerebro",
                        "motivo": "desviar mais cedo", "mudancas": {"hardMargin": novo}})
        res = self.falar("deixa ela desviar mais cedo")
        self.assertTrue(res["ok"], ex.chat_history()[-1])
        self.assertEqual(self.promovido["mod"], "brain")
        self.assertEqual(ex.read_block_values(self.promovido["code"], "OVERRIDES")["hardMargin"], novo)
        self.assertTrue(ex.chat_history()[-1]["mudou"])

    def test_rejeitado_tenta_de_novo_e_explica(self):
        self.respostas({"resposta": "ok", "modulo": "cerebro", "mudancas": {"naoExiste": 3}},
                       {"resposta": "Nao da para fazer isso so com os numeros.", "modulo": "nenhum", "mudancas": {}})
        res = self.falar("faz ela pular")
        self.assertFalse(res["ok"]); self.assertEqual(self.promovido, {})
        self.assertIn("REJEITOU", self.ultimas[-1]["content"])
        self.assertIn("Nada foi mudado", ex.chat_history()[-1]["texto"])

    def test_historico_vai_junto(self):
        ex.chat_add("voce", "primeira"); ex.chat_add("examinadora", "resposta 1")
        self.respostas({"resposta": "certo", "modulo": "nenhum"})
        self.falar("segunda")
        conteudos = [m["content"] for m in self.ultimas]
        self.assertIn("primeira", conteudos); self.assertIn("resposta 1", conteudos)
        self.assertEqual(conteudos[-1], "segunda")
        self.assertEqual(conteudos.count("segunda"), 1)

    def test_ollama_desligado(self):
        def fake(*a, **k): raise OSError("recusado")
        ex.ollama_chat = fake
        self.assertFalse(self.falar("oi")["ok"])
        self.assertIn("Ollama", ex.chat_history()[-1]["texto"])
        self.assertFalse(self.e.busy)


class TestServidorChat(unittest.TestCase):
    def test_painel_tem_chat(self):
        html = (PKG / "examiner" / "painel.html").read_text(encoding="utf-8")
        self.assertIn("Conversar com a Examinadora", html); self.assertIn("/api/chat", html)

    def test_servidor_tem_rotas(self):
        import server
        self.assertTrue(hasattr(server, "chat_worker")); self.assertTrue(hasattr(server, "EXAM_LOCK"))


if __name__ == "__main__":
    unittest.main()
