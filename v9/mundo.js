'use strict';
/* v9 etapas 4 e 5 — UM MUNDO de treino (roda numa thread própria).
 *  - a Jogadora vê SÓ os pixels (olhos.js = visão e rastreio do Tampermonkey) e decide com a rede dela;
 *  - a Professora Vidente (no simulador) diz o que ela faria em cada quadro: isso vira o exemplo;
 *  - imitação: a Professora joga e a rede copia; DAgger: a rede joga e a Professora corrige;
 *  - morte: rebobina ~2 s, a Professora mostra a saída (aula da morte, peso maior) e a Jogadora tenta
 *    sair sozinha (até 3 vezes). Depois a vida recomeça na área 1;
 *  - banca: a rede joga sozinha, sem ajuda, em sementes fixas (a prova que decide a campeã).
 *  v9.7: entre a Jogadora e o mundo há um simulador de servidor (servidor.js): ping, variação, reenvio,
 *  picos de lag e quadros perdidos, com perfis local / lan / remoto / estresse. */
const { parentPort, workerData: D } = require('worker_threads');
const path = require('path');
const { Sim } = require('./sim.js');
const { criarOlhos } = require('./olhos.js');
const { Link, PERFIS_PADRAO, PESOS_PADRAO, sortearPerfil } = require('./servidor.js');   // v9.7
const NE = require(path.join(D.lt, 'player', 'neural.js'));

const TICKS = D.ticks || 6;                 // 6 ticks = 100 ms por decisão
const olhos = criarOlhos(D.lt);
const sim = new Sim(D.exe, ['--cada', String(TICKS), '--futuros', String(D.futuros || 2), '--feixe', String(D.feixe || 3), '--calmo', String(D.calmo == null ? 6 : D.calmo)]);
let rede = NE.deserialize(D.rede) || NE.newNet(), versao = D.versao || 0;
let beta = 1, modo = D.modo || 'treino', parar = false, overlay = true, pausado = false;
let foco = false, reinicio = false, areaInicial = 1;   // v9.4: tela grande, "todas para a área N"
let fila = [];                               // tarefas da banca
// v9.6: painel aberto? (sem ninguém olhando, os mundos visíveis param de desenhar e correm no máximo)
let painelAberto = true, lento = 1;
let curriculo = { frac: 0, areas: [] };       // vidas que começam nas áreas onde ela mais morre
let semProf = new Set(), pesoSemProf = 0.3;   // áreas onde nem a Professora passa: exemplos valem menos
const TREMOR = D.tremor == null ? 0.03 : +D.tremor;            // tranco da câmera (correção de posição do jogo)
const ALTURAS = Array.isArray(D.alturas) && D.alturas.length ? D.alturas : [405, 450];
// v9.7: simulador de servidor (ping, variação, reenvio, picos de lag, quadros perdidos)
const SERVIDOR = D.servidor !== false;
const PERFIS = Object.assign({}, PERFIS_PADRAO, D.perfis || {});
const PESOS_REDE = D.pesosRede || PESOS_PADRAO;
const SEGURAR = D.pesoSegurar == null ? 2 : +D.pesoSegurar;   // v9.7: tecla segurada quando outra é só um pouco melhor
function novoLink(perfil, semente, a0) {
  const nome = SERVIDOR ? (perfil || sortearPerfil(PESOS_REDE)) : 'local';
  return new Link(nome, PERFIS[nome] || PERFIS.local, semente, a0);
}
const sortear = l => l[(Math.random() * l.length) | 0];
const argmax = a => { let b = 0; for (let i = 1; i < a.length; i++) if (a[i] > a[b]) b = i; return b; };
const softmax = z => { let m = -Infinity; for (const q of z) m = Math.max(m, q); const p = z.map(q => Math.exp(q - m)); const s = p.reduce((a, b) => a + b, 0); return p.map(q => q / s); };
const dorme = ms => new Promise(r => setTimeout(r, ms));

