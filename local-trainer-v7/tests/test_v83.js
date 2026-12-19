/* v8.3: pellets (parados no mundo) saem dos inimigos; premio so pelo trecho novo da area (node tests/test_v83.js) */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'player', 'evades-ai-jogadora.user.js'), 'utf8');
const ini = src.indexOf('  function novoParado'), fim = src.indexOf('  /* ====', ini);
assert.ok(ini > 0 && fim > ini, 'achei o rastreio no userscript');
const CFG = { trackMaxSpeed: 30, paradoJanelaMs: 1200, paradoMaxTiles: 0.25, paradoMexeuTiles: 0.35, paradoMexeuVezes: 3, paradoMexeuRapido: 0.8 };
const { trackTargets, copiaRastro } = new Function('CFG', src.slice(ini, fim) + '\nreturn { trackTargets, copiaRastro };')(CFG);

let RUIDO_V = 1.1; /* erro da rolagem da grade: ~1 px por quadro */ let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
// mundo: Jogadora anda para a direita a 5 tiles/s; pellet parado; inimigo lento 0.4 tiles/s; dasher que para 2 s
function rodar(objs, segundos, pv = [5, 0], ruido = 0.03) {
  let prev = [], prevT = 0, px = 0, py = 0, cur = [];
  const dt = 0.05;
  for (let t = 0; t <= segundos; t += dt) {
    px += pv[0] * dt; py += pv[1] * dt;
    cur = objs.map(o => { const [wx, wy] = o.pos(t); return { x: wx - px + rnd() * ruido, y: wy - py + rnd() * ruido, r: o.r, nome: o.nome }; });
    // estimativa do movimento da Jogadora com um pouco de erro (como a rolagem da grade)
    trackTargets(cur, prev, prevT, t * 1000, pv[0] + rnd() * RUIDO_V, pv[1] + rnd() * RUIDO_V);
    prev = cur.map(c => Object.assign(copiaRastro(c), { nome: c.nome })); prevT = t * 1000;
  }
  return Object.fromEntries(cur.map(c => [c.nome, c]));
}
const objs = [
  { nome: 'pellet', r: 0.28, pos: () => [8, 1] },
  { nome: 'lento', r: 0.38, pos: t => [8 + 0.4 * t, -1] },
  { nome: 'rapido', r: 0.56, pos: t => [6, 2 + 3 * Math.sin(t)] },
  { nome: 'dasher', r: 0.56, pos: t => [5 + (t < 1.5 ? 6 * t : 9), 0] },   // corre e depois fica parado esperando
];
let r = rodar(objs, 1.0);
assert.ok(!r.pellet.parado, 'antes da janela, tudo novo e inimigo');
r = rodar(objs, 5);
assert.ok(r.pellet.parado, 'pellet parado no mundo sai dos inimigos');
assert.ok(!r.lento.parado, 'inimigo lento (0.4 tiles/s) continua inimigo');
assert.ok(!r.rapido.parado, 'inimigo rapido continua inimigo');
assert.ok(!r.dasher.parado, 'dasher que ja correu e agora espera continua inimigo');
// pellet grande (sem olhar tamanho): parado = ignorado
r = rodar([{ nome: 'grande', r: 3, pos: () => [9, 0] }], 4);
assert.ok(r.grande.parado, 'qualquer tamanho parado vira parado');
// Jogadora parada e pellet parado
r = rodar([{ nome: 'p', r: 0.28, pos: () => [3, 3] }], 4, [0, 0]);
assert.ok(r.p.parado);
console.log('pellets parados fora dos inimigos: ok');

global.window = { __NEURAL_NO_AUTOSTART: true };
const N = require(path.join(__dirname, '..', 'player', 'neural.js'));
const NN = N.NN, C = N.CFG;
const st = () => ({ p: { x: 0, y: 0, r: 0.47, v: 5 }, goal: { x: 40, y: 0 }, enemies: [], wallProbe: () => false });
const plan = () => ({ action: 1, dir: [1, 0], costs: null });
NN.net = N.newNet(); NN.opt = N.makeAdam(NN.net); NN.ready = true; NN.traj = []; NN.last = null; NN.newLife();
Object.assign(C, { fase: 'reforco', passos_reforco: 100000, exploracao: 0, r_avanco: 1, r_sobreviver: 0, r_perigo: 0, r_area: 0 });
const info = vx => ({ area: 0, heading: { x: 1, y: 0 }, motion: { x: vx, y: 0, xValid: true, yValid: false } });
let t = 1000; const soma = () => NN.traj.reduce((a, b) => a + b.r, 0);
for (let i = 0; i < 21; i++) N.decide(st(), t += 100, plan, info(5));     // 2 tiles para frente
const frente = soma();
assert.ok(Math.abs(frente - 10) < 0.6, 'avanco novo vale premio: ' + frente);
for (let i = 0; i < 10; i++) N.decide(st(), t += 100, plan, info(-5));    // recua 5 tiles para desviar
assert.ok(Math.abs(soma() - frente) < 1e-9, 'recuar nao e castigado');
for (let i = 0; i < 10; i++) N.decide(st(), t += 100, plan, info(5));     // volta ao mesmo ponto
assert.ok(Math.abs(soma() - frente) < 0.6, 'ir e voltar nao rende premio de novo');
for (let i = 0; i < 4; i++) N.decide(st(), t += 100, plan, info(5));      // trecho novo
assert.ok(soma() > frente + 1.5, 'passar do ponto mais longe volta a valer');
N.decide(st(), t += 100, plan, Object.assign(info(5), { area: 1 }));      // area nova zera o recorde de distancia
assert.strictEqual(NN.life.travelA, 0.5); assert.strictEqual(NN.life.bestA, 0.5);
console.log('premio so pelo trecho novo: ok');
console.log('OK: testes v8.3 passaram');
