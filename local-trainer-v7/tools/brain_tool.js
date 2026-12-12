#!/usr/bin/env node
/* Ferramenta da IA EXAMINADORA (Node, sem dependencias).
 *   node brain_tool.js check  <brain.js>
 *   node brain_tool.js replay <brain.js> <cenarios.json>
 *   node brain_tool.js audit  -          <cenarios.json>   (v5.3: a morte e um teste valido?)
 * Emula o ambiente que o userscript oferece ao brain.js e roda cenarios
 * reconstruidos da caixa-preta (pixels) + cenarios sinteticos. */
'use strict';
const fs = require('fs');

const LIMITS = {
  hardMargin: [0.20, 0.70], softRange: [1.5, 3.5], softWeight: [2, 8], goalWeight: [7, 16],
  edgeWeight: [2, 6], edgeRange: [1.2, 2.5], reversePenalty: [0.5, 2.5], switchPenalty: [0.3, 1.2],
  aggression: [0.20, 0.85], t1: [0.18, 0.35], t2: [0.5, 1.1], visionRadiusPadding: [0.10, 0.35],
  fastEnemyPad: [0.0, 0.40], wallRepelWeight: [0.0, 6.0], wallRepelRange: [0.3, 1.5],
};
const BASE_CFG = {
  step: 0.05, collisionCost: 2200, idlePenalty: 5.0, noProgressWindowMs: 650, noProgressPenalty: 7.5,
  holdMs: 160, turnThreshold: 0.35, laneWeight: 0.12, auraWeight: 4.0, auraDangerMul: 2.1, slowedRiskMul: 1.65,
  maxIdleMs: 320, idleTurnFactor: 0.16, auraMildWeight: 1.0, directTolerance: 2.2,
  t1: 0.22, t2: 0.68, hardMargin: 0.24, softRange: 1.95, softWeight: 3.6, goalWeight: 10.5, switchPenalty: 0.65,
  edgeWeight: 3.2, edgeRange: 1.85, reversePenalty: 1.35, aggression: 0.65, visionRadiusPadding: 0.15,
  fastEnemyPad: 0.15, wallRepelWeight: 2.0, wallRepelRange: 0.75, wallIdleWeight: 1.5,
};
const FORBIDDEN = /\b(game|window|document|globalThis|self|top|parent|fetch|XMLHttpRequest|eval|Function|import|require|localStorage|sessionStorage|indexedDB|WebSocket|Worker|setTimeout|setInterval|deathCounter|inMenu|process|constructor|prototype|__proto__)\b/;
const stripComments = c => c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const SQ = Math.SQRT1_2;
const DIRS = [[0, 0], [1, 0], [SQ, SQ], [0, 1], [-SQ, SQ], [-1, 0], [-SQ, -SQ], [0, -1], [SQ, -SQ]];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function tri(x, L) { if (L <= 0) return 0; const m = ((x % (2 * L)) + 2 * L) % (2 * L); return m <= L ? m : 2 * L - m; }
function closestOnRect(px, py, r) { return [clamp(px, r.x, r.x + r.w), clamp(py, r.y, r.y + r.h)]; }
function inRect(x, y, r, pad) { return x > r.x - pad && x < r.x + r.w + pad && y > r.y - pad && y < r.y + r.h + pad; }
function sweptDistance(ax, ay, bx, by, ex0, ey0, ex1, ey1) {
  const rx = ax - ex0, ry = ay - ey0, dx = bx - ax - (ex1 - ex0), dy = by - ay - (ey1 - ey0);
  const dd = dx * dx + dy * dy, t = dd > 1e-10 ? clamp(-(rx * dx + ry * dy) / dd, 0, 1) : 0;
  return Math.hypot(rx + t * dx, ry + t * dy);
}

function load(path) {
  const code = fs.readFileSync(path, 'utf8');
  const bad = stripComments(code).match(FORBIDDEN);
  if (bad) throw new Error('token proibido: ' + bad[0]);
  if (!/return\s*\{\s*OVERRIDES\s*,\s*plan\s*\}\s*;?\s*$/.test(code.trim())) throw new Error('o arquivo precisa terminar com: return { OVERRIDES, plan };');
  const CFG = { ...BASE_CFG }, M = {};
  const out = new Function('lib', code)({ CFG, M, DIRS, clamp, tri, inRect, sweptDistance, closestOnRect });
  if (!out || typeof out.plan !== 'function') throw new Error('brain nao retornou plan()');
  const overrides = {}, rejected = {};
  for (const [k, v] of Object.entries(out.OVERRIDES || {})) {
    const lim = LIMITS[k];
    if (!lim) { rejected[k] = 'chave desconhecida'; continue; }
    if (typeof v !== 'number' || !Number.isFinite(v)) { rejected[k] = 'nao numerico'; continue; }
    if (v < lim[0] || v > lim[1]) rejected[k] = `fora do limite [${lim[0]}, ${lim[1]}]`;
    CFG[k] = clamp(v, lim[0], lim[1]); overrides[k] = CFG[k];
  }
  const resetM = (prev = 0) => Object.assign(M, { prevAction: prev, lastTurnAt: -Infinity, stuckUntil: 0, idleSince: 0, stalledSince: 0, lastGoalDist: Infinity });
  resetM();
  return { plan: out.plan, CFG, M, resetM, overrides, rejected };
}