parentPort.on('message', m => {
  if (m.tipo === 'rede') { const n = NE.deserialize(m.rede); if (n) { rede = n; versao = m.versao; } }
  else if (m.tipo === 'beta') beta = m.beta;
  else if (m.tipo === 'banca') fila.push(m);
  else if (m.tipo === 'overlay') overlay = !!m.on;
  else if (m.tipo === 'pausa') pausado = !!m.on;
  else if (m.tipo === 'parar') parar = true;
  else if (m.tipo === 'foco') foco = !!m.on;
  else if (m.tipo === 'area') { areaInicial = Math.max(1, Math.min(40, m.area | 0)); if (m.agora) reinicio = true; }
  else if (m.tipo === 'reiniciar') reinicio = true;
  else if (m.tipo === 'painel') painelAberto = !!m.on;
  else if (m.tipo === 'lento') lento = Math.max(0.1, Math.min(1, +m.f || 1));
  else if (m.tipo === 'curriculo') curriculo = { frac: +m.frac || 0, areas: m.areas || [] };
  else if (m.tipo === 'semprof') { semProf = new Set(m.areas || []); pesoSemProf = m.peso == null ? 0.3 : +m.peso; }
});

/* amostras saem em lotes (Float32Array transferido) */
let lote = { x: [], t: [], w: [], q: [], p: [] };
/* v9.6: o alvo não é só a tecla da Professora: são as NOTAS das 9 teclas (alvo suave), e o exemplo pesa
 * mais quando a diferença entre a melhor e as outras é grande (uma tecla salva, outra mata). */
function alvoSuave(notas, segurando) {
  if (!notas || notas.length !== 9) return null;
  const vivas = notas.filter(n => n > -1e5); if (!vivas.length) return null;
  const best = Math.max(...vivas), piso = best - 40;
  const c = notas.map(n => Math.max(n, piso));
  const e = c.map(n => Math.exp((n - best) / 6));
  // v9.7: jeito de gente: se a tecla que ela já segura é quase tão boa quanto a melhor, continua nela
  if (SEGURAR > 1 && segurando >= 0 && segurando < 9 && notas[segurando] > -1e5 && notas[segurando] >= best - 1.5) e[segurando] *= SEGURAR;
  const soma = e.reduce((a, b) => a + b, 0);
  const media = c.reduce((a, b) => a + b, 0) / 9;
  return { q: e.map(v => v / soma), peso: Math.max(0.25, Math.min(2, 0.25 + (best - media) / 15)) };
}
function exemplo(x, prof, aula, area, noVoid, segurando) {
  if (!x || D.modo === 'banca') return;
  const sv = alvoSuave(prof.notas, segurando);
  let peso = sv ? sv.peso : 1;
  if (!noVoid && semProf.has(area)) peso *= pesoSemProf;
  lote.x.push(x); lote.t.push(prof.a); lote.w.push(aula ? 1 : 0); lote.q.push(sv ? sv.q : null); lote.p.push(peso);
}
function enviarLote() {
  if (!lote.x.length) return;
  const n = lote.x.length, X = new Float32Array(n * NE.NIN), Q = new Float32Array(n * 9), P = Float32Array.from(lote.p);
  for (let i = 0; i < n; i++) { X.set(lote.x[i], i * NE.NIN); if (lote.q[i]) Q.set(lote.q[i], i * 9); else Q[i * 9 + lote.t[i]] = 1; }
  parentPort.postMessage({ tipo: 'amostras', j: D.j, n, x: X, t: Uint8Array.from(lote.t), w: Uint8Array.from(lote.w), q: Q, p: P }, [X.buffer, Q.buffer, P.buffer]);
  lote = { x: [], t: [], w: [], q: [], p: [] };
}
/* v9.6: tranco da câmera (o jogo de verdade corrige a posição pela rede e a tela pula uns pixels) */
function tremer(h) {
  const dx = ((Math.random() * 7) | 0) - 3, dy = ((Math.random() * 7) | 0) - 3; if (!dx && !dy) return h.px;
  const w = h.w, H = h.h, o = Buffer.alloc(h.px.length);
  for (let y = 0; y < H; y++) {
    const ys = Math.min(H - 1, Math.max(0, y + dy));
    const x0 = Math.max(0, -dx), x1 = Math.min(w, w - dx);          // destino x pega a origem x + dx
    h.px.copy(o, (y * w + x0) * 4, (ys * w + x0 + dx) * 4, (ys * w + x1 + dx) * 4);
    for (let x = 0; x < x0; x++) o.writeUInt32LE(h.px.readUInt32LE((ys * w) * 4), (y * w + x) * 4);
    for (let x = x1; x < w; x++) o.writeUInt32LE(h.px.readUInt32LE((ys * w + w - 1) * 4), (y * w + x) * 4);
  }
  return o;
}
/* v9.7: variação de cores por vida (domain randomization leve): brilho/contraste de cada canal mudam um
 * pouco, para os olhos não dependerem de um brilho exato. Só no treino; a banca vê as cores puras. */
