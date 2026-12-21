'use strict';
/* v9.7 — SIMULADOR DE SERVIDOR (caminho entre a Jogadora e o mundo)
 * O mundo do simulador faz o papel do servidor. Entre ele e a Jogadora fica uma "rede" de mentira:
 *   ida (tecla -> servidor): metade do ping + variação. O servidor só troca de tecla quando ela CHEGA;
 *       até lá continua com a anterior (como segurar o WASD com atraso).
 *   volta (quadro -> tela): metade do ping + variação. A Jogadora decide olhando o quadro que já
 *       chegou, não o de agora.
 *   pacote atrasado: de vez em quando uma mensagem precisa ser reenviada (+1 ping). A ordem nunca
 *       troca (a conexão é em ordem, como um WebSocket).
 *   pico de lag: às vezes o atraso sobe muito por um tempo.
 *   quadro perdido: a tela não atualiza naquele quadro (a Jogadora segue com o que tinha).
 * Tudo em ticks do simulador (60 por segundo) e com sorteio pela semente: a mesma semente dá a mesma
 * rede, então a banca continua comparável entre versões. */

const PERFIS_PADRAO = {
  //          ping = ida e volta (ms); variacao = desvio (ms); perda = mensagens reenviadas; pico = chance por mensagem
  local:    { ping: 0,   variacao: 0,  perda: 0,     perda_quadro: 0.01, pico: 0,     pico_ms: 0,   pico_dur_ms: 0 },
  lan:      { ping: 20,  variacao: 5,  perda: 0,     perda_quadro: 0.02, pico: 0.0003,pico_ms: 80,  pico_dur_ms: 300 },
  remoto:   { ping: 125, variacao: 20, perda: 0.005, perda_quadro: 0.03, pico: 0.001, pico_ms: 250, pico_dur_ms: 600 },
  estresse: { ping: 220, variacao: 60, perda: 0.02,  perda_quadro: 0.06, pico: 0.003, pico_ms: 400, pico_dur_ms: 900 },
};
const PESOS_PADRAO = { local: 0.2, lan: 0.3, remoto: 0.35, estresse: 0.15 };
const MS_POR_TICK = 1000 / 60;

function rng(semente) {   // mulberry32
  let a = (semente >>> 0) || 1;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

class Link {
  constructor(nome, perfil, semente, a0 = 0) {
    this.nome = nome; this.P = Object.assign({}, PERFIS_PADRAO.local, perfil || {});
    this.r = rng(semente); this.idaFila = []; this.srvA = a0 | 0; this.ultIda = -1e9; this.ultVolta = -1e9;
    this.picoAte = -1; this.voltaFila = []; this.atual = null;
    this.n = 0; this.msSoma = 0; this.msMax = 0; this.reenvios = 0; this.picos = 0; this.quadrosPerdidos = 0;
  }
  _gauss() { let u = 0, v = 0; while (!u) u = this.r(); while (!v) v = this.r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  /* atraso de UMA mensagem (ms), num certo tick */
  _uma(tick) {
    const P = this.P; let ms = P.ping / 2 + this._gauss() * P.variacao / 2;
    if (P.perda > 0 && this.r() < P.perda) { ms += P.ping + 30; this.reenvios++; }
    if (tick < this.picoAte) ms += P.pico_ms;
    else if (P.pico > 0 && this.r() < P.pico) { this.picoAte = tick + Math.round(P.pico_dur_ms / MS_POR_TICK); ms += P.pico_ms; this.picos++; }
    ms = Math.max(0, ms); this.n++; this.msSoma += ms; this.msMax = Math.max(this.msMax, ms);
    return ms;
  }
  /* a Jogadora apertou a tecla `a` no tick `tick` */
  enviar(a, tick) {
    if (this.P.ping <= 0 && this.P.variacao <= 0 && !this.P.pico) { this.idaFila.push({ chega: tick, a }); return; }
    let chega = tick + Math.round(this._uma(tick) / MS_POR_TICK);
    chega = Math.max(chega, this.ultIda); this.ultIda = chega;   // em ordem
    this.idaFila.push({ chega, a });
  }
  _aplicar(t) { while (this.idaFila.length && this.idaFila[0].chega <= t) this.srvA = this.idaFila.shift().a; }
  /* como o servidor avança `ticks` a partir de `tick`: trechos [{ acao, ticks }] (a tecla muda quando chega) */
  trechos(tick, ticks) {
    const fim = tick + ticks, out = [];
    let t = tick; this._aplicar(t);
    while (t < fim) {
      const prox = this.idaFila.length ? Math.min(fim, Math.max(t + 1, this.idaFila[0].chega)) : fim;
      const u = out[out.length - 1];
      if (u && u.acao === this.srvA) u.ticks += prox - t; else out.push({ acao: this.srvA, ticks: prox - t });
      t = prox; this._aplicar(t);
    }
    return out;
  }
  /* um quadro saiu do servidor no tick `tick` (já passado pelos olhos): quando ele aparece na tela? */
  saiu(item, tick) {
    if (this.r() < this.P.perda_quadro) { this.quadrosPerdidos++; return; }
    let mostra = tick + Math.round(this._uma(tick) / MS_POR_TICK);
    mostra = Math.max(mostra, this.ultVolta); this.ultVolta = mostra;
    item.mostra = mostra; this.voltaFila.push(item);
  }
  /* o que a tela mostra no tick `tick` (o quadro mais novo que já chegou) */
  tela(tick) {
    while (this.voltaFila.length && this.voltaFila[0].mostra <= tick) this.atual = this.voltaFila.shift();
    return this.atual;
  }
  resumo() {
    return { perfil: this.nome, ping: this.P.ping, medio: this.n ? Math.round(this.msSoma / this.n * 2) : 0, max: Math.round(this.msMax * 2),
      reenvios: this.reenvios, picos: this.picos, quadrosPerdidos: this.quadrosPerdidos };
  }
}

/* sorteia um perfil pelos pesos */
function sortearPerfil(pesos, r = Math.random) {
  const e = Object.entries(pesos || PESOS_PADRAO).filter(([, w]) => w > 0);
  const tot = e.reduce((a, [, w]) => a + w, 0); let x = r() * tot;
  for (const [n, w] of e) { x -= w; if (x <= 0) return n; }
  return e.length ? e[e.length - 1][0] : 'local';
}

module.exports = { Link, PERFIS_PADRAO, PESOS_PADRAO, sortearPerfil, rng };