/* ---------- reconstrucao de cenario de morte (caixa-preta) ---------- */
function isSelfBlob(e) { const d = Math.hypot(e.x || 0, e.y || 0); return d < 0.6 || d < 0.3 * (e.r || 0); }
function deathTrack(scn) {
  const fr = (scn.frames || []).filter(f => Array.isArray(f.near));
  if (fr.length < 4) return null;
  const tEnd = fr[fr.length - 1].t;
  let s0 = fr.findIndex(f => f.t >= tEnd - (scn.windowMs || 2500));
  s0 = Math.max(0, Math.min(s0, fr.length - 3));
  const P = [[0, 0]];
  for (let k = s0; k < fr.length - 1; k++) {
    const dt = clamp((fr[k + 1].t - fr[k].t) / 1000, 0.005, 0.2), d = DIRS[fr[k].act] || DIRS[0], [x, y] = P[P.length - 1];
    P.push([x + d[0] * fr[k].v * dt, y + d[1] * fr[k].v * dt]);
  }
  const pad = (scn.cfg && scn.cfg.visionRadiusPadding) || 0.15;
  const steps = [];
  for (let k = s0; k < fr.length; k++) {
    const f = fr[k], [px, py] = P[k - s0];
    steps.push({
      t: f.t, v: f.v, goal: f.goal, walls: f.walls || [], P: [px, py],
      // v5.4: tira a bolha centrada na propria Jogadora (visao antiga via o corpo+aura como inimigo gigante)
      enemies: f.near.filter(e => !isSelfBlob(e)).map(e => ({ x: e.x + px, y: e.y + py, r: e.r, vx: e.vx, vy: e.vy, trueR: Math.max(0.05, e.r - pad) })),
    });
  }
  return { steps, startAction: fr[s0].act || 0 };
}

function run(brain, track, wallAt) {
  brain.resetM(track.startAction);
  const st = track.steps;
  let Q = [...st[0].P], collided = false, minClear = Infinity, ms = 0, n = 0;
  const delayMs = track.synthetic ? 0 : (AUDIT_OPTS.delayMs ?? 0), decided = [];
  // v5.6: MESMA regua da auditoria. Antes o caminho real "batia" com folga < 0.1 e o cerebro so "batia" com folga < 0,
  // e saia "cerebro DESVIA (folga 0.078), caminho real bateu (folga 0.078)".
  const hitTol = track.synthetic ? 0 : (AUDIT_OPTS.tol ?? 0.1);
  for (let k = 0; k < st.length - 1; k++) {
    const f = st[k], dt = clamp((st[k + 1].t - f.t) / 1000, 0.005, 0.2);
    const state = {
      p: { x: 0, y: 0, r: 0.47, v: f.v }, bounds: null, enemyBounds: null, forbidden: [], safe: [],
      goal: { x: 40 * f.goal[0], y: 40 * f.goal[1] },
      enemies: f.enemies.map(e => ({ x: e.x - Q[0], y: e.y - Q[1], r: e.r, vx: e.vx, vy: e.vy, hasV: true })),
      wallProbe: (x, y) => wallAt(f, Q[0] + x, Q[1] + y),
    };
    const t0 = process.hrtime.bigint();
    const res = brain.plan(state, f.t);
    ms += Number(process.hrtime.bigint() - t0) / 1e6; n++;
    const a = res && res.action >= 0 && res.action < 9 ? res.action : 0;
    if (a !== brain.M.prevAction) { brain.M.prevAction = a; brain.M.lastTurnAt = f.t; }
    // v5.3: no jogo a tecla so faz efeito depois de um atraso (captura da tela + decisao + input).
    // Sem isso o replay e "otimista" e o cerebro desvia de mortes que no jogo foram reais.
    decided.push([f.t, a]);
    while (decided.length > 1 && decided[1][0] <= f.t - delayMs) decided.shift();
    const d = DIRS[decided[0][0] <= f.t - delayMs ? decided[0][1] : track.startAction];
    let nx = Q[0] + d[0] * f.v * dt, ny = Q[1] + d[1] * f.v * dt;
    if (wallAt(f, nx, ny)) { if (!wallAt(f, nx, Q[1])) ny = Q[1]; else if (!wallAt(f, Q[0], ny)) nx = Q[0]; else { nx = Q[0]; ny = Q[1]; } }
    Q = [nx, ny];
    for (const e of st[k + 1].enemies) {
      const c = Math.hypot(e.x - Q[0], e.y - Q[1]) - e.trueR - 0.47;
      minClear = Math.min(minClear, c);
      if (c < hitTol) collided = true;
    }
    if (collided) break;
  }
  return { collided, minClear: Number.isFinite(minClear) ? +minClear.toFixed(3) : 99, ms, n };
}

