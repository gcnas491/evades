/* Testes v8.4 (node tests/test_v84.js): rede maior com memoria curta, alargamento da rede antiga */
const assert = require('assert');
const path = require('path');
global.window = { __NEURAL_NO_AUTOSTART: true };
const N = require(path.join(__dirname, '..', 'player', 'neural.js'));
assert.strictEqual(N.NIN, 326); assert.strictEqual(N.NH, 128);
// 1) a rede antiga 108-64-64 entra na nova e joga EXATAMENTE igual
function dense(nin, nout) { const W = [], b = []; for (let i = 0; i < nin * nout; i++) W.push(Math.random() - 0.5); for (let i = 0; i < nout; i++) b.push(Math.random() - 0.5); return { nin, nout, W, b }; }
function aff(L, x, act) { const o = []; for (let j = 0; j < L.nout; j++) { let z = L.b[j]; for (let i = 0; i < L.nin; i++) z += x[i] * L.W[i * L.nout + j]; o.push(act ? Math.tanh(z) : z); } return o; }
{
  const old = { feat: 'v7-108', nin: 108, nh: 64, L1: dense(108, 64), L2: dense(64, 64), P: dense(64, 9), V: dense(64, 1) };
  const net = N.deserialize(old);
  assert.ok(net, 'rede antiga carregou'); assert.strictEqual(net.L1.nin, N.NIN); assert.strictEqual(net.L1.nout, 128);
  let md = 0;
  for (let t = 0; t < 50; t++) {
    const x = new Float32Array(N.NIN); for (let i = 0; i < N.NIN; i++) x[i] = Math.random() * 2 - 1;
    const h = aff(old.L2, aff(old.L1, x, true), true), z = aff(old.P, h, false), v = aff(old.V, h, false)[0];
    const f = N.forward(net, x);
    for (let j = 0; j < 9; j++) md = Math.max(md, Math.abs(f.z[j] - z[j])); md = Math.max(md, Math.abs(f.v - v));
  }
  assert.ok(md < 1e-4, 'rede alargada joga diferente: ' + md);
  const back = N.deserialize(JSON.parse(JSON.stringify(N.serialize(net))));
  assert.ok(back && back.L1.nin === N.NIN, 'rede nova salva e volta');
  console.log('alargamento: a rede antiga joga igual dentro da nova (diferenca max ' + md.toExponential(1) + ')');
}
// 2) memoria curta: 216 entradas, a parte de mudanca enxerga o inimigo chegando
{
  const mk = ex => ({ p: { x: 0, y: 0, r: 0.47, v: 5 }, goal: { x: 40, y: 0 }, enemies: [{ x: ex, y: 0, r: 0.5, vx: -2, vy: 0 }], wallProbe: () => false });
  N.NN.newLife();
  const mem = [];
  const a = N.featuresMem(mk(5), 0, 1000, mem);
  assert.strictEqual(a.length, N.NIN);
  const b = N.featuresMem(mk(3), 0, 1200, mem);
  let mud = 0; for (let i = 108; i < 216; i++) mud += Math.abs(b[i]);
  assert.ok(mud > 0, 'a mudanca do inimigo aparece');
  console.log('memoria curta: ok (216 entradas, mudanca ' + mud.toFixed(2) + ')');
}
// 3) jogadas guardadas com 108 numeros continuam treinando a rede nova
{
  N.NN.net = N.newNet(); N.NN.opt = N.makeAdam(N.NN.net); N.NN.ready = true;
  N.NN.hbuf = []; for (let i = 0; i < 400; i++) { const x = new Float32Array(108); x[0] = i % 2; N.NN.hbuf.push({ x, t: i % 2 ? 5 : 1 }); }
  N.NN.buf = N.NN.hbuf.slice();
  let ok = 0; for (let i = 0; i < 80; i++) if (N.offlineTrain()) ok++;
  assert.ok(ok > 0, 'treino parado (tela da professora) rodou');
  const x1 = new Float32Array(N.NIN); x1[0] = 1;
  const z = Array.from(N.forward(N.NN.net, x1).z);
  assert.strictEqual(z.indexOf(Math.max(...z)), 5, 'aprendeu com as jogadas de 108 numeros');
  console.log('jogadas antigas (108) treinam a rede nova: ok (' + ok + ' revisoes)');
}
console.log('OK: testes v8.4 passaram');
