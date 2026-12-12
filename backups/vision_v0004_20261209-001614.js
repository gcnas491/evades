// @vision-version 4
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
  floorLuma: 150,        // cinza claro sem cor acima disso = chao/grade/zona segura
  floorChroma: 15,
  auraLuma: 190,         // muito claro e pouco saturado = aura/chao colorido (nao e inimigo)
  auraChroma: 90,
  outsideLo: 30,         // faixa de luma da cor "fora da area" (parede)
  outsideHi: 70,
  outsideChroma: 10,
  erode: 0,              // 1 = remove linhas finas de 1px antes de agrupar
  minTiles: 0.14,        // raio minimo de inimigo (tiles)
  maxTiles: 4.5,         // raio maximo de inimigo (tiles)
  maxFillAspect: 1.35,   // componente cheio e comprido = faixa/retangulo, nao inimigo
  stripFill: 0.85,       // ...com preenchimento acima disso (2 bolas encostadas ~0.78)
  rectFill: 0.9,         // componente que preenche > 90% da caixa = retangulo
  roundMin: 0.55,        // fracao minima do anel em volta que nao e inimigo (circulo isolado ~1, faixa ~0.3)
  peakMerge: 0.9,        // pico dentro de 90% do raio de um circulo ja aceito = mesmo inimigo
  wallMargin: 0.12,
  colorEdge: 40,         // v2: diferenca de cor (0-255) que separa dois objetos encostados
  outline: 1,            // v2: pixels de contorno escuro somados ao raio
  fitMinRays: 9,         // v2: pontas de borda real necessarias (de 24) para aceitar um circulo
  fitMaxErr: 0.1,        // v2: erro maximo do ajuste de circulo (fracao do raio)
  fitMinInside: 0.8,     // v2: fracao do miolo do circulo que precisa ser do mesmo inimigo
  rescueMinTiles: 0.3,   // v2: o resgate so acrescenta inimigos com raio >= isso (tiles)
  rescueBigTiles: 0.8,   // v2: abaixo disso o resgate exige circulo limpo (sem descartar pontas)
  rescueScale: 2,        // v2: resgate roda em 1/2 da resolucao (1 = resolucao cheia, mais lento)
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

let BUF1 = null;
/* 1) marca pixels "de inimigo"; 2) separa componentes e descarta retangulos (faixas, HUD);
 * 3) mapa de distancia ate a borda: cada pico vira um circulo (separa inimigos encostados). */
