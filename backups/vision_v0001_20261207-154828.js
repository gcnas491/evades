// @vision-version 1
/* =====================================================================
 *  VISAO DA IA JOGADORA (editavel pela IA EXAMINADORA)
 *
 *  Recebe SO os pixels da tela (RGBA) e devolve onde estao os inimigos e
 *  as paredes. Carregado pelo userscript via new Function('lib', codigo).
 *  REGRAS (o validador rejeita a mudanca se quebrar qualquer uma):
 *   1. Usar so `lib` e os argumentos (pixels). Proibido: game, window,
 *      document, fetch, eval, Function, localStorage, WebSocket, setTimeout,
 *      setInterval, import, require, deathCounter, inMenu.
 *   2. O arquivo precisa terminar com: return { VCFG, detect, wallProbeFactory };
 *   3. detect(f, ppt) -> [{ cx, cy, r }] em pixels do quadro f.
 *      f = { data: Uint8ClampedArray RGBA, w, h }; ppt = pixels por tile.
 *   4. wallProbeFactory(f, ppt, cx, cy) -> (tx, ty) => true se o corpo do
 *      jogador (raio 0.47 tile) em (tx, ty) tiles do centro bate em parede.
 *   5. Precisa rodar em poucos ms (o teste mede o tempo).
 *
 *  Cores do Evades (sandbox Ravel):
 *   chao branco ~(248,248,248), linhas da grade ~(224..232), zona segura
 *   cinza ~(192,192,192), FORA DA AREA/parede ~(48..56) cinza escuro,
 *   faixa de saida amarela, auras claras (rosa/azul) com luma > 190.
 *   Inimigos: cinza ~(144) com borda escura, preto ~(0..32), azul escuro
 *   ~(0,56,96), roxo, laranja, verde, azul claro, vermelho...
 * ===================================================================== */
'use strict';
const { SQ } = lib;

/* Valores que a examinadora pode ajustar. */
const VCFG = {
  floorLuma: 170,        // cinza claro sem cor acima disso = chao/grade/zona segura
  floorChroma: 20,
  auraLuma: 190,         // muito claro e pouco saturado = aura/chao colorido (nao e inimigo)
  auraChroma: 90,
  outsideLo: 38,         // faixa de luma da cor "fora da area" (parede)
  outsideHi: 64,
  outsideChroma: 12,
  erode: 0,              // 1 = remove linhas finas de 1px antes de agrupar
  minTiles: 0.14,        // raio minimo de inimigo (tiles)
  maxTiles: 4.5,         // raio maximo de inimigo (tiles)
  maxFillAspect: 1.35,   // componente cheio e comprido = faixa/retangulo, nao inimigo
  stripFill: 0.85,       // ...com preenchimento acima disso (2 bolas encostadas ~0.78)
  rectFill: 0.9,         // componente que preenche > 90% da caixa = retangulo
  roundMin: 0.55,        // fracao minima do anel em volta que nao e inimigo (circulo isolado ~1, faixa ~0.3)
  peakMerge: 0.9,        // pico dentro de 90% do raio de um circulo ja aceito = mesmo inimigo
  wallMargin: 0.12,
};

function isOutside(r, g, b) {
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
  const l = 0.299 * r + 0.587 * g + 0.114 * b;
  return hi - lo < VCFG.outsideChroma && l >= VCFG.outsideLo && l <= VCFG.outsideHi;
}

function isEnemyPixel(r, g, b) {
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b), chroma = hi - lo;
  const l = 0.299 * r + 0.587 * g + 0.114 * b;
  if (l >= VCFG.floorLuma && chroma < VCFG.floorChroma) return false;   // chao, grade, zona segura
  if (l > VCFG.auraLuma && chroma <= VCFG.auraChroma) return false;     // auras claras
  if (isOutside(r, g, b)) return false;                                  // fora da area / parede
  return true;
}

let BUF = null;
/* 1) marca pixels "de inimigo"; 2) separa componentes e descarta retangulos (faixas, HUD);
 * 3) mapa de distancia ate a borda: cada pico vira um circulo (separa inimigos encostados). */
