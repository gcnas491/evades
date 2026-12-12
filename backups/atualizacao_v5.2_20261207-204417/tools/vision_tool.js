#!/usr/bin/env node
/* Testes da VISAO (player/vision.js) usados pela IA EXAMINADORA.
 *   node tools/vision_tool.js check  vision.js
 *   node tools/vision_tool.js bench  vision.js [cores.json]
 * bench desenha quadros sinteticos no estilo do sandbox (chao, grade, zona segura,
 * fora-da-area, auras, inimigos de varias cores, inclusive encostados na parede, ruido
 * de compressao) e mede: acerto de inimigos, falsos positivos, acerto de parede e tempo.
 * cores.json (opcional): cores vistas perto do jogador na morte -> viram inimigos extras. */
'use strict';
const fs = require('fs');
const SQ = Math.SQRT1_2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const FORBIDDEN = /\b(game|window|document|globalThis|self|top|parent|fetch|XMLHttpRequest|eval|Function|import|require|localStorage|sessionStorage|indexedDB|WebSocket|Worker|setTimeout|setInterval|deathCounter|inMenu|process|constructor|prototype|__proto__)\b/;
const stripComments = c => c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
const VCFG_LIMITS = {
  floorLuma: [120, 230], floorChroma: [4, 60], auraLuma: [150, 245], auraChroma: [20, 160],
  outsideLo: [10, 90], outsideHi: [30, 120], outsideChroma: [2, 40], erode: [0, 2],
  minTiles: [0.08, 0.35], maxTiles: [2, 8], maxFillAspect: [1.05, 3], rectFill: [0.8, 0.99], stripFill: [0.6, 0.99],
  peakMerge: [0.5, 1.2], roundMin: [0.3, 0.9], wallMargin: [0, 0.4],
};

function load(path) {
  const code = fs.readFileSync(path, 'utf8');
  const bad = stripComments(code).match(FORBIDDEN);
  if (bad) throw new Error('token proibido: ' + bad[0]);
  if (!/return\s*\{\s*VCFG\s*,\s*detect\s*,\s*wallProbeFactory\s*\}\s*;?\s*$/.test(code.trim())) throw new Error('vision.js precisa terminar com: return { VCFG, detect, wallProbeFactory };');
  const mod = new Function('lib', code)({ SQ, clamp });
  if (!mod || typeof mod.detect !== 'function' || typeof mod.wallProbeFactory !== 'function') throw new Error('modulo nao devolveu detect/wallProbeFactory');
  const rejected = {};
  for (const [k, v] of Object.entries(mod.VCFG || {})) {
    const L = VCFG_LIMITS[k];
    if (L && (typeof v !== 'number' || !isFinite(v) || v < L[0] || v > L[1])) rejected[k] = { value: v, limits: L };
  }
  return { mod, rejected };
}

/* ---------- gerador de quadros sinteticos (deterministico) ---------- */
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const PALETTE = [[144, 144, 144], [24, 24, 24], [0, 56, 96], [168, 56, 224], [64, 208, 160], [240, 140, 96],
  [96, 192, 64], [70, 140, 255], [200, 30, 30], [120, 80, 40], [255, 200, 0], [110, 110, 110]];

