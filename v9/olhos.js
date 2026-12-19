'use strict';
/* v9 — OLHOS DA JOGADORA no simulador.
 * Usa o MESMO código do Tampermonkey, sem mudar uma linha: o CFG, o rastreio de alvos (filtro de
 * pellets por movimento) e o objeto Vision são recortados do evades-ai-jogadora.user.js e a visão é
 * a mesma player/vision.js. A única troca: em vez de ler o canvas do navegador, Vision.grab() devolve
 * o quadro desenhado pelo simulador (só pixels: { data, w, h }).
 * Regra fixa: nada do simulador além dos pixels entra aqui. */
const fs = require('fs'), path = require('path');
const SQ = Math.SQRT1_2, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const DIRS = [[0, 0], [1, 0], [SQ, SQ], [0, 1], [-SQ, SQ], [-1, 0], [-SQ, -SQ], [0, -1], [SQ, -SQ]];
const FORBIDDEN = /\b(game|window|document|globalThis|self|top|parent|fetch|XMLHttpRequest|eval|Function|import|require|localStorage|sessionStorage|indexedDB|WebSocket|Worker|setTimeout|setInterval|deathCounter|inMenu|process|constructor|prototype|__proto__)\b/;
const stripComments = c => c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');

function recorte(src, inicio, fim) {
  const a = src.indexOf(inicio); if (a < 0) throw new Error('não achei no userscript: ' + inicio);
  const b = src.indexOf(fim, a + inicio.length); if (b < 0) throw new Error('fim não achado: ' + inicio);
  return src.slice(a, b + fim.length);
}
function carregarFontes(lt) {
  const us = fs.readFileSync(path.join(lt, 'player', 'evades-ai-jogadora.user.js'), 'utf8').replace(/\r\n/g, '\n');
  const cfg = recorte(us, '  const CFG = {', '\n  };\n');
  const a = us.indexOf('  function novoParado('), t = us.indexOf('function trackTargets(', a), b = us.indexOf('\n  }\n', t);
  if (a < 0 || t < 0 || b < 0) throw new Error('não achei o rastreio de alvos no userscript');
  const rastro = us.slice(a, b + 5);
  const vision = recorte(us, '  const Vision = {', '\n  };\n');
  const visao = fs.readFileSync(path.join(lt, 'player', 'vision.js'), 'utf8');
  return { cfg, rastro, vision, visao };
}

/* Um par de olhos por mundo (cada um com a sua memória, como uma aba do navegador). */
function criarOlhos(lt, fontes) {
  const F = fontes || carregarFontes(lt);
  if (stripComments(F.visao).match(FORBIDDEN)) throw new Error('vision.js tem token proibido');
  const impl = new Function('lib', F.visao)({ SQ, clamp });
  const relogio = { t: 0, now() { return this.t; } };
  const corpo = F.cfg + '\n' + F.rastro + '\n' + F.vision + '\n  return { CFG, Vision };';
  const fab = new Function('performance', 'VisionMod', 'Brain', 'DIRS', 'SQ', 'clamp', 'document', 'centralCoreTraining', 'EvadesNeural', corpo);
  const VisionMod = { version: 'sim', impl };
  const { CFG, Vision } = fab(relogio, VisionMod, { version: 'sim' }, DIRS, SQ, clamp, undefined, true, require(path.join(lt, 'player', 'neural.js')));
  /* Escala fixa: no seu jogo real a calibração automática sempre deu 18 px/tile (= 32 px/tile x 720/1280;
   * as 30 últimas mortes gravadas dizem pxPerTile 18). No simulador a calibração erra perto das bordas
   * da área, então usamos o mesmo valor fixo pelo próprio CFG do Tampermonkey (visionPxPerTile). */
  CFG.visionPxPerTile = 32;
  let quadro = null;
  Vision.grab = () => quadro;
  return {
    CFG, Vision,
    /* f = { data, w, h } (só pixels); ms = relógio do jogo */
    ler(f, ms) {
      relogio.t = ms;
      // mesmo recorte do Tampermonkey (CFG.visionRoi): a tela inteira tem f.w x f.h; a visão recebe só a faixa do meio
      const R = CFG.visionRoi, sy = Math.floor(f.h * R.y), sh = Math.floor(f.h * R.h), sx = Math.floor(f.w * R.x), sw = Math.floor(f.w * R.w);
      let data = f.data;
      if (sx || sy || sw !== f.w || sh !== f.h) {
        data = new Uint8ClampedArray(sw * sh * 4);
        for (let y = 0; y < sh; y++) data.set(f.data.subarray(((y + sy) * f.w + sx) * 4, ((y + sy) * f.w + sx + sw) * 4), y * sw * 4);
      }
      quadro = { data, w: sw, h: sh, sx, sy, cw: f.w, ch: f.h, scale: f.w / 1280 };
      this.ultimo = quadro;
      // o filtro da grade (_gridHighpass) só nasce dentro do calibrate(); com escala fixa ele nunca roda.
      if (!Vision._gridHighpass) Vision.calibrate(quadro);
      return Vision.read();
    },
    comando(a) { Vision.lastCmd = [DIRS[a][0], DIRS[a][1]]; },
    zerar() {
      Vision.prev = []; Vision.prevT = 0; Vision.lastCmd = [0, 0]; Vision.travelDistance = 0;
      Vision.motion = { x: 0, y: 0, xValid: false, yValid: false }; Vision.heading = { x: 1, y: 0 };
      Vision._prevColMean = null; Vision._cand = null; Vision.lastScrollT = 0;
    },
  };
}
module.exports = { criarOlhos, carregarFontes, DIRS };