const VAR_CORES = D.variarCores == null ? 0.03 : +D.variarCores;
function lutCores() {
  if (!(VAR_CORES > 0)) return null;
  // mesmo ganho nos 3 canais (brilho/contraste): mudar o tom de um canal só confunde os olhos (testado: 3x mais falsos inimigos)
  const g = 1 + (Math.random() * 2 - 1) * VAR_CORES, o = (Math.random() * 2 - 1) * VAR_CORES * 40, t = new Uint8Array(256);
  for (let v = 0; v < 256; v++) t[v] = Math.max(0, Math.min(255, Math.round(v * g + o)));
  return [t, t, t];
}
function variarCores(px, L) {
  const o = Buffer.allocUnsafe(px.length), r = L[0], g = L[1], b = L[2];
  for (let i = 0; i < px.length; i += 4) { o[i] = r[px[i]]; o[i + 1] = g[px[i + 1]]; o[i + 2] = b[px[i + 2]]; o[i + 3] = px[i + 3]; }
  return o;
}
setInterval(enviarLote, 500);

/* quadro reduzido pela metade, para o painel (só nos mundos visíveis) */
function metade(px, w, h) {
  const W = w >> 1, H = h >> 1, o = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = ((y * 2) * w + x * 2) * 4, k = (y * W + x) * 4; o[k] = px[i]; o[k + 1] = px[i + 1]; o[k + 2] = px[i + 2]; o[k + 3] = 255; }
  return { W, H, o };
}
function inteiro(px, w, h) {
  const o = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, n = w * h; i < n; i++) { o[i * 4] = px[i * 4]; o[i * 4 + 1] = px[i * 4 + 1]; o[i * 4 + 2] = px[i * 4 + 2]; o[i * 4 + 3] = 255; }
  return { W: w, H: h, o };
}
/* inimigos que a VISÃO (só pixels) achou a menos de r tiles da Jogadora (centro da tela) */
function vistosPerto(w, h, r) {
  const f = olhos.ultimo; if (!f) return 0;
  let n = 0;
  for (const b of (olhos.Vision.lastBlobs || [])) { const dx = (b.cx - w / 2) / 18, dy = (b.cy + f.sy - h / 2) / 18; if (Math.hypot(dx, dy) - b.r / 18 < r) n++; }
  return n;
}
let ultimoPainel = 0;
function painel(h, s, info) {
  const agora = Date.now(); if (agora - ultimoPainel < 110) return; ultimoPainel = agora;
  const d = foco ? 1 : 2;
  const { W, H, o } = foco ? inteiro(h.px, h.w, h.h) : metade(h.px, h.w, h.h);
  const f = olhos.ultimo, ppt = 18 / d;
  const blobs = (olhos.Vision.lastBlobs || []).map(b => [Math.round(b.cx / d), Math.round((b.cy + f.sy) / d), Math.round(b.r / d)]);
  const inimigos = s ? s.enemies.map(e => [+(e.x * ppt + W / 2).toFixed(1), +(e.y * ppt + H / 2).toFixed(1), +(e.r * ppt).toFixed(1), +(e.vx * ppt * 0.5).toFixed(1), +(e.vy * ppt * 0.5).toFixed(1)]) : [];
  parentPort.postMessage({ tipo: 'quadro', k: D.k, j: D.j, W, H, px: o, blobs, inimigos, foco, ...info }, [o.buffer]);
}

async function passo(a, extra, ticks) {
  const h = await sim.cmd(Object.assign({ c: 'passo', acao: a, ticks: ticks || TICKS, quadro: true }, extra || {}));
  if (h.erro) throw new Error(h.erro);
  return h;
}
/* v9.7: o servidor avança uma decisão (6 ticks), trocando de tecla no tick em que ela CHEGA pela rede.
 * Só o último trecho desenha o quadro e pergunta à Professora. */
async function avancar(link, tick, extra) {
  const tr = link.trechos(tick, TICKS);
  for (let i = 0; i < tr.length - 1; i++) {
    const h = await passo(tr[i].acao, { quadro: false }, tr[i].ticks);
    if (!h.vivo || h.completo) { h.plano = null; return h; }
  }
  const u = tr[tr.length - 1];
  return passo(u.acao, extra, u.ticks);
}

