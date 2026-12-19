/* Testes da rede neural (node tests/test_neural.js) */
const assert = require('assert');
const path = require('path');
global.window = { __NEURAL_NO_AUTOSTART: true };
const N = require(process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname, '..', 'player', 'neural.js'));
const NN = N.NN;
function fakeState(ex, ey, wallRight) {
  return { p: { x: 0, y: 0, r: 0.47, v: 5 }, goal: { x: 40, y: 0 },
    enemies: ex === null ? [] : [{ x: ex, y: ey, r: 0.5, vx: -2, vy: 0 }],
    wallProbe: (dx) => !!wallRight && dx > 1 };
}
function fresh() { NN.net = N.newNet(); NN.opt = N.makeAdam(NN.net); NN.buf = []; NN.hbuf = []; NN.htest = []; NN.sess = null; NN.hPending = []; NN.human = false; NN.traj = []; NN.last = null; NN.ready = true; NN.newLife(); NN.newHumanLife(); }
const argmax = a => a.indexOf(Math.max(...a));

// 1) entradas
{
  const x = N.features(fakeState(2, 0), 0);
  assert.strictEqual(x.length, N.NBASE);
  assert.ok(x[0] > 0 || x[15 * 5] > 0, 'inimigo a direita aparece nos setores da direita');
  assert.ok(x[1] > 0 || x[15 * 5 + 1] > 0, 'inimigo vindo tem aproximacao positiva');
  const vazio = N.features(fakeState(null), 0);
  for (let k = 0; k < 80; k++) assert.strictEqual(vazio[k], 0);
  assert.strictEqual(N.features(fakeState(null, 0, true), 0)[80], 1, 'parede a direita aparece');
  console.log('entradas: ok (' + N.NBASE + ' numeros de agora, rede com ' + N.NIN + ')');
}
// 2) imitacao: copia um professor simples
{
  fresh();
  const teacher = s => (s.enemies.length && s.enemies[0].x > 0 ? 5 : 1);
  const mk = () => fakeState(Math.random() < 0.5 ? 1 + Math.random() * 4 : null, (Math.random() - 0.5) * 2);
  for (let i = 0; i < 4000; i++) { const s = mk(); NN.buf.push({ x: N.features(s, 0), t: teacher(s) }); }
  const t0 = Date.now();
  for (let i = 0; i < 600; i++) N.trainBC(32);
  let hit = 0; for (let i = 0; i < 300; i++) { const s = mk(); if (argmax(Array.from(N.forward(NN.net, N.features(s, 0)).z)) === teacher(s)) hit++; }
  const acc = hit / 300;
  console.log('imitacao: acerto ' + (acc * 100).toFixed(1) + '% | 600 lotes em ' + (Date.now() - t0) + ' ms');
  assert.ok(acc > 0.9, 'imitacao nao aprendeu: ' + acc);
}
// 3) salvar e carregar pesos
{
  const s = N.serialize(NN.net), back = N.deserialize(JSON.parse(JSON.stringify(s)));
  const x = N.features(fakeState(2, 0), 0), a = N.forward(NN.net, x).z, b = N.forward(back, x).z;
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-3);
  assert.strictEqual(N.deserialize({ feat: 'outra' }), null, 'pesos de outro formato sao recusados');
  console.log('serializacao: ok, ' + Math.round(JSON.stringify(s).length / 1024) + ' KB');
}
// 4) reforco (A2C): aprende que a acao 3 da recompensa
{
  fresh(); N.CFG.peso_imitacao = 0; N.CFG.entropia = 0; N.CFG.taxa_aprendizado = 0.003;
  const x = N.features(fakeState(null), 0);
  const p0 = N.softmax(N.forward(NN.net, x).z, 1)[3];
  for (let it = 0; it < 150; it++) {
    const p = N.softmax(N.forward(NN.net, x).z, 1);
    for (let k = 0; k < 32; k++) {
      let r = Math.random(), a = 0; for (; a < 8; a++) { r -= p[a]; if (r <= 0) break; }
      NN.traj.push({ x, a, t: a, r: a === 3 ? 1 : 0, done: true });
    }
    N.trainRL(null, true);
  }
  const p1 = N.softmax(N.forward(NN.net, x).z, 1)[3];
  console.log('reforco: chance da acao boa ' + (p0 * 100).toFixed(0) + '% -> ' + (p1 * 100).toFixed(0) + '%');
  assert.ok(p1 > 0.8 && p1 > p0, 'reforco nao aprendeu');
}
// 5) decide(): imitacao segue o professor; dagger usa a rede; mesmo instante nao conta passo
{
  fresh(); N.CFG.fase = 'imitacao';
  const teacherPlan = () => ({ action: 1, costs: [0, 0, 0, 0, 0, 0, 0, 0, 0] });
  const r = N.decide(fakeState(null), 1000, teacherPlan, { prevAction: 0 });
  assert.strictEqual(r.action, 1, 'na imitacao quem joga e o professor');
  N.decide(fakeState(null), 1000, teacherPlan, { prevAction: 0 });
  assert.strictEqual(NN.life.ticks, 1, 'recalculo no mesmo instante nao e passo novo');
  N.CFG.fase = 'dagger'; N.CFG.mistura_professor = 0; N.CFG.seguranca = 0;
  const g = argmax(Array.from(N.forward(NN.net, N.features(fakeState(null), 1)).z));
  const r2 = N.decide(fakeState(null), 1100, teacherPlan, { prevAction: 1 });
  assert.strictEqual(r2.action, g, 'no dagger quem joga e a rede');
}
// 6) morte/parada devolvem a vida (vai junto para /api/death e /api/stall)
{
  const b = N.onDeath(1, 5000), c = N.onStall(9000);
  assert.ok(b && b.kind === 'morte' && typeof b.aliveMs === 'number' && 'agree' in b && 'epoch' in b, 'onDeath devolve a vida');
  assert.ok(c && c.kind === 'parada', 'onStall devolve a vida');
  assert.strictEqual(NN.life.ticks, 0, 'vida nova comeca zerada');
}
// 7) v7.2: os exemplos dos ultimos 1,5 s antes da morte saem da memoria (o erro fatal nao e copiado)
{
  fresh(); N.CFG.fase = 'imitacao'; N.CFG.corte_morte_ms = 1500;
  const teacherPlan = () => ({ action: 7, costs: [0, 0, 0, 0, 0, 0, 0, 0, 0] });
  for (let t = 1000; t <= 10000; t += 100) N.decide(fakeState(null), t, teacherPlan, { prevAction: 0 });
  const antes = NN.buf.length;
  N.onDeath(1, 10000);
  const tirou = antes - NN.buf.length;
  assert.ok(tirou >= 15 && tirou <= 16, 'cortou ' + tirou + ' exemplos (esperado ~15)');
  assert.ok(NN.buf.every(it => it.at < 8500), 'nada dos 1,5 s finais ficou');
  console.log('corte antes da morte: ok (' + tirou + ' exemplos fatais fora)');
}
// 8) v7.2: VOCE como professora - a rede aprende as SUAS teclas, sua vida volta marcada como humana
{
  fresh(); N.CFG.fase = 'reforco'; N.CFG.lote = 32; N.CFG.treinar_a_cada = 1; N.CFG.taxa_aprendizado = 0.002;
  N.setHuman(true);
  assert.strictEqual(N.human, true);
  // voce: inimigo na frente -> desce (3); sem inimigo -> direita (1)
  const you = s => (s.enemies.length ? 3 : 1);
  let t = 0;
  for (let i = 0; i < 2500; i++) {
    const s = fakeState(Math.random() < 0.5 ? 1 + Math.random() * 3 : null, (Math.random() - 0.5));
    t += 50; N.observeHuman(s, t, you(s), { prevAction: 0 });
  }
  assert.ok(NN.hbuf.length >= 2000 && NN.hbuf.length + NN.htest.length >= 2400, 'guardou suas jogadas');
  assert.ok(NN.htest.length > 40 && NN.htest.length < 500, 'prova com ~1 de cada 10: ' + NN.htest.length);
  const accProva = N.humanAccuracy();
  console.log('prova (jogadas nunca treinadas): a rede acerta ' + Math.round(accProva * 100) + '%');
  assert.ok(accProva > 0.9, 'prova: ' + accProva);
  let hit = 0; for (let i = 0; i < 200; i++) { const s = fakeState(Math.random() < 0.5 ? 1 + Math.random() * 3 : null, 0); if (argmax(Array.from(N.forward(NN.net, N.features(s, 0)).z)) === you(s)) hit++; }
  console.log('voce como professora: a rede copia voce em ' + (hit / 2).toFixed(0) + '% das vezes');
  assert.ok(hit / 200 > 0.9, 'nao aprendeu com voce');
  const antes = NN.hbuf.length;
  const b = N.onDeath(1, t);
  assert.ok(NN.htest.every(it => it.at < t - 1500 || it.at < 0), 'prova tambem perde o fim antes da morte');
  assert.ok(b.humano === true && b.kind === 'morte' && b.cortados >= 25, 'morte sua: marcada como humana e o fim cortado');
  assert.strictEqual(NN.hbuf.length, antes - b.cortados);
  assert.ok(N.status().startsWith('VOCE'), 'status mostra que voce joga');
  // parada longe do teclado nao ensina
  const n0 = NN.hbuf.length; N.observeHuman(fakeState(null), t + 100, 0, { prevAction: 0, afk: true });
  assert.strictEqual(NN.hbuf.length, n0, 'afk nao vira exemplo');
  N.setHuman(false);
  assert.strictEqual(N.human, false);
  // depois, no dagger/reforco, as suas jogadas continuam entrando no treino (peso_humano)
  N.CFG.peso_humano = 1; NN.buf = [];
  for (let i = 0; i < 300; i++) NN.buf.push({ x: N.features(fakeState(null), 0), t: 8, at: 0 });
  let deVoce = 0; for (let i = 0; i < 200; i++) if (NN.hbuf.includes(N.pickSample(1))) deVoce++;
  assert.strictEqual(deVoce, 200, 'peso_humano=1 so usa suas jogadas');
  N.discardLife(); assert.strictEqual(NN.life.ticks, 0);
  console.log('modo professora: ok');
}
// 9) v7.2: critico com Huber nao explode com recompensa enorme
{
  fresh(); N.CFG.peso_imitacao = 0; N.CFG.taxa_aprendizado = 0.001;
  const x = N.features(fakeState(null), 0);
  for (let it = 0; it < 20; it++) { for (let k = 0; k < 16; k++) NN.traj.push({ x, a: 1, t: 1, r: 50, done: true }); N.trainRL(null, true); }
  assert.ok(Number.isFinite(NN.gnorm) && Number.isFinite(N.forward(NN.net, x).v), 'critico estavel');
  console.log('critico estavel: ok');
}
// 10) v7.3: no reforco, suas jogadas puxam mais que o professor antigo; sessao de ensino
{
  fresh(); N.CFG.fase = 'reforco'; N.CFG.peso_humano = 1; N.CFG.peso_imitacao = 0.5; N.CFG.taxa_humano = 0.002;
  N.CFG.taxa_aprendizado = 0.0001; N.CFG.passos_reforco = 16; N.CFG.lote = 64; N.CFG.exploracao = 0; N.CFG.seguranca = 0;
  N.CFG.r_avanco = 0; N.CFG.r_sobreviver = 0; N.CFG.r_perigo = 0;
  const s = fakeState(2, 0);
  for (let i = 0; i < 1200; i++) NN.hbuf.push({ x: N.features(s, 0), t: 3, at: -1 });   // voce: desce
  let t = 0;
  for (let i = 0; i < 1600; i++) { t += 50; N.decide(s, t, () => ({ action: 1 }), { prevAction: 0 }); }   // professor antigo: direita
  const p = N.softmax(N.forward(NN.net, N.features(s, 0)).z, 1);
  console.log('reforco: chance da SUA tecla ' + Math.round(p[3] * 100) + '% | do professor antigo ' + Math.round(p[1] * 100) + '%');
  assert.ok(p[3] > p[1] && p[3] > 0.5, 'suas jogadas nao pesaram no reforco');
  N.CFG.fase = 'imitacao';
  assert.ok(N.isTest(Array.from(N.features(s, 0))) === N.isTest(Array.from(N.features(s, 0))), 'prova estavel');
  N.setHuman(true); assert.ok(NN.sess && 'acc0' in NN.sess, 'abriu o ensino');
  N.setHuman(false); assert.strictEqual(NN.sess, null, 'fechou o ensino');
  console.log('v7.3 (peso real das suas jogadas e ensino): ok');
}
console.log('OK: todos os testes da rede passaram');
