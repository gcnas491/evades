/* Runtime Neural v6.0 - Arquitetura MLP 56x64x32x9 */
(function (root) {
  'use strict';
  const SQ = Math.SQRT1_2;
  const DIRS = [[0,0],[1,0],[SQ,SQ],[0,1],[-SQ,SQ],[-1,0],[-SQ,-SQ],[0,-1],[SQ,-SQ]];
  const SCHEMA = 'evades-pixels-56-v1';
  const clip = (x, a, b) => Math.max(a, Math.min(b, x));

  function features(s, prev = 0) {
    const p = s.p, out = new Array(56).fill(0), nearest = new Array(24).fill(Infinity);
    for (let k = 0; k < 24; k++) out[k * 2] = 1;
    const dv = DIRS[prev] || DIRS[0];

    for (const e of s.enemies || []) {
      if (e.lethal === false) continue;
      const x = e.x - p.x, y = e.y - p.y, d = Math.hypot(x, y), gap = Math.max(0, d - e.r - p.r);
      if (gap > 12) continue;
      const angle = Math.atan2(y, x), spread = Math.asin(clip((e.r + p.r) / Math.max(d, 0.001), 0, 1));
      const sector = ((Math.round(angle * 12 / Math.PI) % 24) + 24) % 24;
      const closing = e.hasV === false || d < 0.001 ? 0 : -((e.vx - dv[0] * p.v) * x + (e.vy - dv[1] * p.v) * y) / d;

      for (let k = 0; k < 24; k++) {
        const delta = Math.abs(Math.atan2(Math.sin(k * Math.PI / 12 - angle), Math.cos(k * Math.PI / 12 - angle)));
        if (k !== sector && delta > spread + Math.PI / 24) continue;
        if (gap < nearest[k]) {
          nearest[k] = gap;
          out[k * 2] = clip(gap / 12, 0, 1);
          out[k * 2 + 1] = clip(closing / 30, -1, 1);
        }
      }
    }

    for (let k = 0; k < 4; k++) {
      out[48 + k] = -1;
      if (typeof s.wallProbe !== 'function') continue;
      const a = [1, 3, 5, 7][k], dir = DIRS[a];
      out[48 + k] = 1;
      for (let d = 0.25; d <= 4; d += 0.25) {
        if (s.wallProbe(p.x + dir[0] * d, p.y + dir[1] * d)) {
          out[48 + k] = d / 4;
          break;
        }
      }
    }

    const gx = (s.goal?.x || 0) - p.x, gy = (s.goal?.y || 0) - p.y, gl = Math.hypot(gx, gy);
    out[52] = gl > 0 ? gx / gl : 0;
    out[53] = gl > 0 ? gy / gl : 0;
    out[54] = clip(p.v / 20, 0, 1);
    out[55] = clip(prev / 8, 0, 1);
    return out;
  }

  function validate(p) {
    if (!p || p.schema !== SCHEMA || p.arch?.join(',') !== '56,64,32,9') throw new Error('Politica incompativel');
    return p;
  }

  function probabilities(p, x) {
    let a = x;
    for (let l = 0; l < 3; l++) {
      const { w, b } = p.layers[l], next = new Array(b.length);
      for (let j = 0; j < b.length; j++) {
        let sum = b[j];
        for (let i = 0; i < a.length; i++) sum += a[i] * w[i * b.length + j];
        next[j] = l < 2 ? Math.max(0, sum) : sum;
      }
      a = next;
    }
    const max = Math.max(...a), exp = a.map(v => Math.exp(v - max)), total = exp.reduce((v, w) => v + w, 0);
    return exp.map(v => v / total);
  }

  function plan(p, s, prev = 0) {
    const probs = probabilities(p, features(s, prev));
    let action = 0;
    for (let k = 1; k < 9; k++) if (probs[k] > probs[action]) action = k;
    return { action, dir: DIRS[action], cost: -Math.log(Math.max(probs[action], 1e-12)) };
  }

  const api = { SCHEMA, DIRS, features, validate, probabilities, plan };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NeuralPlayer = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