/* uma decisão: ver (só pixels) -> entrada da rede */
function ver(h, mem, prevA) {
  const ms = h.tick * 1000 / 60;
  const s = olhos.ler({ data: new Uint8ClampedArray(h.px.buffer, h.px.byteOffset, h.px.length), w: h.w, h: h.h }, ms);
  return { s, x: s ? NE.featuresMem(s, prevA, ms, mem) : null };
}

async function jogar({ semente, area = 1, maxSeg = 600, ajuda, comPainel, aula = false, ate = null, rastro, a0 = 0, gravar = null, reiniciavel = false, perfil = null }) {
  /* ajuda: 'auto' (imitação ou DAgger, conforme beta), 'prof', 'dagger', 'nenhuma' (prova) */
  let h, a = a0, prevA = a0;
  const auto = ajuda === 'auto'; if (auto) ajuda = beta >= 0.999 ? 'prof' : 'dagger';
  const mem = [];
  const lut = D.modo === 'banca' ? null : lutCores();
  // v9.7: cada vida joga com um perfil de rede (sorteado; na banca, fixo pela semente)
  const link = novoLink(perfil, (semente || 1) * 7919 + ((Math.random() * 1e6) | 0) * (D.modo === 'banca' ? 0 : 1), a0);
  const cp = () => comPainel && painelAberto;          // v9.6: sem painel aberto não desenha nem espera
  const st = { decisoes: 0, perigo: 0, conc: 0, concPerigo: 0, correcoes: 0, areaMax: area, segundos: 0, morreu: false, completo: false, ent: 0, nEnt: 0, reiniciada: false };
  let nDec = 0;
  const hist = [];
  const t0 = Date.now(); let tick0 = null;
  let tr = { decisoes: 0, conc: 0, perigo: 0, concPerigo: 0, correcoes: 0, t: 0, ent: 0, nEnt: 0 };   // trecho de ~10 s
  const querProf = ajuda !== 'nenhuma' || comPainel;
  const fundo = () => semProf.has(h ? h.area : area) && !(h && h.void);   // v9.7: Professora funda onde ela falha
  h = await passo(a0, { prof: querProf, fundo: semProf.has(area) });
  while (!parar) {
    while (pausado && !parar) await dorme(200);
    if (tick0 === null) tick0 = h.tick;
    st.segundos = (h.tick - tick0) / 60;
    if (h.regiao_ok) st.areaMax = Math.max(st.areaMax, h.area);
    // v9.5 Veydris: caiu no Central Core -> foi para o Voidborne (a vida continua se ela passar)
    if (h.void && !st.noVoid) { st.quedas = (st.quedas || 0) + 1; if (st.areaLimpa == null) st.areaLimpa = st.areaMax; }   // v9.7: até a 1ª queda
    st.noVoid = !!h.void; st.voidPassou = h.void_passou || 0; if (h.status) st.status = h.status;
    if (h.pos) hist.push([h.tick, h.pos[0], h.pos[1], a]);
    if (hist.length > 60) hist.shift();
    if (!h.vivo) { st.morreu = true; break; }
    if (h.completo) { st.completo = true; break; }
    if (st.segundos >= maxSeg || (ate && h.tick >= ate)) break;
    if (reiniciavel && reinicio) { reinicio = false; st.reiniciada = true; break; }
    if (TREMOR > 0 && D.modo !== 'banca' && Math.random() < TREMOR) h.px = tremer(h);
    if (lut && h.px) h.px = variarCores(h.px, lut);
    // v9.7: o quadro sai do servidor agora e chega na tela depois (ou se perde); ela decide pelo que já chegou
    { const v = ver(h, mem, prevA); link.saiu({ s: v.s, x: v.x, tick: h.tick }, h.tick); }
    const tela = link.tela(h.tick);
    const perdeu = !tela || !tela.x;
    const s = tela ? tela.s : null, x = tela ? tela.x : null, xr = x;
    const prof = h.plano ? await h.plano : null;
    let g = a, probs = null;
    if (xr) { const z = NE.forward(rede, xr).z; g = argmax(z); probs = softmax(Array.from(z));
      let e = 0; for (const q of probs) if (q > 1e-9) e -= q * Math.log(q); e /= Math.log(probs.length); st.ent += e; st.nEnt++; tr.ent += e; tr.nEnt++; }
    if (prof) {
      st.decisoes++;
      if (g === prof.a) st.conc++;
      if (prof.perigo) { st.perigo++; if (g === prof.a) st.concPerigo++; }
      exemplo(x, prof, aula, h.area, !!h.void, prevA);
      tr.decisoes++; if (g === prof.a) tr.conc++; if (prof.perigo) { tr.perigo++; if (g === prof.a) tr.concPerigo++; }
    }
    if (st.segundos - tr.t >= 10 && D.modo !== 'banca') {
      parentPort.postMessage({ tipo: 'trecho', j: D.j, k: D.k, ajuda, segundos: +(st.segundos - tr.t).toFixed(1), decisoes: tr.decisoes, conc: tr.conc, perigo: tr.perigo, concPerigo: tr.concPerigo, correcoes: tr.correcoes, area: h.area, ent: tr.ent, nEnt: tr.nEnt });
      tr = { decisoes: 0, conc: 0, perigo: 0, concPerigo: 0, correcoes: 0, t: st.segundos, ent: 0, nEnt: 0 };
    }
    if (auto) ajuda = beta >= 0.999 ? 'prof' : 'dagger';      // muda no meio da vida quando a imitação acaba
    if (ajuda === 'prof' && prof) a = prof.a;
    else if (ajuda === 'dagger' && prof) { a = Math.random() < beta ? prof.a : g; if (a === prof.a && g !== prof.a && prof.perigo) { st.correcoes++; tr.correcoes++; } }
    else if (!perdeu) a = g;
    if (gravar && (nDec++ % 2 === 0)) {          // caixa-preta: ~4 s antes da morte, um quadro a cada 0,2 s
      const q = metade(h.px, h.w, h.h);
      gravar.push({ W: q.W, H: q.H, o: q.o, i: { s: +st.segundos.toFixed(1), area: h.area, aj: g, ap: prof ? prof.a : null, feita: a, perigo: !!(prof && prof.perigo),
        vistos: vistosPerto(h.w, h.h, 3), notas: prof ? prof.notas : null, probs: probs ? probs.map(p => +p.toFixed(3)) : null, ajuda } });
      if (gravar.length > 20) gravar.shift();
    }
    if (cp()) painel(h, s, { area: h.area, aj: g, ap: prof ? prof.a : null, probs, leque: overlay && prof && prof.leque, perigo: prof && prof.perigo,
      folga: prof && prof.folga, notas: prof && prof.notas, feita: a, ajuda, beta, versao, segundos: +st.segundos.toFixed(1), areaMax: st.areaMax, aula, overlay,
      rede: { perfil: link.nome, atraso: tela ? Math.round((h.tick - tela.tick) * 1000 / 60) : null }, profModo: prof ? prof.modo : null });
    olhos.comando(a); prevA = a;
    if (cp()) {   // tempo real (ou câmera lenta no mundo da tela grande)
      const f = foco ? lento : 1;
      if (f !== st.ritmo) { st.ritmo = f; st.relT0 = Date.now(); st.relTick = h.tick; }
      const alvo = st.relT0 + (h.tick - st.relTick + TICKS) * 1000 / 60 / f; const falta = alvo - Date.now();
      if (falta > 0) await dorme(Math.min(falta, 2000)); else if (falta < -500) { st.relT0 = Date.now(); st.relTick = h.tick; }
    } else st.ritmo = 0;
    link.enviar(a, h.tick);
    h = await avancar(link, h.tick, { prof: querProf, leque: !!(cp() && overlay), fundo: fundo() });
    if (gravar && h.vivo === false && h.px) { const q = metade(h.px, h.w, h.h); gravar.push({ W: q.W, H: q.H, o: q.o, i: { s: +st.segundos.toFixed(1), area: h.area, morte: true } }); if (gravar.length > 21) gravar.shift(); }
    if (rastro) rastro.push([h.tick, h.pos ? h.pos[0] : 0, h.pos ? h.pos[1] : 0, h.area]);
  }
  if (h && h.plano) await h.plano;
  if (st.areaLimpa == null) st.areaLimpa = st.areaMax;
  st.rede = link.resumo();
  st.hist = hist; st.h = h; st.ajuda = ajuda;
  return st;
}