function detectBase(f, ppt) {
  const { data, w, h } = f, n = w * h;
  if (!BUF1 || BUF1.n !== n) BUF1 = { n, raw: new Uint8Array(n), mask: new Uint8Array(n), comp: new Int32Array(n), dt: new Uint16Array(n), stack: new Int32Array(n) };
  const { raw, mask, comp, dt, stack } = BUF1;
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


/* v2: circulo que melhor passa por m pontos (minimos quadrados algebrico). */
function fitCircle(xs, ys, m, px, py) {
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0;
  for (let i = 0; i < m; i++) {
    const x = xs[i] - px, y = ys[i] - py, z = x * x + y * y;
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z; sz += z;
  }
  const A = [[sxx, sxy, sx, -sxz], [sxy, syy, sy, -syz], [sx, sy, m, -sz]];
  for (let c = 0; c < 3; c++) {
    let piv = c; for (let r2 = c + 1; r2 < 3; r2++) if (Math.abs(A[r2][c]) > Math.abs(A[piv][c])) piv = r2;
    if (Math.abs(A[piv][c]) < 1e-9) return null;
    const t = A[c]; A[c] = A[piv]; A[piv] = t;
    for (let r2 = 0; r2 < 3; r2++) if (r2 !== c) { const f2 = A[r2][c] / A[c][c]; for (let k = c; k < 4; k++) A[r2][k] -= f2 * A[c][k]; }
  }
  const D = A[0][3] / A[0][0], E = A[1][3] / A[1][1], F = A[2][3] / A[2][2];
  const ocx = -D / 2, ocy = -E / 2, rr = ocx * ocx + ocy * ocy - F;
  if (!(rr > 0)) return null;
  const r = Math.sqrt(rr), cx = px + ocx, cy = py + ocy;
  let err = 0;
  for (let i = 0; i < m; i++) { const e = Math.hypot(xs[i] - cx, ys[i] - cy) - r; err += e * e; }
  return { cx, cy, r, err: Math.sqrt(err / m) / Math.max(r, 1) };
}

let BUF = null;
/* v2 (atualizacao v5.5): separa por COR, nao so por "e inimigo ou nao".
 * Antes, um inimigo gigante encostado na HUD, em outro inimigo de outra cor ou na
 * borda da tela virava uma mancha so e era descartado: a Jogadora nao via o gigante.
 * 1) marca pixels "de inimigo"; 2) agrupa vizinhos so se a cor for parecida
 *    (gigante cinza != HUD escura != faixa amarela) e descarta retangulos;
 * 3) mapa de distancia ate a borda do grupo: cada pico vira um circulo;
 * 4) confirma o circulo olhando um anel logo fora dele (cor diferente = borda real). */
function cdist(d, a, b) {
  return Math.max(Math.abs(d[a] - d[b]), Math.abs(d[a + 1] - d[b + 1]), Math.abs(d[a + 2] - d[b + 2]));
}
function detectRescue(f, ppt, base) {
  const { data, w, h } = f, n = w * h;
  if (!BUF || BUF.n !== n) BUF = { n, raw: new Uint8Array(n), mask: new Uint8Array(n), comp: new Int32Array(n), dt: new Uint16Array(n), stack: new Int32Array(n), occ: new Uint8Array(n) };
  const { raw, mask, comp, dt, stack, occ } = BUF;
  for (let p = 0, i = 0; p < n; p++, i += 4) raw[p] = isEnemyPixel(data[i], data[i + 1], data[i + 2]) ? 1 : 0;
  if (VCFG.erode >= 1) {
    mask.fill(0);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (raw[p] && raw[p - 1] && raw[p + 1] && raw[p - w] && raw[p + w]) mask[p] = 1;
    }
  } else mask.set(raw);
  occ.fill(0);
  const grow = VCFG.erode >= 1 ? 1 : 0;
  const rmin = VCFG.minTiles * ppt, rmax = VCFG.maxTiles * ppt, E = VCFG.colorEdge;
  // grupos de cor parecida: descarta retangulos (HUD, faixas, celulas da faixa amarela) e coisas pequenas
  comp.fill(0);
  let id = 0;
  const members = [];
  for (let s = 0; s < n; s++) {
    if (!mask[s] || comp[s]) continue;
    id++;
    let sp = 0, cnt = 0, minx = w, maxx = 0, miny = h, maxy = 0;
    stack[sp++] = s; comp[s] = id; members.length = 0;
    while (sp) {
      const c = stack[--sp], cx = c % w, cy = (c / w) | 0, ci = c * 4; cnt++; members.push(c);
      if (cx < minx) minx = cx; if (cx > maxx) maxx = cx;
      if (cy < miny) miny = cy; if (cy > maxy) maxy = cy;
      if (cx > 0 && mask[c - 1] && !comp[c - 1] && cdist(data, ci, ci - 4) <= E) { comp[c - 1] = id; stack[sp++] = c - 1; }
      if (cx < w - 1 && mask[c + 1] && !comp[c + 1] && cdist(data, ci, ci + 4) <= E) { comp[c + 1] = id; stack[sp++] = c + 1; }
      if (cy > 0 && mask[c - w] && !comp[c - w] && cdist(data, ci, ci - 4 * w) <= E) { comp[c - w] = id; stack[sp++] = c - w; }
      if (cy < h - 1 && mask[c + w] && !comp[c + w] && cdist(data, ci, ci + 4 * w) <= E) { comp[c + w] = id; stack[sp++] = c + w; }
    }
    const bw = maxx - minx + 1, bh = maxy - miny + 1;
    const fill = cnt / (bw * bh), aspect = Math.max(bw, bh) / Math.min(bw, bh);
    const rect = (fill > VCFG.stripFill && aspect > VCFG.maxFillAspect) || (fill > VCFG.rectFill && bw * bh > 16);
    const tiny = bw < 2 * rmin * 0.7 || bh < 2 * rmin * 0.7;
    if (rect || tiny) for (const c of members) { mask[c] = 0; if (rect && bw * bh > 4 * rmin * rmin) occ[c] = 1; }
  }
  // mapa de distancia (chanfro 3-4): zero fora da mascara E na fronteira entre grupos de cores diferentes.
  // A borda da tela NAO zera: inimigo cortado pela borda continua com o raio certo.
  for (let p = 0; p < n; p++) {
    if (occ[p]) { dt[p] = 60000; continue; }      // HUD/faixa na frente: tapa o inimigo, nao e a borda dele
    if (!mask[p]) { dt[p] = 0; continue; }
    const x = p % w, y = (p / w) | 0, c = comp[p];
    const cut = (x > 0 && mask[p - 1] && comp[p - 1] !== c) || (x < w - 1 && mask[p + 1] && comp[p + 1] !== c) ||
                (y > 0 && mask[p - w] && comp[p - w] !== c) || (y < h - 1 && mask[p + w] && comp[p + w] !== c);
    dt[p] = cut ? 0 : 60000;
  }
  const BIG = 60000;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x; if (!dt[p]) continue;
    let v = dt[p];
    const L = x > 0 ? dt[p - 1] : BIG, U = y > 0 ? dt[p - w] : BIG;
    const UL = x > 0 && y > 0 ? dt[p - w - 1] : BIG, UR = x < w - 1 && y > 0 ? dt[p - w + 1] : BIG;
    v = Math.min(v, L + 3, U + 3, UL + 4, UR + 4);
    dt[p] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const p = y * w + x; if (!dt[p]) continue;
    let v = dt[p];
    const R = x < w - 1 ? dt[p + 1] : BIG, D = y < h - 1 ? dt[p + w] : BIG;
    const DR = x < w - 1 && y < h - 1 ? dt[p + w + 1] : BIG, DL = x > 0 && y < h - 1 ? dt[p + w - 1] : BIG;
    v = Math.min(v, R + 3, D + 3, DR + 4, DL + 4);
    dt[p] = v;
  }
  // picos locais -> circulos (maior primeiro; pico dentro de um circulo aceito e ignorado)
  const minD = Math.max(3, Math.round(rmin * 3)), peaks = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x, v = dt[p];
    if (v < minD || v >= BIG || !mask[p]) continue;
    if (v < dt[p - 1] || v < dt[p + 1] || v < dt[p - w] || v < dt[p + w] ||
        v < dt[p - w - 1] || v < dt[p - w + 1] || v < dt[p + w - 1] || v < dt[p + w + 1]) continue;
    peaks.push(p);
  }
  peaks.sort((a, b) => dt[b] - dt[a]);
  const out = [];
  const R0 = 24, maxStep = Math.ceil(rmax * 1.1) + 4;
  const xs = new Float64Array(R0), ys = new Float64Array(R0);
  for (const p of peaks) {
    const px = p % w, py = (p / w) | 0, id0 = comp[p];
    let inside = false;
    for (const o of out) { const dx = o.cx - px, dy = o.cy - py; if (dx * dx + dy * dy < (o.r * VCFG.peakMerge) ** 2) { inside = true; break; } }
    if (inside) continue;
    { // ja visto pela v1 e do mesmo tamanho: nao gasta tempo
      const rd = dt[p] / 3;
      if (base.some(k => (k.cx - px) ** 2 + (k.cy - py) ** 2 < k.r * k.r && rd < k.r * 1.2)) continue;
    }
    // 2o caminho (novo): inimigo tapado (HUD, borda da tela, parede) ou encostado em outro de outra cor.
    // raios saindo do pico ate sair do grupo de cor. Ponta em chao/contorno/outra cor = borda real;
    // ponta na borda da tela, na parede/HUD escura ou em faixa removida = tapado (nao usa).
    let m = 0, occN = 0;
    for (let k = 0; k < R0; k++) {
      const ca = Math.cos(k * Math.PI / 12), sa = Math.sin(k * Math.PI / 12);
      let d = 1, x = px, y = py, q = p;
      for (; d <= maxStep; d++) {
        x = Math.round(px + ca * d); y = Math.round(py + sa * d);
        if (x < 0 || y < 0 || x >= w || y >= h) break;
        q = y * w + x;
        if (!mask[q] || comp[q] !== id0) break;
      }
      if (d > maxStep || x < 0 || y < 0 || x >= w || y >= h || occ[q]) { occN++; continue; }
      const qi = q * 4;
      if (!raw[q] && isOutside(data[qi], data[qi + 1], data[qi + 2])) {
        // cinza escuro fino com chao logo depois = contorno do inimigo (borda real); grosso = parede/HUD (tapado)
        let thin = false;
        for (let e = 1; e <= 4; e++) {
          const x2 = Math.round(px + ca * (d + e)), y2 = Math.round(py + sa * (d + e));
          if (x2 < 0 || y2 < 0 || x2 >= w || y2 >= h) break;
          const j = (y2 * w + x2) * 4;
          if (!isOutside(data[j], data[j + 1], data[j + 2])) { thin = true; break; }
        }
        if (!thin) { occN++; continue; }
      }
      xs[m] = px + ca * (d - 0.5); ys[m] = py + sa * (d - 0.5); m++;
    }
    if (m < VCFG.fitMinRays) continue;
    // circulo que melhor passa pelas pontas (ajuste algebrico) -> centro e raio mesmo com parte tapada.
    // Pontas que pararam antes (outro inimigo por cima da borda) saem e o ajuste e refeito.
    let fit = fitCircle(xs, ys, m, px, py);
    const firstErr = fit ? fit.err : 1;
    for (let round = 0; round < 3 && fit && fit.err > VCFG.fitMaxErr; round++) {
      let k2 = 0;
      for (let i = 0; i < m; i++) {
        const e = Math.abs(Math.hypot(xs[i] - fit.cx, ys[i] - fit.cy) - fit.r) / fit.r;
        if (e <= Math.max(VCFG.fitMaxErr, fit.err)) { xs[k2] = xs[i]; ys[k2] = ys[i]; k2++; }
      }
      if (k2 === m || k2 < VCFG.fitMinRays) break;
      m = k2; fit = fitCircle(xs, ys, m, px, py);
    }
    if (!fit) continue;
    const { cx, cy, err } = fit;
    let r = fit.r;
    const ocx = cx - px, ocy = cy - py;
    if (err > VCFG.fitMaxErr) continue;                       // pontas nao formam circulo: faixa, texto, borda
    if (Math.hypot(ocx, ocy) > r) continue;                   // pico fora do proprio circulo: ajuste ruim
    // por dentro o circulo precisa ser do mesmo grupo de cor (ou tapado): anel de tinta, texto e cantos nao passam
    let inN = 0, tot = 0;
    for (let k = 0; k < 16; k++) for (const fr of [0.35, 0.7]) {
      const x = Math.round(cx + Math.cos(k * Math.PI / 8) * r * fr), y = Math.round(cy + Math.sin(k * Math.PI / 8) * r * fr);
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      tot++; const q = y * w + x; if (comp[q] === id0 || occ[q]) inN++;
    }
    if (tot < 8 || inN / tot < VCFG.fitMinInside) continue;
    r += grow + VCFG.outline;
    if (r > rmax || r < Math.max(rmin, VCFG.rescueMinTiles * ppt)) continue;
    // pequeno so entra se ja era redondo sem tirar pontas (quadradinho da faixa amarela nao passa)
    if (r < VCFG.rescueBigTiles * ppt && firstErr > VCFG.fitMaxErr) continue;
    out.push({ cx, cy, r });
    if (out.length > 120) break;
  }
  // o mesmo inimigo pode gerar varios picos: fica so o maior circulo
  out.sort((p, q) => q.r - p.r);
  const res = [];
  for (const o of out) {
    if (res.some(k => Math.hypot(k.cx - o.cx, k.cy - o.cy) < k.r * VCFG.peakMerge)) continue;
    res.push(o);
  }
  return res;
}