function recordedWall(f, wx, wy) {
  const dx = wx - f.P[0], dy = wy - f.P[1], d = Math.hypot(dx, dy);
  if (d < 0.8 || !f.walls.length) return false;
  let best = 1, bd = -2;
  for (let a = 1; a < 9; a++) { const dot = (DIRS[a][0] * dx + DIRS[a][1] * dy) / d; if (dot > bd) { bd = dot; best = a; } }
  return !!f.walls[best - 1];
}


/* ---------- auditoria do cenario (v5.3): NAO depende do cerebro ----------
 * Responde: esta morte e um bom teste? Se a reconstrucao por pixels ja comeca com a
 * Jogadora DENTRO de um inimigo, ou se nenhuma direcao escapa nem nos primeiros
 * instantes, nenhum cerebro passa nela: e falha de visao/reconstrucao, nao de decisao.
 * Se o caminho que ela realmente fez nao bate em ninguem, a morte nao foi reproduzida. */
function clearAt(Q, enemies) {
  let m = Infinity;
  for (const e of enemies) m = Math.min(m, Math.hypot(e.x - Q[0], e.y - Q[1]) - e.trueR - 0.47);
  return m;
}
function audit(track, wallAt, opts = {}) {
  const st = track.steps, tol = opts.tol ?? 0.1, earlyMs = opts.earlyMs ?? 300;
  const t0 = st[0].t;
  const startClear = clearAt(st[0].P, st[0].enemies);
  let recMin = Infinity, firstHitMs = null;
  for (let k = 1; k < st.length; k++) {
    const c = clearAt(st[k].P, st[k].enemies);
    recMin = Math.min(recMin, c);
    if (c < tol && firstHitMs === null) firstHitMs = st[k].t - t0;
  }
  let giantR = 0;
  for (const f of st) for (const e of f.enemies) {
    if (Math.hypot(e.x - f.P[0], e.y - f.P[1]) - e.trueR < 3) giantR = Math.max(giantR, e.trueR);
  }
  // alguma direcao FIXA sobrevive? (limite inferior: um cerebro bom pode fazer melhor)
  let escapes = 0, latestHit = 0;
  for (let a = 0; a < 9; a++) {
    let Q = [...st[0].P], hitMs = null;
    for (let k = 0; k < st.length - 1 && hitMs === null; k++) {
      const f = st[k], dt = clamp((st[k + 1].t - f.t) / 1000, 0.005, 0.2), d = DIRS[a];
      let nx = Q[0] + d[0] * f.v * dt, ny = Q[1] + d[1] * f.v * dt;
      if (wallAt(f, nx, ny)) { if (!wallAt(f, nx, Q[1])) ny = Q[1]; else if (!wallAt(f, Q[0], ny)) nx = Q[0]; else { nx = Q[0]; ny = Q[1]; } }
      Q = [nx, ny];
      if (clearAt(Q, st[k + 1].enemies) < 0) hitMs = st[k + 1].t - t0;
    }
    if (hitMs === null) { escapes++; latestHit = Infinity; } else latestHit = Math.max(latestHit, hitMs);
  }
  const reasons = [];
  if (startClear < -0.1) reasons.push('comeca_dentro_do_inimigo');
  if (escapes === 0 && latestHit <= earlyMs) reasons.push('sem_saida_desde_o_inicio');
  const reproduced = recMin < tol;
  return {
    reproduced, impossible: reasons.length > 0, reasons, usable: reproduced && reasons.length === 0,
    startClear: Number.isFinite(startClear) ? +startClear.toFixed(3) : 99,
    recMin: Number.isFinite(recMin) ? +recMin.toFixed(3) : 99,
    firstHitMs, giantR: +giantR.toFixed(2), escapes,
  };
}

