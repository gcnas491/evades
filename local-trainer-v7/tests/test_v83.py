"""v8.3: premios travados por algumas rodadas e a Examinadora nao repete teste feito 3 vezes."""
import json, sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_v8 import Base, nm, pm

class TestV83(Base):
    def test_premios_travados_no_comeco(self):
        self.cfg["pop_trava_premios_rodadas"] = 10
        P = self.pop()
        self.assertTrue(P.premios_travados())
        self.assertEqual(P.st["trava_premios_ate"], 10)
        for _ in range(200):
            mud = P._sorteio_novo(P.slots[0].tcfg)
            self.assertFalse(set(mud) & set(pm.PREMIOS), mud)
        P.st["rodada"] = 10
        self.assertFalse(P.premios_travados())
        self.assertIn("r_avanco", P.chaves_livres())

    def test_trava_so_na_primeira_vez(self):
        P = self.pop()
        P.st["rodada"] = 30; P.st["trava_premios_ate"] = 12; P._save()
        P2 = self.pop()
        self.assertEqual(P2.st["trava_premios_ate"], 12)      # reabrir o servidor nao trava de novo
        self.assertFalse(P2.premios_travados())

    def test_examinadora_nao_mexe_em_premio_travado(self):
        vistos = []
        def ask(m):
            vistos.append(m)
            return json.dumps({"analise": "x", "mudancas": {"r_morte": 2.5}})
        P = self.pop(ask=ask)
        mud, _ = P._pedir_mudancas(0, [])
        self.assertIsNone(mud)                                  # so pediu premio travado: vai sorteado
        self.assertIn("TRAVADOS", vistos[0][0]["content"])
        self.assertNotIn("r_morte", json.loads(vistos[0][1]["content"])["ajustes_da_campea"])

    def test_teste_repetido_3_vezes_fica_proibido(self):
        P = self.pop()
        P.st["trava_premios_ate"] = 0
        base = P.slots[0].tcfg
        mud = {"taxa_aprendizado": float(base["taxa_aprendizado"]) * 0.5}
        a = pm.assinatura(base, mud)
        P.st["testes"] = [{"assinatura": a, "resultado": "funcionou"}] * 2
        self.assertNotIn(a, P._falhas())
        P.st["testes"].append({"assinatura": a, "resultado": "funcionou"})
        self.assertIn(a, P._falhas())
        P.ask = lambda m: json.dumps({"analise": "x", "mudancas": mud})
        got, analise = P._pedir_mudancas(0, [])
        self.assertIsNone(got)
        self.assertIn("3 vezes", analise)
        for _ in range(100):
            self.assertNotEqual(pm.assinatura(base, P._sorteio_novo(base)), a)

    def test_falha_antiga_continua_proibida(self):
        P = self.pop()
        P.st["testes"] = [{"assinatura": "gamma+", "resultado": "falhou"}] + [{"assinatura": f"x{i}+", "resultado": "funcionou"} for i in range(40)]
        self.assertIn("gamma+", P._falhas())                   # antes so olhava os ultimos 12

    def test_resumo_mostra_trava(self):
        P = self.pop()
        r = P.resumo()
        self.assertTrue(r["premios_travados"])
        self.assertIn("testes_proibidos", r)

if __name__ == "__main__":
    unittest.main()