function makeFrame(seed, ppt, extraColors) {
  const R = rng(seed), w = 720, h = 276, data = new Uint8ClampedArray(w * h * 4);
  const outside = [], enemies = [];
  // layout: faixa fora-da-area embaixo/em cima e as vezes um bloco (corredor)
  const bot = h - Math.round((0.6 + R() * 1.6) * ppt); outside.push({ x: 0, y: bot, w, h: h - bot });
  if (R() < 0.6) { const top = Math.round((0.4 + R() * 1.2) * ppt); outside.push({ x: 0, y: 0, w, h: top }); }
  if (R() < 0.5) { const bx = Math.round(w * (0.55 + R() * 0.3)), by = Math.round(h * (0.1 + R() * 0.3)); outside.push({ x: bx, y: by, w: Math.round(3 * ppt), h: Math.round(2.5 * ppt) }); }
  const safeW = R() < 0.6 ? Math.round((2 + R() * 5) * ppt) : 0;
  const isOut = (x, y) => outside.some(o => x >= o.x && x < o.x + o.w && y >= o.y && y < o.y + o.h);
  const put = (x, y, c, a = 1) => { if (x < 0 || y < 0 || x >= w || y >= h) return; const i = (y * w + x) * 4; for (let k = 0; k < 3; k++) data[i + k] = data[i + k] * (1 - a) + c[k] * a; data[i + 3] = 255; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let c;
    if (isOut(x, y)) c = [51, 51, 51];
    else {
      const grid = (x % Math.round(ppt) === 0) || (y % Math.round(ppt) === 0);
      if (x < safeW) c = grid ? [176, 176, 176] : [192, 192, 192];
      else c = grid ? [226, 226, 226] : [248, 248, 248];
    }
    put(x, y, c);
  }
  const disk = (cx, cy, r, c, ring) => {
    for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y++) for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d <= r) put(x, y, ring && d > r - Math.max(1.2, r * 0.12) ? ring : c);
      else if (d < r + 1) put(x, y, ring || c, r + 1 - d);
    }
  };
  // faixa amarela de saida (nao e inimigo) colada na zona segura
  const band = R() < 0.5 ? { x: safeW + 1, w: Math.round(0.7 * ppt) } : null;
  if (band) for (let y = 0; y < h; y++) for (let x = band.x; x < band.x + band.w; x++) if (!isOut(x, y)) put(x, y, (x % Math.round(ppt) === 0 || y % Math.round(ppt) === 0) ? [240, 226, 96] : [255, 240, 110]);
  // aura rosa/azul clara
  if (R() < 0.7) { const ax = 120 + R() * 480, ay = 40 + R() * 150; disk(ax, ay, 3 * ppt, R() < 0.5 ? [255, 214, 214] : [205, 225, 255]); }
  const cx0 = w / 2, cy0 = h / 2;
  const pal = PALETTE.concat((extraColors || []).map(c => c.rgb));
  const n = 10 + Math.floor(R() * 14);
  for (let k = 0; k < n; k++) {
    const r = (0.22 + R() * R() * 1.6) * ppt;
    const c = k < (extraColors || []).length ? extraColors[k].rgb : pal[Math.floor(R() * pal.length)];
    let x = r + R() * (w - 2 * r), y;
    if (band && x + r > band.x - 2 && x - r < band.x + band.w + 2) continue;
    const o = outside[0];
    if (R() < 0.3) y = o.y - r - 0.5;                       // encostado na parede de baixo
    else y = r + R() * (o.y - 2 * r);
    if (isOut(x, y) || Math.hypot(x - cx0, y - cy0) < r + 1.5 * ppt) continue;
    const ring = c[0] + c[1] + c[2] > 200 ? c.map(v => v * 0.45) : null;
    disk(x, y, r, c, ring);
    enemies.push({ cx: x, cy: y, r, extra: k < (extraColors || []).length });
  }
  // jogador + nome em cima (texto escuro fino)
  disk(cx0, cy0, 0.47 * ppt, [255, 60, 20]);
  for (let i = 0; i < 7; i++) for (let y = 0; y < 5; y++) if ((i + y) % 2) put(Math.round(cx0 - 14 + i * 4), Math.round(cy0 - 1.1 * ppt + y), [40, 40, 40]);
  // ruido de compressao
  for (let i = 0; i < data.length; i += 4) { const z = (R() - 0.5) * 10; data[i] += z; data[i + 1] += z; data[i + 2] += z; }
  return { f: { data, w, h }, enemies, outside, isOut, cx0, cy0 };
}

