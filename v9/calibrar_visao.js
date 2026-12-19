#!/usr/bin/env node
/* v9 etapa 2 — calibração da visão em pixels.
 *   node v9/calibrar_visao.js [--quadros data/v9/quadros] [--reais data/v9/reais] [--visao caminho/vision.js]
 * Passa os quadros DESENHADOS pelo simulador e os quadros REAIS (clipes do laboratório) pela
 * MESMA visão da Jogadora (player/vision.js, sem mudar uma linha) e compara:
 *   - nos desenhados (onde sabemos a verdade): inimigos achados, falsos, pellets confundidos,
 *     erro de raio e de posição, acerto da parede, tempo por quadro;
 *   - desenhados x reais: quantos inimigos por quadro e tamanhos que a visão acha.
 * Regra fixa: a visão recebe SÓ { data, w, h }. A verdade (.json) só é lida para dar a nota. */
'use strict';
const fs = require('fs'), path = require('path');
const SQ = Math.SQRT1_2, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const FORBIDDEN = /\b(game|window|document|globalThis|self|top|parent|fetch|XMLHttpRequest|eval|Function|import|require|localStorage|sessionStorage|indexedDB|WebSocket|Worker|setTimeout|setInterval|deathCounter|inMenu|process|constructor|prototype|__proto__)\b/;
const stripComments = c => c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const RAIZ = path.resolve(__dirname, '..');

function acharVisao() {
  const dado = arg('--visao');
  if (dado) return path.resolve(dado);
  const pastas = fs.readdirSync(RAIZ).filter(d => /^local-trainer-v\d/.test(d) && !/quebrado/.test(d))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const d of pastas) { const p = path.join(RAIZ, d, 'player', 'vision.js'); if (fs.existsSync(p)) return p; }
  throw new Error('não achei player/vision.js em nenhuma pasta local-trainer-v*');
}
function carregarVisao(p) {
  const code = fs.readFileSync(p, 'utf8');
  const bad = stripComments(code).match(FORBIDDEN);
  if (bad) throw new Error('vision.js tem token proibido: ' + bad[0]);
  const mod = new Function('lib', code)({ SQ, clamp });
  if (typeof mod.detect !== 'function' || typeof mod.wallProbeFactory !== 'function') throw new Error('vision.js não devolveu detect/wallProbeFactory');
  return mod;
}
/* O único objeto que a visão recebe. Teste automático: não pode ter mais nada. */
function quadroSoPixels(buf, w, h) {
  const f = Object.freeze({ data: new Uint8ClampedArray(buf.buffer, buf.byteOffset, buf.length), w, h });
  if (Object.keys(f).join() !== 'data,w,h') throw new Error('a visão recebeu algo além dos pixels');
  return f;
}
/* mesmo filtro do userscript: a bolha da própria Jogadora (corpo, nome) não é inimigo */
function inimigosVistos(V, f, ppt) {
  const pcx = f.w / 2, pcy = f.h / 2, t0 = process.hrtime.bigint();
  const blobs = V.detect(f, ppt);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const out = [];
  for (const b of blobs) {
    const rx = (b.cx - pcx) / ppt, ry = (b.cy - pcy) / ppt, r = b.r / ppt, dc = Math.hypot(rx, ry);
    if (r < 0.16 || dc < 0.6 || dc < 0.3 * r) continue;
    out.push(b);
  }
  return { out, ms };
}
const med = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const media = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const r3 = v => v == null ? null : Math.round(v * 1000) / 1000;
function faixas(rs) {
  const b = { 'ate_0.3': 0, '0.3_0.7': 0, '0.7_1.5': 0, '1.5_mais': 0 };
  for (const r of rs) b[r < 0.3 ? 'ate_0.3' : r < 0.7 ? '0.3_0.7' : r < 1.5 ? '0.7_1.5' : '1.5_mais']++;
  const n = rs.length || 1; for (const k in b) b[k] = r3(b[k] / n); return b;
}

