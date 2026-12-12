/* v8.1: premio por atravessar area e a Escola (node tests/test_v81.js) */
const assert = require('assert');
const path = require('path');
global.window = { __NEURAL_NO_AUTOSTART: true };
const N = require(path.join(__dirname, '..', 'player', 'neural.js'));
const NN = N.NN, CFG = N.CFG;
const st = () => ({ p: { x: 0, y: 0, r: 0.47, v: 5 }, goal: { x: 40, y: 0 }, enemies: [], wallProbe: () => false });
const plan = () => ({ action: 1, dir: [1, 0], costs: null });
NN.net = N.newNet(); NN.opt = N.makeAdam(NN.net); NN.ready = true; NN.traj = []; NN.last = null; NN.newLife();
Object.assign(CFG, { fase: 'reforco', passos_reforco: 1000, r_area: 4, exploracao: 0 });
let t = 1000;
for (let i = 0; i < 30; i++) N.decide(st(), t += 50, plan, { area: 0 });
N.decide(st(), t += 50, plan, { area: 1 });          // atravessou
assert.strictEqual(NN.life.crossed, 1);
assert.strictEqual(NN.life.crossIdx, 30);
const r = NN.traj[NN.traj.length - 1].r;
assert.ok(r > 3.5, 'premio da area na decisao que levou ate la: ' + r);
N.decide(st(), t += 50, plan, { area: 0 });          // voltou (Home): nao conta de novo
N.decide(st(), t += 50, plan, { area: 1 });
assert.strictEqual(NN.life.crossed, 1);
const body = N.onDeath(1, t += 50);
assert.strictEqual(body.cruzou, 1); assert.strictEqual(body.area0, 0);
assert.strictEqual(NN.life.crossed, 0); assert.strictEqual(NN.lifeX.length, 0);
console.log('premio por atravessar area: ok');
// Escola: aprende o trecho bom
NN.net = N.newNet(); NN.opt = N.makeAdam(NN.net);
const x = N.features(st(), 0);
NN.ebuf = Array.from({ length: 400 }, () => ({ x, t: 3 }));
for (let i = 0; i < 300; i++) N.trainEscola(32, 0.003);
const z = Array.from(N.forward(NN.net, x).z);
assert.strictEqual(z.indexOf(Math.max(...z)), 3);
console.log('escola: ok');
console.log('OK: testes v8.1 da rede passaram');
