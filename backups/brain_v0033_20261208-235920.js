// @brain-version 33
/* =====================================================================
 *  CEREBRO DA IA JOGADORA (editavel pela IA EXAMINADORA)
 *
 *  Carregado pelo userscript via new Function('lib', codigo).
 *  REGRAS (o validador rejeita a mudanca se quebrar qualquer uma):
 *   1. So usar o que vem em `lib` e no `state` (100% derivado de pixels).
 *      Proibido: game, window, document, fetch, eval, Function, localStorage,
 *      WebSocket, setTimeout, setInterval, import, require, deathCounter, inMenu.
 *   2. OVERRIDES so aceita numeros dentro de TRAINING_LIMITS (servidor e
 *      userscript fazem clamp de novo).
 *   3. O arquivo precisa terminar com: return { OVERRIDES, plan };
 *   4. plan(state, now) devolve { action, dir, cost, costs, emergency, clearance }.
 *
 *  state = {
 *    p: { x:0, y:0, r:0.47, v:velocidadeEstimada },   // jogador no centro da camera
 *    enemies: [{ x, y, r, vx, vy, hasV }],            // tiles, relativo ao jogador
 *    goal: { x, y },                                  // direcao de avanco estimada
 *    wallProbe(x, y) -> true se o corpo do jogador em (x,y) bate em parede (pixels)
 *    bounds/enemyBounds/forbidden/safe: vazios no modo visao
 *  }
 *  M = memoria entre ticks: prevAction, lastTurnAt, stuckUntil, idleSince,
 *      stalledSince, lastGoalDist (o userscript zera ao trocar de area/morrer).
 * ===================================================================== */
'use strict';
const { CFG, M, DIRS, clamp, tri, inRect, sweptDistance, closestOnRect } = lib;

/* Valores que a examinadora pode ajustar (aplicados sobre o CFG do userscript). */
const OVERRIDES = {
  t1: 0.22,
  t2: 0.68,
  hardMargin: 0.33,
  softRange: 2.3,
  softWeight: 4.1,
  goalWeight: 10.8,
  switchPenalty: 0.82,
  edgeWeight: 3.2,
  edgeRange: 1.75,
  reversePenalty: 1.65,
  aggression: 0.65,
  visionRadiusPadding: 0.24,
  fastEnemyPad: 0.15,
  wallRepelWeight: 4.0,
  wallRepelRange: 1.2,
};
/* O userscript aplica OVERRIDES no CFG com clamp em TRAINING_LIMITS. */

function enemyTrack(state, steps) {
  const horizon = steps * CFG.step;
    const reach = state.p.v * horizon + tuned().softRange * 2.0 + state.p.r + 1.0;
  const candidates = state.enemies.filter(e => {
    const radius = Math.max(e.r || 0, e.aura || 0);
    return Math.hypot(e.x - state.p.x, e.y - state.p.y) <=
      reach + radius + Math.hypot(e.vx || 0, e.vy || 0) * horizon * 1.5;
  });
  const n = steps;
  return candidates.map(e => {
    const xs = new Float32Array(n + 1), ys = new Float32Array(n + 1);
    const b = e.bounds || state.enemyBounds;
    const lx = b ? b.x + e.r : 0, ly = b ? b.y + e.r : 0;
    const wx = b ? b.w - 2 * e.r : 0, wy = b ? b.h - 2 * e.r : 0;
    const bounce = b && e.x >= lx && e.x <= lx + wx && e.y >= ly && e.y <= ly + wy && wx > 0 && wy > 0;
    for (let i = 0; i <= n; i++) {
      const t = i * CFG.step;
      xs[i] = bounce ? lx + tri(e.x - lx + e.vx * t, wx) : e.x + e.vx * t;
      ys[i] = bounce ? ly + tri(e.y - ly + e.vy * t, wy) : e.y + e.vy * t;
    }
    return {
      xs, ys, r: e.r + (Math.hypot(e.vx || 0, e.vy || 0) > state.p.v * 1.6 ? CFG.fastEnemyPad : 0), aura: e.aura || 0, auraKind: e.auraKind || null, slow: e.slow || 0,
      lethal: e.lethal !== false, nuisance: !!e.nuisance, killsInSafe: !!e.killsInSafe,
    };
  });
}