function desenhados(V, pasta) {
  const ind = JSON.parse(fs.readFileSync(path.join(pasta, 'indice.json'), 'utf8'));
  const S = { quadros: 0, inimigos: 0, achados: 0, falsos: 0, pellets_confundidos: 0, erroPos: [], erroRaio: [], ms: [],
    parede_amostras: 0, parede_certas: 0, parede_falso_bloqueio: 0, parede_falso_livre: 0, porQuadro: [], raios: [], porArea: {} };
  for (const q of ind.quadros) {
    const buf = fs.readFileSync(path.join(pasta, q.arquivo + '.rgba'));
    const f = quadroSoPixels(buf, ind.w, ind.h), ppt = ind.ppt;
    const { out, ms } = inimigosVistos(V, f, ppt);           // 1) visão só com pixels
    const T = JSON.parse(fs.readFileSync(path.join(pasta, q.arquivo + '.json'), 'utf8'));  // 2) só agora a verdade
    S.quadros++; S.ms.push(ms); S.porQuadro.push(out.length); for (const b of out) S.raios.push(b.r / ppt);
    const A = S.porArea[T.area] || (S.porArea[T.area] = { inimigos: 0, achados: 0, falsos: 0 });
    // só conta inimigos inteiros na tela, fora da HUD de baixo
    const reais = T.inimigos.filter(e => !e.pellet && !e.inofensivo && e.cx - e.r >= 0 && e.cy - e.r >= 0 && e.cx + e.r <= ind.w && e.cy + e.r <= ind.h * 0.85
      && Math.hypot(e.cx - ind.w / 2, e.cy - ind.h / 2) / ppt >= 0.6);
    const pellets = T.inimigos.filter(e => e.pellet);
    const usado = new Set();
    for (const e of reais) {
      let best = -1, bd = Infinity;
      out.forEach((b, i) => { if (usado.has(i)) return; const d = Math.hypot(b.cx - e.cx, b.cy - e.cy); if (d < bd) { bd = d; best = i; } });
      S.inimigos++; A.inimigos++;
      if (best >= 0 && bd <= Math.max(e.r, 0.5 * ppt)) {
        usado.add(best); S.achados++; A.achados++;
        S.erroPos.push(bd / ppt); S.erroRaio.push((out[best].r - e.r) / ppt);
      }
    }
    out.forEach((b, i) => {
      if (usado.has(i)) return;
      if (b.cy > ind.h * 0.85) return; // HUD de baixo: a visão pode ver, não conta como erro
      const casa = T.inimigos.some(e => Math.hypot(b.cx - e.cx, b.cy - e.cy) <= Math.max(e.r, 0.5 * ppt));
      const pel = pellets.some(e => Math.hypot(b.cx - e.cx, b.cy - e.cy) <= Math.max(e.r * 2, 0.4 * ppt));
      if (pel) S.pellets_confundidos++; else if (!casa) { S.falsos++; A.falsos++; }
    });
    const wp = V.wallProbeFactory(f, ppt, T.jogador[0], T.jogador[1]);
    for (const [tx, ty, bate] of T.paredes) {
      const vis = !!wp(tx, ty); S.parede_amostras++;
      if (vis === bate) S.parede_certas++; else if (vis) S.parede_falso_bloqueio++; else S.parede_falso_livre++;
    }
  }
  const porArea = {};
  for (const [a, v] of Object.entries(S.porArea)) porArea[a] = { acerto: r3(v.achados / Math.max(1, v.inimigos)), falsos_por_quadro: r3(v.falsos / Math.max(1, S.quadros / Object.keys(S.porArea).length)) };
  const piores = Object.entries(porArea).sort((x, y) => x[1].acerto - y[1].acerto).slice(0, 5).map(([a, v]) => ({ area: +a, ...v }));
  return {
    quadros: S.quadros, ppt: ind.ppt,
    acerto_inimigos: r3(S.achados / Math.max(1, S.inimigos)),
    falsos_por_quadro: r3(S.falsos / Math.max(1, S.quadros)),
    pellets_confundidos_por_quadro: r3(S.pellets_confundidos / Math.max(1, S.quadros)),
    erro_posicao_tiles_mediana: r3(med(S.erroPos)), erro_raio_tiles_medio: r3(media(S.erroRaio)),
    acerto_parede: r3(S.parede_certas / Math.max(1, S.parede_amostras)),
    parede_falso_bloqueio: r3(S.parede_falso_bloqueio / Math.max(1, S.parede_amostras)),
    parede_falso_livre: r3(S.parede_falso_livre / Math.max(1, S.parede_amostras)),
    ms_por_quadro_mediana: r3(med(S.ms)),
    inimigos_vistos_por_quadro_mediana: med(S.porQuadro), raios_vistos: faixas(S.raios),
    piores_areas: piores,
  };
}

function reais(V, pasta) {
  const ind = JSON.parse(fs.readFileSync(path.join(pasta, 'indice.json'), 'utf8'));
  const porQuadro = [], raios = [], ms = [];
  for (const q of ind.quadros) {
    const buf = fs.readFileSync(path.join(pasta, q.arquivo + '.rgba'));
    const f = quadroSoPixels(buf, q.w, q.h), ppt = 32 * q.w / 1280;   // mesma câmera do jogo: 1280 px = 40 tiles
    const { out, ms: t } = inimigosVistos(V, f, ppt);
    ms.push(t); porQuadro.push(out.filter(b => b.cy <= q.h * 0.85).length); for (const b of out) raios.push(b.r / ppt);
  }
  return { quadros: ind.quadros.length, inimigos_vistos_por_quadro_mediana: med(porQuadro), raios_vistos: faixas(raios), ms_por_quadro_mediana: r3(med(ms)) };
}

function main() {
  const pVis = acharVisao(), V = carregarVisao(pVis);
  const pQ = path.resolve(arg('--quadros', path.join(RAIZ, 'data', 'v9', 'quadros')));
  const pR = path.resolve(arg('--reais', path.join(RAIZ, 'data', 'v9', 'reais')));
  const rel = { quando: new Date().toISOString(), visao: path.relative(RAIZ, pVis), regra_so_pixels: 'ok' };
  if (fs.existsSync(path.join(pQ, 'indice.json'))) rel.desenhados = desenhados(V, pQ);
  if (fs.existsSync(path.join(pR, 'indice.json'))) rel.reais = reais(V, pR);
  if (rel.desenhados && rel.reais) {
    const d = rel.desenhados.raios_vistos, r = rel.reais.raios_vistos;
    rel.diferenca_tamanhos = r3(Object.keys(d).reduce((s, k) => s + Math.abs(d[k] - r[k]), 0) / 2);  // 0 = iguais, 1 = nada a ver
    rel.veredito = rel.diferenca_tamanhos < 0.25 ? 'desenho parecido com a tela real' : 'desenho ainda diferente da tela real: ajustar cores/tamanhos';
  }
  const saida = path.join(RAIZ, 'data', 'v9', 'calibracao.json');
  fs.mkdirSync(path.dirname(saida), { recursive: true });
  fs.writeFileSync(saida, JSON.stringify(rel, null, 2));
  console.log(JSON.stringify({ teste: 'calibracao', ...rel }));
}
main();