/* morte: aula (Professora mostra a saída) e revanche (a Jogadora tenta sozinha), até 3 vezes */
/* por que morreu? olha o último ~1,2 s da caixa-preta (só o que a Jogadora viu + o que a Professora diria) */
function causa(gr, aula) {
  if (aula && aula.profMorreu) return 'sem saída: nem a Professora escapou (armadilha)';
  const u = gr.filter(f => !f.i.morte).slice(-6);
  const per = u.filter(f => f.i.perigo);
  if (!per.length) return 'morte súbita: a Professora também não viu perigo antes';
  if (per.filter(f => f.i.vistos === 0).length >= Math.ceil(per.length / 2)) return 'não viu o inimigo (visão por pixels)';
  const errouRede = per.filter(f => f.i.ap !== null && f.i.aj !== f.i.ap && f.i.feita === f.i.aj).length;
  if (errouRede >= Math.ceil(per.length / 2)) return 'viu o perigo, mas a rede desviou para o lado errado';
  if (per.length <= 2) return 'perigo apareceu de repente (inimigo rápido / em cima)';
  return 'seguiu o desvio da Professora e mesmo assim morreu (inimigo imprevisível)';
}
async function aulaDaMorte(stMorte, comPainel) {
  const perfil = stMorte.rede ? stMorte.rede.perfil : null;   // v9.7: a revanche joga com a mesma rede da vida
  const morteH = stMorte.h, jogPath = stMorte.hist.map(p => [p[1], p[2]]);
  const r = { saiu: false, tentativas: 0, profPath: [], profMorreu: false };
  for (let k = 0; k < 3 && !parar && !reinicio; k++) {
    let v = await sim.cmd({ c: 'voltar', s: 2.0 });
    if (v.erro) break;
    const inicio = v.tick;
    olhos.zerar();
    const pa = []; const sp = await jogar({ semente: 0, ajuda: 'prof', comPainel, aula: true, ate: inicio + 150, rastro: pa, a0: v.segurando | 0, perfil: 'local' });   // a Professora mostra a saída sem lag
    if (k === 0) r.profPath = pa.map(p => [p[1], p[2]]);
    if (sp.morreu) { r.profMorreu = true; break; }
    v = await sim.cmd({ c: 'voltar', s: (sp.h.tick - inicio) / 60 + 0.01 });
    if (v.erro) break;
    olhos.zerar(); r.tentativas++;
    const sj = await jogar({ semente: 0, ajuda: 'nenhuma', comPainel, ate: v.tick + 180, a0: v.segurando | 0, perfil });
    if (!sj.morreu) { r.saiu = true; break; }
  }
  // replay: o quadro da morte + o caminho dela e o da Professora (em tiles, relativos ao ponto da morte)
  const [mx, my] = morteH.pos || [0, 0];
  const { W, H, o } = metade(morteH.px || Buffer.alloc(0), morteH.w || 2, morteH.h || 2);
  const gr = stMorte.gravar || [];
  const frames = gr.map(f => f.i), bufs = gr.map(f => f.o);
  const noVoid = !!morteH.void;
  parentPort.postMessage({ tipo: 'replay', j: D.j, k: D.k, area: morteH.area, voidborne: noVoid ? (morteH.void_area || 1) : 0, W, H, px: o, frames, bufs, fw: gr.length ? gr[0].W : 0, fh: gr.length ? gr[0].H : 0,
    causa: (noVoid ? 'no Voidborne (área ' + (morteH.void_area || 1) + '): ' : '') + causa(gr, r), segundos: +stMorte.segundos.toFixed(1), ajuda: stMorte.ajuda,
    jog: jogPath.map(([x, y]) => [+(x - mx).toFixed(2), +(y - my).toFixed(2)]),
    prof: r.profPath.map(([x, y]) => [+(x - mx).toFixed(2), +(y - my).toFixed(2)]),
    saiu: r.saiu, tentativas: r.tentativas, profMorreu: r.profMorreu, versao }, [o.buffer, ...bufs.map(b => b.buffer)]);
  return r;
}