/* ---------- cenarios sinteticos fixos (regressao basica) ---------- */
function synth(name) {
  const dt = 0.024, N = 125, v = 5;
  let walls = () => false, mk;
  if (name === 'dasher_frontal') mk = t => [{ x: 7 - 16 * t, y: 0.25, r: 0.6, vx: -16, vy: 0 }];
  else if (name === 'cruzamento_rapido') mk = t => [0, 1, 2].map(i => ({ x: 2.5 + i * 1.6, y: -4 + ((12 * t + i * 3) % 8), r: 0.5, vx: 0, vy: 12 }));
  else if (name === 'corredor_estreito') {
    walls = (f, x, y) => Math.abs(y) + 0.59 > 1.6;
    mk = t => [{ x: 8 - 9 * t, y: 0.7, r: 0.45, vx: -9, vy: 0 }, { x: 13 - 9 * t, y: -0.7, r: 0.45, vx: -9, vy: 0 }];
  } else if (name === 'encurralado_parede') {
    walls = (f, x, y) => x + 0.59 > 1.2;
    mk = t => [{ x: -6 + 8 * t, y: 0.1, r: 0.6, vx: 8, vy: 0 }];
  } else return null;
  const steps = [];
  for (let i = 0; i < N; i++) {
    const t = i * dt;
    steps.push({ t: Math.round(t * 1000), v, goal: [1, 0], walls: [], P: [0, 0], enemies: mk(t).map(e => ({ ...e, trueR: e.r })) });
  }
  return { track: { steps, startAction: 1, synthetic: true }, walls };
}
const SYNTH = ['dasher_frontal', 'cruzamento_rapido', 'corredor_estreito', 'encurralado_parede'];

const AUDIT_OPTS = (() => { try { return JSON.parse(process.env.EVADES_AUDIT || '{}'); } catch (e) { return {}; } })();

function main() {
  const [cmd, brainPath, scnPath] = process.argv.slice(2);
  if (cmd === 'audit') {
    // node brain_tool.js audit - <cenarios.json>   (nao precisa de cerebro)
    const scns = JSON.parse(fs.readFileSync(scnPath, 'utf8'));
    const results = [];
    for (const scn of scns) { const tr = deathTrack(scn); results.push({ id: scn.id, audit: tr ? audit(tr, recordedWall, AUDIT_OPTS) : null }); }
    console.log(JSON.stringify({ ok: true, results }));
    return;
  }
  let brain;
  try { brain = load(brainPath); } catch (e) { console.log(JSON.stringify({ ok: false, error: String(e.message || e) })); return; }
  if (cmd === 'check') {
    try {
      const r = brain.plan({ p: { x: 0, y: 0, r: 0.47, v: 5 }, enemies: [{ x: 2, y: 0.2, r: 0.5, vx: -7, vy: 0, hasV: true }], goal: { x: 40, y: 0 }, bounds: null, forbidden: [], safe: [], wallProbe: () => false }, 1000);
      if (!r || !(r.action >= 0 && r.action < 9) || !Array.isArray(r.costs)) throw new Error('plan() devolveu formato invalido');
      console.log(JSON.stringify({ ok: true, overrides: brain.overrides, rejected: brain.rejected }));
    } catch (e) { console.log(JSON.stringify({ ok: false, error: 'erro ao executar plan(): ' + (e.message || e) })); }
    return;
  }
  if (cmd === 'replay') {
    const scns = scnPath ? JSON.parse(fs.readFileSync(scnPath, 'utf8')) : [];
    const results = []; let ms = 0, n = 0;
    try {
      for (const name of SYNTH) {
        const s = synth(name); const r = run(brain, s.track, s.walls); ms += r.ms; n += r.n;
        results.push({ id: 'sintetico:' + name, synthetic: true, collided: r.collided, minClear: r.minClear });
      }
      for (const scn of scns) {
        const tr = deathTrack(scn); if (!tr) continue;
        const r = run(brain, tr, recordedWall); ms += r.ms; n += r.n;
        results.push({ id: scn.id, synthetic: false, collided: r.collided, minClear: r.minClear, audit: audit(tr, recordedWall, AUDIT_OPTS) });
      }
      console.log(JSON.stringify({ ok: true, rejected: brain.rejected, avgMs: n ? +(ms / n).toFixed(3) : 0, results }));
    } catch (e) { console.log(JSON.stringify({ ok: false, error: 'erro durante replay: ' + (e.stack || e).toString().split('\n').slice(0, 3).join(' | ') })); }
  }
}
main();
