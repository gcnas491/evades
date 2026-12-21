'use strict';
/* v9 — testes rápidos: node v9/testes_v9.js  (uns 2 minutos) */
const path = require('path'), { execFileSync } = require('child_process');
const RAIZ = path.resolve(__dirname, '..'), LT = path.join(RAIZ, 'local-trainer-v7');
const EXE = path.join(RAIZ, 'evades-rust-main', 'evades-rust-main', 'target', 'release', process.platform === 'win32' ? 'evades-trainer.exe' : 'evades-trainer');
const { Sim } = require('./sim.js'), { criarOlhos } = require('./olhos.js');
const NE = require(path.join(LT, 'player', 'neural.js'));
let falhas = 0; const ok = (c, m) => { console.log((c ? '  OK  ' : '  FALHOU  ') + m); if (!c) falhas++; };
(async () => {
  console.log('1) olhos do Tampermonkey no simulador (só pixels)');
  const o = criarOlhos(LT), s = new Sim(EXE);
  let h = await s.cmd({ c: 'novo', semente: 7, area: 4 });
  ok(h.ok && h.area === 4, 'mundo novo na área 4');
  let vistos = 0, n = 0, prof = null, ms = 0, nin = 0;
  for (let i = 0; i < 40; i++) {
    h = await s.cmd({ c: 'passo', acao: prof ? prof.a : 1, ticks: 6, quadro: true, prof: true });
    const t = Date.now();
    const st = o.ler({ data: new Uint8ClampedArray(h.px.buffer, h.px.byteOffset, h.px.length), w: h.w, h: h.h }, h.tick * 1000 / 60);
    ms += Date.now() - t;
    prof = await h.plano;
    if (st) { vistos += st.enemies.length; n++; nin = NE.featuresMem(st, 0, h.tick * 1000 / 60, []).length; }
    if (prof) o.comando(prof.a);
  }
  ok(nin === NE.NIN, 'entrada da rede com ' + NE.NIN + ' números (formato do Tampermonkey)');
  ok(n > 30 && vistos / n > 0.5, 'a visão acha inimigos (' + (vistos / Math.max(1, n)).toFixed(1) + ' por quadro, ' + (ms / 40).toFixed(0) + ' ms por quadro)');
  ok(prof && prof.notas.length === 9, 'a Professora responde com nota para as 9 ações');
  console.log('1b) v9.6: energia pela barra azul, tela 16:10 e rede antiga alargada');
  { const o2 = criarOlhos(LT), s2 = new Sim(EXE); let g = await s2.cmd({ c: 'novo', semente: 3, area: 8, alto: 450 }), dif = 0, k = 0;
    for (let i = 0; i < 12; i++) { g = await s2.cmd({ c: 'passo', acao: 1, ticks: 6, quadro: true });
      const st2 = o2.ler({ data: new Uint8ClampedArray(g.px.buffer, g.px.byteOffset, g.px.length), w: g.w, h: g.h }, g.tick * 1000 / 60);
      if (st2 && st2.energia != null && g.status) { dif = Math.max(dif, Math.abs(st2.energia - g.status.energia / 30)); k++; } }
    ok(g.h === 450 && k >= 10 && dif < 0.08, 'energia lida pelos pixels (erro máx ' + dif.toFixed(2) + ', tela ' + g.w + 'x' + g.h + ')'); s2.fechar(); }
  { const n = NE.newNet(), o216 = { feat: 'v84-216', nin: 216, nh: NE.NH }; for (const k of ['L1', 'L2', 'P', 'V']) { const L = n[k], nin = k === 'L1' ? 216 : L.nin; o216[k] = { nin, nout: L.nout, W: Array.from(L.W.subarray(0, nin * L.nout)), b: Array.from(L.b) }; }
    const w = NE.deserialize(o216), x = new Float32Array(NE.NIN); for (let i = 0; i < 216; i++) x[i] = Math.sin(i); x[NE.NIN - 1] = 1; x[NE.NIN - 2] = 0.5;
    const r216 = { L1: o216.L1 }; let z1 = NE.forward(w, x).z, xs = x.slice(0, 216); const n2 = { feat: 'x', L1: { nin: 216, nout: NE.NH, W: Float32Array.from(o216.L1.W), b: Float32Array.from(o216.L1.b) }, L2: n.L2, P: n.P, V: n.V };
    const z2 = NE.forward(n2, xs).z; ok(w && Math.max(...z1.map((v, i) => Math.abs(v - z2[i]))) < 1e-4, 'rede v84-216 alargada para ' + NE.NIN + ' joga igual à antiga'); void r216; }
  console.log('1d) v9.7: variação de cores do treino não cega os olhos');
  { const oA = criarOlhos(LT), oB = criarOlhos(LT), s4 = new Sim(EXE); let g = await s4.cmd({ c: 'novo', semente: 11, area: 6 }), nA = 0, nB = 0;
    const L = [[1.03, 1], [1.03, 1], [1.03, 1]].map(([k, o]) => Uint8Array.from({ length: 256 }, (_, v) => Math.max(0, Math.min(255, Math.round(v * k + o)))));
    for (let i = 0; i < 30; i++) { g = await s4.cmd({ c: 'passo', acao: 1, ticks: 6, quadro: true }); const ms = g.tick * 1000 / 60;
      const v = Buffer.from(g.px); for (let q = 0; q < v.length; q += 4) { v[q] = L[0][v[q]]; v[q + 1] = L[1][v[q + 1]]; v[q + 2] = L[2][v[q + 2]]; }
      const a = oA.ler({ data: new Uint8ClampedArray(g.px.buffer, g.px.byteOffset, g.px.length), w: g.w, h: g.h }, ms), b = oB.ler({ data: new Uint8ClampedArray(v.buffer, v.byteOffset, v.length), w: g.w, h: g.h }, ms);
      if (a) nA += a.enemies.length; if (b) nB += b.enemies.length; oA.comando(1); oB.comando(1); }
    ok(nB >= nA * 0.8 && nB <= nA * 1.2, 'inimigos vistos: cores puras ' + nA + ' · cores variadas ' + nB); s4.fechar(); }
  console.log('1c) v9.7: simulador de servidor');
  { const { Link, PERFIS_PADRAO } = require('./servidor.js');
    const L = new Link('remoto', PERFIS_PADRAO.remoto, 5, 0); L.enviar(3, 0); const tr = L.trechos(0, 6);
    ok(tr[0].acao === 0 && tr.reduce((a, t) => a + t.ticks, 0) === 6, 'a tecla nova só vale quando chega (' + JSON.stringify(tr) + ')');
    const L2 = new Link('remoto', PERFIS_PADRAO.remoto, 5, 0), L3 = new Link('remoto', PERFIS_PADRAO.remoto, 5, 0);
    for (let t = 0; t < 600; t += 6) { L2.enviar(t % 9, t); L3.enviar(t % 9, t); L2.trechos(t, 6); L3.trechos(t, 6); }
    ok(JSON.stringify(L2.resumo()) === JSON.stringify(L3.resumo()), 'mesma semente, mesma rede (banca comparável): ping médio ' + L2.resumo().medio + ' ms');
    const Z = new Link('local', PERFIS_PADRAO.local, 1, 0); Z.enviar(4, 12); ok(Z.trechos(12, 6)[0].acao === 4, 'perfil local: sem atraso');
    const s3 = new Sim(EXE, ['--calmo', '6']); await s3.cmd({ c: 'novo', semente: 9, area: 2 }); let modos = new Set();
    for (let i = 0; i < 25; i++) { const g = await s3.cmd({ c: 'passo', acao: 1, ticks: 6, quadro: false, prof: true, fundo: i === 24 }); const p = await g.plano; if (p) modos.add(p.modo); }
    ok(modos.has(2) && (modos.has(0) || modos.has(1)), 'Professora com modos ' + [...modos].sort().join(', ') + ' (0 calmo, 1 normal, 2 fundo)'); s3.fechar(); }
  console.log('2) rebobinar (aula da morte)');
  const antes = h.tick; h = await s.cmd({ c: 'voltar', s: 2 });
  ok(h.ok && h.tick < antes && antes - h.tick <= 150, 'voltou ' + ((antes - h.tick) / 60).toFixed(1) + ' s');
  s.fechar();
  console.log('3) a Professora joga sozinha 2 provas de 40 s (não pode morrer)');
  const out = execFileSync(EXE, ['prova', '--politica', 'vidente', '--sementes', '1-2', '--segundos', '40', '--paralelo', '2'], { encoding: 'utf8' });
  const res = out.trim().split('\n').map(l => JSON.parse(l)).filter(r => r.teste === 'prova_vidente');
  ok(res.length === 2 && res.every(r => !r.morreu), 'sem morte (áreas ' + res.map(r => r.area_max).join(', ') + ')');
  console.log(falhas ? '\n' + falhas + ' teste(s) falharam' : '\nTudo certo.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