function bench(mod, extraColors) {
  let found = 0, total = 0, fp = 0, xFound = 0, xTotal = 0, wallOk = 0, wallN = 0, ms = 0, runs = 0;
  const misses = {};
  for (let s = 1; s <= 24; s++) {
    const ppt = [14, 18, 24, 30][s % 4];
    const F = makeFrame(s * 7919, ppt, s % 3 === 0 ? extraColors : null);
    const t0 = process.hrtime.bigint();
    const blobs = mod.detect(F.f, ppt) || [];
    ms += Number(process.hrtime.bigint() - t0) / 1e6; runs++;
    const used = new Set();
    for (const e of F.enemies) {
      let hit = -1;
      blobs.forEach((b, i) => { if (!used.has(i) && Math.hypot(b.cx - e.cx, b.cy - e.cy) < Math.max(3, 0.6 * e.r) && b.r > 0.5 * e.r && b.r < 1.9 * e.r + 2) hit = i; });
      total++; if (e.extra) xTotal++;
      if (hit >= 0) { used.add(hit); found++; if (e.extra) xFound++; }
      else { const k = e.cy + e.r > F.outside[0].y - 2 ? 'encostado_na_parede' : 'livre'; misses[k] = (misses[k] || 0) + 1; }
    }
    blobs.forEach((b, i) => {
      if (used.has(i) || b.r < 0.16 * ppt) return;
      if (Math.hypot(b.cx - F.cx0, b.cy - F.cy0) < 1.6 * ppt) return;           // o proprio jogador / nome
      if (F.enemies.some(e => Math.hypot(b.cx - e.cx, b.cy - e.cy) < e.r + b.r)) return; // pedaco de inimigo
      fp++;
    });
    const probe = mod.wallProbeFactory(F.f, ppt, F.cx0, F.cy0);
    const R = rng(s);
    for (let k = 0; k < 40; k++) {
      const tx = (R() - 0.5) * 2 * (F.f.w / 2 - 4) / ppt, ty = (R() - 0.5) * 2 * (F.f.h / 2 - 4) / ppt;
      const x = F.cx0 + tx * ppt, y = F.cy0 + ty * ppt, rr = 0.47 * ppt;
      let truth = false;
      for (let a = 0; a < 16 && !truth; a++) { const px = x + Math.cos(a * Math.PI / 8) * rr, py = y + Math.sin(a * Math.PI / 8) * rr; if (F.isOut(Math.round(px), Math.round(py)) || px < 3 || py < 3 || px >= F.f.w - 3 || py >= F.f.h - 3) truth = true; }
      if (F.isOut(Math.round(x), Math.round(y))) truth = true;
      const near = F.outside.some(o => x > o.x - rr - 0.5 * ppt && x < o.x + o.w + rr + 0.5 * ppt && y > o.y - rr - 0.5 * ppt && y < o.y + o.h + rr + 0.5 * ppt);
      if (!truth && near) continue; // faixa de margem: qualquer resposta vale
      wallN++; if (!!probe(tx, ty) === truth) wallOk++;
    }
  }
  const r3 = v => Math.round(v * 1000) / 1000;
  return { ok: true, recall: r3(found / Math.max(1, total)), falsosPositivos: fp, paredes: r3(wallOk / Math.max(1, wallN)),
    coresDaMorte: xTotal ? r3(xFound / xTotal) : null, perdidos: misses, msPorQuadro: r3(ms / runs), inimigos: total };
}

function main() {
  const [cmd, path, colorsPath] = process.argv.slice(2);
  try {
    const { mod, rejected } = load(path);
    if (cmd === 'check') return console.log(JSON.stringify({ ok: true, rejected: Object.keys(rejected).length ? rejected : null }));
    if (cmd === 'bench') {
      let extra = [];
      if (colorsPath) try { extra = JSON.parse(fs.readFileSync(colorsPath, 'utf8')); } catch (_) {}
      return console.log(JSON.stringify({ ...bench(mod, extra), rejected: Object.keys(rejected).length ? rejected : null }));
    }
    console.log(JSON.stringify({ ok: false, error: 'uso: check|bench vision.js [cores.json]' }));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: String(e && e.message || e).slice(0, 400) }));
  }
}
main();
