"""Diagnostico heuristico da morte a partir da caixa-preta (so dados de pixels).
Da ao modelo local uma pista forte do 'por que' antes dele propor a mudanca."""
import math

ACT = ["parado", "direita", "dir-baixo", "baixo", "esq-baixo", "esquerda", "esq-cima", "cima", "dir-cima"]

def _speed(e):
    return math.hypot(e.get("vx", 0), e.get("vy", 0))

def diagnose(ep):
    fr = [f for f in ep.get("frames", []) if isinstance(f.get("near"), list)]
    if len(fr) < 3:
        return {"causa": "sem_dados", "texto": "Caixa-preta vazia ou curta demais (IA ligada ha pouco tempo?).", "sinais": {}}
    tail = fr[-25:]  # ~0.6 s finais
    last = fr[-1]
    v = max(0.1, last.get("v", 5))
    # o inimigo que matou: o mais proximo nos ultimos ~0.4 s (o ultimo quadro pode ja ser pos-teletransporte)
    cands = [(e.get("d", 99), e) for f in fr[-15:] for e in f["near"]]
    killer = min(cands, key=lambda c: c[0])[1] if cands else None
    k_speed = _speed(killer) if killer else 0
    wall_ratio = sum(sum(f.get("walls", [])) for f in tail) / max(1, 8 * len(tail))
    emerg_ratio = sum(f.get("emg", 0) for f in tail) / len(tail)
    blocked_all = sum(1 for f in tail if f.get("costs") and min(f["costs"]) >= 2200) / len(tail)
    clr = [f.get("clr", 99) for f in fr[-45:]]
    drop_frames = next((i for i, c in enumerate(clr) if c < 0.6), None)
    late = drop_frames is not None and drop_frames > len(clr) - 10
    switches = sum(1 for a, b in zip(tail, tail[1:]) if a["act"] != b["act"])
    idle = sum(1 for f in tail if f["act"] == 0) / len(tail)
    many = sum(1 for e in last["near"] if e.get("d", 99) < 2.0)
    unseen = killer is None or (killer.get("d", 99) > 1.5)

    s = {"vel_jogador": round(v, 2), "vel_inimigo_mais_proximo": round(k_speed, 2),
         "razao_vel": round(k_speed / v, 2), "paredes_perto": round(wall_ratio, 2),
         "emergencia": round(emerg_ratio, 2), "sem_saida": round(blocked_all, 2),
         "trocas_direcao": switches, "parado": round(idle, 2), "inimigos_a_2_tiles": many,
         "folga_final": last.get("clr"), "acao_final": ACT[last["act"]] if 0 <= last["act"] < 9 else "?"}

    if unseen:
        causa, txt = "nao_visto", "O inimigo que matou nao estava (ou estava longe) na deteccao por pixels: provavel falha de visao, inimigo pequeno/escuro ou vindo de fora da camera."
    elif blocked_all > 0.5 and wall_ratio > 0.25:
        causa, txt = "encurralado_parede", "Ficou sem saida encostada na parede: todas as direcoes davam colisao nos ultimos instantes."
    elif blocked_all > 0.5:
        causa, txt = "cercado", "Todas as direcoes ja davam colisao: entrou cedo demais numa regiao com varios inimigos."
    elif k_speed > v * 1.6:
        causa, txt = "inimigo_rapido", f"Inimigo bem mais rapido que a Jogadora ({k_speed:.1f} vs {v:.1f} tiles/s): reacao/margem insuficientes para dasher/acelerado."
    elif late:
        causa, txt = "reacao_tardia", "A folga caiu de segura para colisao em menos de ~0.25 s: horizonte de previsao curto ou margem pequena."
    elif idle > 0.5:
        causa, txt = "parada", "Ficou parada a maior parte do tempo final e foi alcancada."
    elif switches > 8:
        causa, txt = "indecisa", "Trocou de direcao muitas vezes no final (oscilacao entre rotas)."
    elif wall_ratio > 0.3:
        causa, txt = "corredor_estreito", "Morreu em corredor estreito/perto de paredes, com pouco espaco lateral."
    else:
        causa, txt = "margem_curta", "Desvio no limite: a margem de seguranca foi pequena para o inimigo que bateu."
    return {"causa": causa, "texto": txt, "sinais": s}

def summarize_frames(ep, n=10):
    """Resumo compacto dos ultimos instantes para o prompt (cabe no contexto de 12k)."""
    fr = [f for f in ep.get("frames", []) if isinstance(f.get("near"), list)]
    if not fr:
        return "(sem quadros)"
    pick = fr[-n * 3::3][-n:]
    t_end = fr[-1]["t"]
    out = []
    for f in pick:
        ens = "; ".join(f"({e['x']:+.1f},{e['y']:+.1f}) r{e['r']:.2f} v({e['vx']:+.1f},{e['vy']:+.1f}) folga{e['d']:.2f}" for e in f["near"][:3])
        w = "".join(str(x) for x in f.get("walls", []))
        out.append(f"t{f['t'] - t_end:+5d}ms acao={ACT[f['act']]:<9} folga={f['clr']:<5} emerg={f['emg']} paredes[D,DB,B,EB,E,EC,C,DC]={w} inimigos: {ens}")
    return "\n".join(out)

# Ajuste numerico de reserva quando o modelo nao entrega patch valido.
HEURISTIC = {
    "nao_visto": {"visionRadiusPadding": +0.03, "softRange": +0.10},
    "encurralado_parede": {"wallRepelWeight": +0.6, "wallRepelRange": +0.10, "edgeWeight": +0.4},
    "cercado": {"softRange": +0.15, "softWeight": +0.4, "aggression": -0.05},
    "inimigo_rapido": {"fastEnemyPad": +0.05, "t1": +0.02, "hardMargin": +0.03},
    "reacao_tardia": {"t2": +0.06, "softRange": +0.12, "hardMargin": +0.02},
    "parada": {"goalWeight": +0.5, "aggression": +0.04},
    "parada_longa": {"goalWeight": +0.6, "aggression": +0.04},  # v5.6: punicao por ficar sem sair do lugar
    "indecisa": {"switchPenalty": +0.08, "reversePenalty": +0.15},
    "corredor_estreito": {"wallRepelWeight": +0.4, "visionRadiusPadding": -0.01},
    "margem_curta": {"hardMargin": +0.03, "softWeight": +0.3},
}