function detect(f, ppt) {
  const { data, w, h } = f, n = w * h;
  if (!BUF || BUF.n !== n) BUF = { n, raw: new Uint8Array(n), mask: new Uint8Array(n), comp: new Int32Array(n), dt: new Uint16Array(n), stack: new Int32Array(n) };
  const { raw, mask, comp, dt, stack } = BUF;
  for (let p = 0, i = 0; p < n; p++, i += 4) raw[p] = isEnemyPixel(data[i], data[i + 1], data[i + 2]) ? 1 : 0;
  if (VCFG.erode >= 1) {
    mask.fill(0);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (raw[p] && raw[p - 1] && raw[p + 1] && raw[p - w] && raw[p + w]) mask[p] = 1;
    }
  } else mask.set(raw);
  const grow = VCFG.erode >= 1 ? 1 : 0;
  const rmin = VCFG.minTiles * ppt, rmax = VCFG.maxTiles * ppt;
  // componentes: descarta retangulos cheios e coisas pequenas demais
  comp.fill(0);
  let id = 0;
  for (let s = 0; s < n; s++) {
    if (!mask[s] || comp[s]) continue;
    id++;
    let sp = 0, cnt = 0, minx = w, maxx = 0, miny = h, maxy = 0;
    stack[sp++] = s; comp[s] = id;
    const members = [];
    while (sp) {
      const c = stack[--sp], cx = c % w, cy = (c / w) | 0; cnt++; members.push(c);
      if (cx < minx) minx = cx; if (cx > maxx) maxx = cx;
      if (cy < miny) miny = cy; if (cy > maxy) maxy = cy;
      if (cx > 0 && mask[c - 1] && !comp[c - 1]) { comp[c - 1] = id; stack[sp++] = c - 1; }
      if (cx < w - 1 && mask[c + 1] && !comp[c + 1]) { comp[c + 1] = id; stack[sp++] = c + 1; }
      if (cy > 0 && mask[c - w] && !comp[c - w]) { comp[c - w] = id; stack[sp++] = c - w; }
      if (cy < h - 1 && mask[c + w] && !comp[c + w]) { comp[c + w] = id; stack[sp++] = c + w; }
    }
    const bw = maxx - minx + 1, bh = maxy - miny + 1;
    const fill = cnt / (bw * bh), aspect = Math.max(bw, bh) / Math.min(bw, bh);
    const rect = (fill > VCFG.stripFill && aspect > VCFG.maxFillAspect) || fill > VCFG.rectFill;
    const tiny = bw < 2 * rmin * 0.7 || bh < 2 * rmin * 0.7;
    if (rect || tiny) for (const c of members) mask[c] = 0;
  }
  // mapa de distancia (chanfro 3-4) ate o pixel mais proximo fora da mascara
  for (let p = 0; p < n; p++) dt[p] = mask[p] ? 60000 : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x; if (!dt[p]) continue;
    let v = dt[p];
    if (x === 0 || y === 0) v = 3;
    else {
      v = Math.min(v, dt[p - 1] + 3, dt[p - w] + 3, dt[p - w - 1] + 4);
      if (x < w - 1) v = Math.min(v, dt[p - w + 1] + 4);
    }
    dt[p] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const p = y * w + x; if (!dt[p]) continue;
    let v = dt[p];
    if (x === w - 1 || y === h - 1) v = Math.min(v, 3);
    else {
      v = Math.min(v, dt[p + 1] + 3, dt[p + w] + 3, dt[p + w + 1] + 4);
      if (x > 0) v = Math.min(v, dt[p + w - 1] + 4);
    }
    dt[p] = v;
  }
  // picos locais -> circulos (maior primeiro; pico dentro de um circulo aceito e ignorado)
  const minD = Math.max(3, Math.round(rmin * 3)), peaks = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x, v = dt[p];
    if (v < minD) continue;
    if (v < dt[p - 1] || v < dt[p + 1] || v < dt[p - w] || v < dt[p + w] ||
        v < dt[p - w - 1] || v < dt[p - w + 1] || v < dt[p + w - 1] || v < dt[p + w + 1]) continue;
    peaks.push(p);
  }
  peaks.sort((a, b) => dt[b] - dt[a]);
  const out = [];
  for (const p of peaks) {
    const r = dt[p] / 3 + 0.5 + grow;
    if (r > rmax) continue;
    const cx = p % w, cy = (p / w) | 0;
    let inside = false;
    for (const o of out) { const dx = o.cx - cx, dy = o.cy - cy; if (dx * dx + dy * dy < (o.r * VCFG.peakMerge) ** 2) { inside = true; break; } }
    if (inside) continue;
    // redondo? um anel logo fora do circulo deve ser quase todo "nao inimigo"
    // (faixas e bordas continuam dos dois lados e sao descartadas aqui)
    let freeN = 0;
    for (let k = 0; k < 24; k++) {
      const a = k * Math.PI / 12, x = Math.round(cx + Math.cos(a) * (r + 2)), y = Math.round(cy + Math.sin(a) * (r + 2));
      if (x < 0 || y < 0 || x >= w || y >= h || !mask[y * w + x]) freeN++;
    }
    if (freeN / 24 < VCFG.roundMin) continue;
    out.push({ cx, cy, r });
    if (out.length > 120) break;
  }
  return out;
}

function wallProbeFactory(f, ppt, cxs, cys) {
  const { data, w, h } = f;
  const bodyRadius = 0.47 + VCFG.wallMargin;
  const perimeter = [[0, 0], [1, 0], [SQ, SQ], [0, 1], [-SQ, SQ], [-1, 0], [-SQ, -SQ], [0, -1], [SQ, -SQ]];
  return (tx, ty) => {
    for (const [ox, oy] of perimeter) {
      const x = Math.round(cxs + (tx + ox * bodyRadius) * ppt);
      const y = Math.round(cys + (ty + oy * bodyRadius) * ppt);
      if (x < 3 || y < 3 || x >= w - 3 || y >= h - 3) return true;
      const i = (y * w + x) * 4;
      if (isOutside(data[i], data[i + 1], data[i + 2])) return true;
    }
    return false;
  };
}

return { VCFG, detect, wallProbeFactory };