async function treinar() {
  let n = 0;
  while (!parar) {
    const semente = (D.semente0 || 1000) + D.k * 100000 + (n++);
    let a1 = areaInicial; reinicio = false;
    // v9.5: parte das vidas treina direto no mapa Voidborne (área 1..20, mais vezes as primeiras),
    // com os status que ela teria chegando numa área sorteada do Central Core
    const voidTreino = Math.random() < (D.voidTreino || 0);
    let voidNivel = 0;
    if (voidTreino) { voidNivel = 1 + Math.floor(Math.random() * Math.random() * 20); a1 = 1 + Math.floor(Math.random() * 40); }
    // v9.6: currículo por falha. Parte das vidas começa onde ela mais morre; o resto continua do começo
    let porFalha = false;
    if (!voidTreino && curriculo.areas.length && Math.random() < curriculo.frac) {
      const tot = curriculo.areas.reduce((x, c) => x + c.w, 0); let r = Math.random() * tot;
      for (const c of curriculo.areas) { r -= c.w; if (r <= 0) { a1 = c.a; break; } }
      porFalha = true;
    }
    const alto = sortear(ALTURAS);
    await sim.cmd(voidTreino ? { c: 'novo', semente, area: a1, void: voidNivel, alto } : { c: 'novo', semente, area: a1, alto });
    olhos.zerar();
    const gravar = [];
    const st = await jogar({ semente, area: a1, ajuda: 'auto', comPainel: D.visivel, maxSeg: D.maxSeg || 900, gravar, reiniciavel: true });
    if (st.reiniciada) { enviarLote(); continue; }
    st.gravar = gravar;
    let aula = null;
    if (st.morreu && !parar) aula = await aulaDaMorte(st, D.visivel);
    enviarLote();
    parentPort.postMessage({ tipo: 'vida', j: D.j, k: D.k, semente, versao, ajuda: st.ajuda, areaInicial: a1, porFalha, alto, voidTreino, voidNivel, quedas: st.quedas || 0, voids: st.quedas || 0, voidPassou: st.voidPassou || 0, status: st.status || null, entropia: st.nEnt ? +(st.ent / st.nEnt).toFixed(3) : null, beta: +beta.toFixed(2), areaMax: st.areaMax, morreu: st.morreu, completo: st.completo,
      rede: st.rede, areaLimpa: st.areaLimpa,
      segundos: +st.segundos.toFixed(1), decisoes: st.decisoes, conc: st.decisoes ? +(st.conc / st.decisoes).toFixed(3) : null,
      concPerigo: st.perigo ? +(st.concPerigo / st.perigo).toFixed(3) : null, perigo: st.perigo,
      correcoesMin: st.segundos > 1 ? +(st.correcoes / (st.segundos / 60)).toFixed(1) : 0,
      saiuSozinha: aula ? aula.saiu : null, profMorreu: aula ? aula.profMorreu : null });
  }
}