/* v2: junta os dois. Tudo que a v1 via continua igual; o resgate so ACRESCENTA
 * inimigos que a v1 perdia (gigante tapado pela HUD/borda, encostado em outra cor). */
let HALF = null;
function detect(f, ppt) {
  const base = detectBase(f, ppt);
  // resgate em meia resolucao (4x mais rapido): serve para inimigos medios e grandes
  const S = VCFG.rescueScale | 0 || 1;
  let extra;
  if (S > 1) {
    const w2 = Math.floor(f.w / S), h2 = Math.floor(f.h / S);
    if (!HALF || HALF.w !== w2 || HALF.h !== h2) HALF = { w: w2, h: h2, data: new Uint8ClampedArray(w2 * h2 * 4) };
    const d = f.data, o = HALF.data;
    for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
      const i = ((y * S) * f.w + x * S) * 4, j = (y * w2 + x) * 4;
      o[j] = d[i]; o[j + 1] = d[i + 1]; o[j + 2] = d[i + 2]; o[j + 3] = 255;
    }
    const b2 = base.map(k => ({ cx: k.cx / S, cy: k.cy / S, r: k.r / S }));
    extra = detectRescue(HALF, ppt / S, b2).map(k => ({ cx: k.cx * S + (S - 1) / 2, cy: k.cy * S + (S - 1) / 2, r: k.r * S }));
  } else extra = detectRescue(f, ppt, base);
  const out = base.slice();
  for (const o of extra) {
    let dup = false;
    for (let i = 0; i < out.length; i++) {
      const k = out[i], d = Math.hypot(k.cx - o.cx, k.cy - o.cy);
      if (d < Math.max(k.r, o.r) * VCFG.peakMerge) {
        // mesmo inimigo: se o resgate achou bem maior (a v1 so viu um pedaco), fica com o do resgate
        if (o.r > k.r * 1.3 && d < o.r) out[i] = o;
        dup = true; break;
      }
    }
    if (!dup) out.push(o);
  }
  // inimigos pequenos por cima de um gigante continuam (sao inimigos de verdade, com contorno proprio)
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