function tuned() {
  const a = clamp(CFG.aggression, 0, 1);
  return {
    goalWeight: CFG.goalWeight * (0.85 + a * 0.55),
    softWeight: CFG.softWeight * (1.25 - a * 0.5),
    softRange: CFG.softRange * (1.15 - a * 0.3),
    idlePenalty: CFG.idlePenalty * (0.85 + a * 0.65),
  };
}

function plan(state, now = performance.now()) {
  const { p, bounds, goal } = state;
  const K = tuned();
  const speedRatio = clamp(p.v / 6.5, 0.3, 2.5);
  const marginScale = clamp(1 + (1 - speedRatio) * 0.5, 1, 1.8);
  const dynHardMargin = CFG.hardMargin * marginScale;
  const dynSoftRange = K.softRange * marginScale;
  const n1 = Math.round(CFG.t1 / CFG.step);
  const baseN2 = Math.round(CFG.t2 / CFG.step);
  const threatRange = p.v * (CFG.t1 + CFG.t2) + dynSoftRange + p.r;
  const extendLookahead = state.enemies.some(e =>
    e.lethal !== false && (e.r || 0) >= 3 &&
    Math.hypot(e.x - p.x, e.y - p.y) <= threatRange + (e.r || 0)
  );
  const n2 = extendLookahead ? Math.max(baseN2, Math.round(1.4 / CFG.step)) : baseN2;
  const tracks = enemyTrack(state, n1 + n2);
  const reach = p.v * (CFG.t1 + CFG.t2) + dynSoftRange + p.r;
  const relevant = tracks.filter(T => {
    const R = Math.max(T.lethal || T.nuisance ? T.r : 0, T.aura);
    for (let i = 0; i < T.xs.length; i += 2) {
      if (Math.hypot(T.xs[i] - p.x, T.ys[i] - p.y) < reach + R) return true;
    }
    return false;
  });
  const lethalNear = relevant.some(T => T.lethal);
  const laneY = bounds ? bounds.y + bounds.h / 2 : null;
  const turnCost = (a, b) => {
    if (a === b) return 0;
    if (a === 0 || b === 0) return CFG.switchPenalty * CFG.idleTurnFactor;
    const dot = DIRS[a][0] * DIRS[b][0] + DIRS[a][1] * DIRS[b][1];
    return CFG.switchPenalty * (1 - dot) + (dot < -0.5 ? CFG.reversePenalty : 0);
  };
  const safeAt = (x, y) => state.safe?.some(z => inRect(x, y, z, -p.r - 0.05));
  const gR = state.goalRect || null;
  const goalDist = (x, y) => {
    if (gR) { const [cx, cy] = closestOnRect(x, y, gR); return Math.hypot(x - cx, y - cy); }
    return goal ? Math.hypot(x - goal.x, y - goal.y) : 0;
  };
  const arrivedAt = (x, y) => gR ? inRect(x, y, gR, 0) : (goal ? Math.hypot(x - goal.x, y - goal.y) < 0.3 : false);
  const nTot = n1 + n2;
  const arriveBonus = K.goalWeight * p.v;

  const curGoalDist = goal
    ? (Number.isFinite(state.travelDistance) ? -state.travelDistance : goalDist(p.x, p.y))
    : 0;
  if (goal) {
    if (M.lastGoalDist - curGoalDist > 0.30) {
      M.stalledSince = 0;
      M.lastGoalDist = curGoalDist;
    } else {
      if (!M.stalledSince) M.stalledSince = now;
      if (M.lastGoalDist === Infinity) M.lastGoalDist = curGoalDist;
    }
  }
  const noProgress = !!(goal && M.stalledSince && (now - M.stalledSince > CFG.noProgressWindowMs));

  function leg(x, y, action, steps, offset) {
    const [ux, uy] = DIRS[action];
    let cost = 0, clearance = Infinity, blocked = 0, sf = 1, arrived = false;
    for (let s = 1; s <= steps; s++) {
      const oldX = x, oldY = y;
      let nx = x + ux * p.v * sf * CFG.step, ny = y + uy * p.v * sf * CFG.step;
      if (bounds) {
        nx = clamp(nx, bounds.x + p.r, bounds.x + bounds.w - p.r);
        ny = clamp(ny, bounds.y + p.r, bounds.y + bounds.h - p.r);
      }
      if (state.wallProbe && state.wallProbe(nx, ny)) {
        if (!state.wallProbe(nx, y)) ny = y;
        else if (!state.wallProbe(x, ny)) nx = x;
        else { nx = x; ny = y; }
      }
      if (action !== 0 && Math.hypot(nx - x, ny - y) < p.v * sf * CFG.step * 0.15) blocked++;
      x = nx; y = ny;
      const idx = offset + s, urgency = 1 + (1 - idx / (n1 + n2));
      if (arrivedAt(x, y)) {
        arrived = true; cost -= arriveBonus * (nTot - idx) * CFG.step; break;
      }
      if (goal) cost += goalDist(x, y) * K.goalWeight * (noProgress ? 0.25 : 0.16) * CFG.step;
      const inSafe = safeAt(oldX, oldY) && safeAt(x, y);
      sf = 1;
      let slowedHere = false;
      if (!inSafe) for (const T of relevant) {
        if (T.aura > 0 && T.auraKind !== 'good') {
          const da = Math.hypot(x - T.xs[idx], y - T.ys[idx]) - p.r;
          if (da < T.aura) {
            const depth = clamp((T.aura - da) / Math.max(0.25, T.aura), 0.15, 1.3);
            if (T.auraKind === 'move') {
              slowedHere = true;
              cost += CFG.auraWeight * depth * (lethalNear ? CFG.auraDangerMul : 1) * CFG.step;
            } else cost += CFG.auraMildWeight * depth * CFG.step;
            if (T.slow > 0) sf = Math.min(sf, clamp(1 - T.slow, 0.15, 1));
            else if (T.auraKind === 'move') sf = Math.min(sf, 0.65);
          }
        }
      }
      const riskMul = slowedHere ? CFG.slowedRiskMul : 1;
      for (const T of relevant) {
        if (T.lethal && (!inSafe || T.killsInSafe)) {
          const d = sweptDistance(oldX, oldY, x, y, T.xs[idx - 1], T.ys[idx - 1], T.xs[idx], T.ys[idx]) - T.r - p.r;
          clearance = Math.min(clearance, d);
          const localSoft = (T.r < 0.35 ? dynSoftRange * 0.9 : dynSoftRange) * riskMul;
          if (d < dynHardMargin) cost += CFG.collisionCost * urgency;
          else if (d < localSoft) cost += K.softWeight * riskMul * ((localSoft - d) / localSoft) ** 2 * urgency * CFG.step;
        } else if (T.nuisance && !inSafe) {
          const d = sweptDistance(oldX, oldY, x, y, T.xs[idx - 1], T.ys[idx - 1], T.xs[idx], T.ys[idx]) - T.r - p.r;
          if (d < dynHardMargin) cost += 45 * urgency;
          else if (d < dynSoftRange * 0.6) cost += K.softWeight * 0.5 * ((dynSoftRange * 0.6 - d) / (dynSoftRange * 0.6)) ** 2 * CFG.step;
        }
      }
      if (cost >= CFG.collisionCost) return { x, y, cost, clearance, blocked, arrived };
      for (const f of state.forbidden || []) {
        const [fx, fy] = closestOnRect(x, y, f);
        if (Math.hypot(x - fx, y - fy) < p.r || inRect(x, y, f, 0)) cost += CFG.collisionCost;
      }
      if (cost >= CFG.collisionCost) return { x, y, cost, clearance, blocked, arrived };
      if (!bounds && state.wallProbe && lethalNear && CFG.wallRepelWeight > 0 && (s & 1) === 0) {
        const R = CFG.wallRepelRange;
        let hits = 0;
        if (state.wallProbe(x + R, y)) hits++;
        if (state.wallProbe(x - R, y)) hits++;
        if (state.wallProbe(x, y + R)) hits++;
        if (state.wallProbe(x, y - R)) hits++;
        cost += CFG.wallRepelWeight * (hits / 4) * 2 * CFG.step;
      }
      // v5.6: mesmo sem inimigo perto, nao fica colada na parede (puxao suave para o meio da area)
      if (!bounds && state.wallProbe && !lethalNear && (CFG.wallIdleWeight || 0) > 0 && (s & 1) === 0) {
        const R = CFG.wallRepelRange * 1.6;
        let hits = 0;
        if (state.wallProbe(x + R, y)) hits++;
        if (state.wallProbe(x - R, y)) hits++;
        if (state.wallProbe(x, y + R)) hits++;
        if (state.wallProbe(x, y - R)) hits++;
        cost += CFG.wallIdleWeight * (hits / 4) * 2 * CFG.step;
      }
      if (bounds && lethalNear && !safeAt(x, y)) {
        const gap = Math.min(x - bounds.x - p.r, bounds.x + bounds.w - x - p.r, y - bounds.y - p.r, bounds.y + bounds.h - y - p.r);
        const nearExit = goal && goalDist(x, y) < 2;
        const R = Math.min(CFG.edgeRange, bounds.h / 3);
        if (!nearExit && gap < R) cost += CFG.edgeWeight * ((R - gap) / R) ** 2 * CFG.step;
        if (!nearExit && laneY !== null && bounds.h > 4) cost += CFG.laneWeight * (Math.abs(y - laneY) / (bounds.h / 2)) ** 2 * CFG.step;
      }
    }
    cost += blocked * CFG.step * 12;
    if (action === 0) cost += (K.idlePenalty + (noProgress ? CFG.noProgressPenalty : 0)) * steps * CFG.step;
    if (noProgress && ux < -0.1) cost += CFG.noProgressPenalty * 0.45 * steps * CFG.step;
    return { x, y, cost, clearance, blocked, arrived };
  }

  const costs = [], first = [];
  let bestA = 0, bestCost = Infinity;
  for (let a = 0; a < DIRS.length; a++) {
    const l1 = leg(p.x, p.y, a, n1, 0); first[a] = l1;
    let inner = Infinity;
    const d0 = goal ? goalDist(p.x, p.y) : 0;
    if (l1.cost >= CFG.collisionCost) inner = CFG.collisionCost;
    else if (l1.arrived) inner = goal ? -K.goalWeight * d0 : 0;
    else for (let b = 0; b < DIRS.length; b++) {
      const l2 = leg(l1.x, l1.y, b, n2, n1);
      const progressCost = goal ? K.goalWeight * ((l2.arrived ? 0 : goalDist(l2.x, l2.y)) - d0) : 0;
      inner = Math.min(inner, l2.cost + progressCost + turnCost(a, b));
    }
    costs[a] = l1.cost + inner + turnCost(M.prevAction, a);
    if (now < M.stuckUntil && a === M.prevAction) costs[a] += 4;
    if (costs[a] < bestCost) { bestCost = costs[a]; bestA = a; }
  }

  const old = first[M.prevAction];
  const emergency = old.clearance < dynHardMargin || old.cost >= CFG.collisionCost || old.blocked > n1 / 2;
  const gain = costs[M.prevAction] - bestCost;
  if (M.prevAction !== 0 && bestA !== M.prevAction && !emergency && now >= M.stuckUntil &&
      (now - M.lastTurnAt < CFG.holdMs || gain < CFG.turnThreshold)) bestA = M.prevAction;

  if (goal && !emergency && (M.prevAction === 0 || now - M.lastTurnAt >= CFG.holdMs)) {
    let tx, ty;
    if (gR) [tx, ty] = closestOnRect(p.x, p.y, gR); else { tx = goal.x; ty = goal.y; }
    const vx = tx - p.x, vy = ty - p.y, vl = Math.hypot(vx, vy);
    if (vl > 0.05) {
      let direct = 0, bestDot = -2;
      for (let a = 1; a < DIRS.length; a++) {
        const d = (DIRS[a][0] * vx + DIRS[a][1] * vy) / vl;
        if (d > bestDot) { bestDot = d; direct = a; }
      }
      const f = first[direct];
      const free = f.blocked === 0 && f.clearance > dynSoftRange * 0.75 && costs[direct] < CFG.collisionCost * 0.5;
      if (free && bestA !== direct && costs[direct] - bestCost < CFG.directTolerance) bestA = direct;
    }
  }

  if (bestA === 0) { if (!M.idleSince) M.idleSince = now; } else M.idleSince = 0;
  if ((bestA === 0 || noProgress) && goal && M.idleSince && now - M.idleSince > CFG.maxIdleMs) {
    let alt = 0, altCost = Infinity;
    for (let a = 1; a < DIRS.length; a++) {
      const bonus = noProgress && DIRS[a][0] > 0 ? -2.2 : 0;
      const c = costs[a] + bonus;
      if (first[a].clearance > dynHardMargin * 1.45 && costs[a] < CFG.collisionCost * 0.5 && c < altCost) { alt = a; altCost = c; }
    }
    if (alt) bestA = alt;
  }
  return { action: bestA, dir: DIRS[bestA], cost: costs[bestA], costs, emergency, clearance: first[bestA].clearance };
}

return { OVERRIDES, plan };