/* banca: a rede sozinha, sem ajuda, em sementes fixas; guarda a "corrida" (área x tempo) para os fantasmas */
async function banca() {
  while (!parar) {
    const t = fila.shift(); if (!t) { await dorme(300); continue; }
    const r = NE.deserialize(t.rede); if (!r) continue;
    rede = r; versao = t.versao;
    const res = [];
    const tarefas = t.tarefas || t.sementes.map(s => ({ semente: s, area: 1 }));
    for (const { semente, area: aIni, perfil } of tarefas) {
      if (parar) break;
      await sim.cmd({ c: 'novo', semente, area: aIni, alto: semente % 2 ? 405 : 450 }); olhos.zerar();
      const rastro = [];
      const st = await jogar({ semente, area: aIni, ajuda: 'nenhuma', comPainel: false, maxSeg: t.maxSeg || 90, rastro, perfil: perfil || 'local' });
      const corrida = []; let ult = -1;
      for (const [tick, x, , area] of rastro) { const s = Math.floor(tick / 60); if (s !== ult) { corrida.push([s, area, +x.toFixed(1)]); ult = s; } }
      res.push({ semente, areaInicio: aIni, quedas: st.quedas || 0, areaMax: st.areaMax, areaLimpa: st.areaLimpa, perfil: st.rede.perfil, pingMedio: st.rede.medio, morreu: st.morreu, completo: st.completo, segundos: +st.segundos.toFixed(1), corrida });
      parentPort.postMessage({ tipo: 'banca_parcial', j: t.j, versao: t.versao, feitos: res.length, total: tarefas.length });
    }
    parentPort.postMessage({ tipo: 'banca', j: t.j, versao: t.versao, id: t.id, res });
  }
}

(modo === 'banca' ? banca() : treinar()).catch(e => parentPort.postMessage({ tipo: 'erro', k: D.k, j: D.j, erro: String(e && e.stack || e) }))
  .finally(() => { enviarLote(); sim.fechar(); setTimeout(() => process.exit(0), 200); });
