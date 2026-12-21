'use strict';
/* v9.8 — EXPORTAR A CAMPEÃ PARA O TAMPERMONKEY (script independente, para o SEU servidor).
 * Junta num arquivo só: a rede campeã (pesos embutidos), neural.js, o userscript da Jogadora,
 * o brain.js e a vision.js atuais. Sem laboratório, sem servidor: roda sozinho no navegador.
 *
 * Para jogar IGUAL ao laboratório (antes ela só andava em linha reta):
 *   - quem decide é a REDE (antes a fase 'imitacao' devolvia a jogada do brain.js antigo);
 *   - sem os "empurrões" de rumo do userscript antigo (no laboratório eles não existem);
 *   - escala fixa 32 px/tile numa tela de 1280 de largura (= 18 px/tile na visão de 720), como no treino;
 *   - uma decisão a cada 100 ms (6 ticks), como no treino;
 *   - upgrades do Veydris: Voidborne até 5 alternando com Velocidade, Velocidade até 17, Regen até 3,
 *     o resto na Umbrel (só compra; nunca usa);
 *   - com a ponte do Windows, as teclas de upgrade também saem pela ponte.
 * Uso direto:  node v9\exportar_campea.js http://endereco-do-seu-servidor:porta  */
const fs = require('fs'), path = require('path');

const PUBLICOS = /(^|\.)evades\.io$|(^|\.)evades\.online$/i;   // servidores públicos: o exportador não gera para eles

function padroes(enderecos) {
  const out = [];
  for (let e of [].concat(enderecos || [])) {
    e = String(e || '').trim(); if (!e) continue;
    if (!/^[a-z]+:\/\//i.test(e)) e = 'http://' + e;
    let u; try { u = new URL(e); } catch (_) { throw new Error('endereço inválido: ' + e); }
    if (!/^https?:$/.test(u.protocol)) throw new Error('use http:// ou https:// (' + e + ')');
    if (PUBLICOS.test(u.hostname)) throw new Error(u.hostname + ' é servidor público: o exportador só gera para o seu servidor particular');
    const hp = u.hostname + (u.port ? ':' + u.port : '');
    out.push({ match: u.protocol + '//' + hp + '/*', origem: u.protocol + '//' + hp });
    if (u.hostname === 'localhost') out.push({ match: u.protocol + '//127.0.0.1' + (u.port ? ':' + u.port : '') + '/*', origem: u.protocol + '//127.0.0.1' + (u.port ? ':' + u.port : '') });
  }
  if (!out.length) throw new Error('diga o endereço do seu servidor (ex.: http://localhost:8080)');
  return out;
}

/* troca obrigatória: se não achar, para (melhor falhar aqui do que exportar algo que anda reto) */
function troca(src, de, para, nome) {
  const ok = typeof de === 'string' ? src.includes(de) : de.test(src);
  if (!ok) throw new Error('exportar: não achei "' + nome + '" no código. O userscript/neural.js mudou; mande o arquivo no chat.');
  return src.replace(de, para);
}
function trocaOpc(src, de, para, avisos, nome) {
  const ok = typeof de === 'string' ? src.includes(de) : de.test(src);
  if (!ok) { avisos.push(nome); return src; }
  return src.replace(de, para);
}
const semCabecalho = s => s.replace(/^\uFEFF?[\s\S]*?\/\/ ==\/UserScript==[^\n]*\n/, '');
const versaoDe = (code, tag) => { const m = code.match(new RegExp('@' + tag + '-version\\s+(\\d+)')); return m ? +m[1] : 1; };

function montar({ lt, rede, quem = 'J?', versao = 0, nota = null, enderecos }) {
  const avisos = [];
  const P = padroes(enderecos);
  const ler = f => fs.readFileSync(path.join(lt, 'player', f), 'utf8').replace(/\r\n/g, '\n');
  let nn = ler('neural.js'), us = semCabecalho(ler('evades-ai-jogadora.user.js'));
  const brain = fs.existsSync(path.join(lt, 'player', 'brain.js')) ? ler('brain.js') : null;
  const vision = fs.existsSync(path.join(lt, 'player', 'vision.js')) ? ler('vision.js') : null;
  if (!rede || !rede.L1) throw new Error('campeã sem rede');
  const feat = rede.feat || '?', nin = rede.nin || (rede.L1 && rede.L1.nin);

  /* ---------- neural.js: só a campeã, sem servidor, a REDE decide ---------- */
  nn = troca(nn, /const SLOT = [^\n]*;/, "const SLOT = 'c';", 'SLOT');
  nn = nn.replace(/typeof fetch === 'undefined'/g, 'false').replace(/typeof fetch !== 'undefined'/g, 'true').replace(/\bfetch\(/g, '__labFetch(');
  nn = troca(nn, /(async function loadFromServer\(\) \{\n)/, "$1    if (window.__CAMPEA_REDE) { const net = deserialize(window.__CAMPEA_REDE); if (net) { NN.net = net; NN.opt = makeAdam(net); NN.ready = true;\n" +
    "      Object.assign(CFG, { fase: 'dagger', mistura_professor: 0, seguranca: 0 });   // v9.8: a REDE joga sozinha (como na banca do laboratório)\n" +
    "      console.info('[Campea] rede embutida carregada; quem decide: a rede'); return; } }\n", 'loadFromServer');

  /* ---------- userscript ---------- */
  us = us.replace(/typeof fetch === 'undefined'/g, 'false').replace(/typeof fetch !== 'undefined'/g, 'true').replace(/\bfetch\(/g, '__labFetch(');
  us = troca(us, /const POP_MODE = [^\n]*;/, 'const POP_MODE = true;', 'POP_MODE');
  us = troca(us, /const POP_SLOT = [^\n]*;/, "const POP_SLOT = 'c';", 'POP_SLOT');
  us = troca(us, /const centralCoreTraining = [^\n]*;/, 'const centralCoreTraining = false;', 'centralCoreTraining');
  // sem "empurrões" de rumo nem troca da parada pelo brain: no laboratório a rede decide sozinha
  us = troca(us, 'if (res.action === 0) {', 'if (!__EXPORT && res.action === 0) {', 'fallback parada');
  us = troca(us, /if \(measured && Math\.hypot\(Vision\.heading\.x, Vision\.heading\.y\) > 0\.3 && forwardSpeed < 0\.8\) \{/,
    m => 'if (!__EXPORT && ' + m.slice(4), 'vigia de rumo');
  // escala fixa: a calibração do filtro da grade só nasce no calibrate() (igual aos olhos do laboratório)
  us = troca(us, /(\n(\s*)const calNow = !CFG\.visionPxPerTile)/, '\n$2if (CFG.visionPxPerTile && !this._gridHighpass) { try { this.calibrate(f); } catch (_) {} }$1', 'calNow');
  // upgrades pela ponte: aperta, avisa a ponte já, segura 120 ms, solta e avisa
  us = trocaOpc(us, 'pressUpgrade(k); upgradeHeld.add(k);\n        setTimeout(() => { releaseUpgrade(k); upgradeHeld.delete(k); }, 60);',
    'upgradeHeld.add(k); pressUpgrade(k); Bridge.send();\n        setTimeout(() => { releaseUpgrade(k); upgradeHeld.delete(k); Bridge.send(); }, 120);', avisos, 'upgrade pela ponte');
  us = trocaOpc(us, "ppt.addEventListener('change', () => { CFG.visionPxPerTile = parseFloat(ppt.value) || 0; Vision.pxPerTile = 0; });",
    "ppt.value = CFG.visionPxPerTile; ppt.title = 'px por tile na resolução do canvas (1280 de largura = 32)';\n" +
    "    ppt.addEventListener('change', () => { CFG.visionPxPerTile = parseFloat(ppt.value) || 32; Vision.pxPerTile = 0; Vision._gridHighpass = null; try { localStorage.setItem('campea.ppt', String(CFG.visionPxPerTile)); } catch (_) {} });", avisos, 'campo px/tile');
  const ajustes = `
  /* ===== v9.8: campeã exportada = mesmas condições do laboratório ===== */
  (function () {
    let ppt = 32; try { const v = parseFloat(localStorage.getItem('campea.ppt')); if (v > 4 && v < 200) ppt = v; } catch (_) {}
    Object.assign(CFG, { visionPxPerTile: ppt, visionTickMs: 100 });
    Vision.heading = { x: 1, y: 0 };
    try { PopView.maxStats = function () {}; } catch (_) {}      // nada de status no máximo: ela ganha os pontos como você
    // Veydris: Voidborne (4) até 5 alternando com Velocidade (1); Velocidade até 17; Regen (3) até 3; resto na Umbrel (5), sem usar
    Upgrader.stages = function () {
      const b = this.bought, d = this.done;
      b.void = b.void || 0; b.umbrel = b.umbrel || 0;
      const vel = !d.speed && b.speed < CFG.upgradeSpeedBuys, vb = !d.void && b.void < 5, reg = !d.regen && b.regen < CFG.upgradeRegenBuys;
      const st = [];
      if (vb && vel) { if (b.void <= b.speed) st.push(['4', 'void'], ['1', 'speed']); else st.push(['1', 'speed'], ['4', 'void']); }
      else if (vb) st.push(['4', 'void']);
      else if (vel) st.push(['1', 'speed']);
      if (reg) st.push(['3', 'regen']);
      st.push(['5', 'umbrel']);
      return st;
    };
  })();
`;
  us = troca(us, /\n  window\.EvadesAI = \{/, ajustes + '\n  window.EvadesAI = {', 'window.EvadesAI');

  const inst = (obj, code, tag) => code ? `  try { ${obj}.install(${JSON.stringify(code)}, ${versaoDe(code, tag)}, 'campea'); } catch (e) { console.error('[Campea] ${tag} embutido invalido', e); }\n` : '';
  us = troca(us, /(\n  try \{ Brain\.install\(FALLBACK_BRAIN[^\n]*\n[^\n]*\n)/, '$1' + inst('Brain', brain, 'brain'), 'Brain.install');
  us = troca(us, /(\n  try \{ VisionMod\.install\(FALLBACK_VISION[^\n]*\n[^\n]*\n)/, '$1' + inst('VisionMod', vision, 'vision'), 'VisionMod.install');

  const nome = 'Evades AI — Campeã ' + quem + ' v' + versao;
  const cab = ['// ==UserScript==', '// @name         ' + nome, '// @namespace    campea.evades.lab', '// @version      9.8.' + versao,
    '// @description  Rede campeã (' + feat + ', ' + quem + ' v' + versao + (nota != null ? ', nota ' + nota : '') + ') lendo só os pixels. F2 liga/desliga. Sem servidor do laboratório.',
    ...P.map(p => '// @match        ' + p.match), '// @grant        none', '// @run-at       document-idle', '// ==/UserScript=='].join('\n');
  const selo = `(function(){
  try {
    var el = document.createElement('div'); el.id = '__campea_badge';
    el.style.cssText = 'position:fixed;left:8px;top:8px;z-index:2147483647;background:#111d;color:#fff;font:12px/1.35 system-ui,sans-serif;padding:6px 9px;border-radius:8px;max-width:360px;cursor:pointer;white-space:pre-wrap';
    el.title = 'clique para esconder'; el.textContent = 'Campea ${quem} v${versao}: iniciando...'; el.onclick = function(){ el.remove(); };
    (document.body || document.documentElement).appendChild(el);
    var lines = ['Campea ${quem} v${versao}'];
    window.__campeaBadge = function(t){ lines.push(t); el.textContent = lines.slice(-6).join('\\n'); };
    window.addEventListener('error', function(e){ if (/campea|Evades AI/i.test(String(e.filename)+String(e.message))) window.__campeaBadge('! ' + e.message); });
    setTimeout(function(){
      var NE = window.EvadesNeural, AI = window.EvadesAI;
      var rede = !!(NE && NE.NN && NE.NN.ready);
      var cv = document.querySelectorAll('canvas').length;
      window.__campeaBadge('rede: ' + (rede ? 'ok (' + (NE.NN.net && NE.NN.net.L1 ? NE.NN.net.L1.nin : '?') + ' entradas)' : 'FALHOU') + ' | canvas: ' + cv + (AI ? ' | px/tile: ' + AI.CFG.visionPxPerTile : ''));
      window.__campeaBadge('F2 liga/desliga · ponte: F8 autoriza, F9 para');
    }, 2500);
  } catch(e) { console.warn('selo falhou', e); }
})();`;
  const off = "const __labFetch = () => Promise.reject(new Error('offline: campea independente'));";
  const corpo = [cab, selo, '',
    'try {', '(function(){', "'use strict';", off, 'window.__CAMPEA_REDE = ' + JSON.stringify(rede) + ';', 'window.__NEURAL_NO_AUTOSTART = false;',
    nn, '}).call(window);', "} catch (e) { console.error('[Campea] erro no neural', e); }", '',
    'try {', '(function(){', "'use strict';", off, 'const __EXPORT = true;', us, '}).call(window);', "} catch (e) { console.error('[Campea] erro no jogador', e); }", ''].join('\n');
  return { texto: corpo, nome, origens: P.map(p => p.origem), avisos, nin };
}

/* grava o script e devolve onde ficou */
function exportarArquivo({ raiz, lt, campea, enderecos }) {
  const r = montar({ lt, rede: campea.rede, quem: campea.quem, versao: campea.versao, nota: campea.nota, enderecos });
  const pasta = path.join(raiz, 'data', 'v9', 'exportadas'); fs.mkdirSync(pasta, { recursive: true });
  const arq = path.join(pasta, 'campea_' + campea.quem + '_v' + campea.versao + '.user.js');
  fs.writeFileSync(arq, r.texto);
  const atalho = path.join(raiz, 'campea.user.js');
  fs.writeFileSync(atalho, r.texto);
  // v9.9: uma cópia na pasta Downloads, para achar fácil
  let baixado = null; try { baixado = require('./pacote_dados.js').copiarParaDownloads(atalho, 'campea_' + campea.quem + '_v' + campea.versao + '.user.js'); } catch (_) {}
  return Object.assign(r, { arq, atalho, baixado });
}

module.exports = { montar, exportarArquivo, padroes };

if (require.main === module) {
  const raiz = path.resolve(__dirname, '..'), lt = path.join(raiz, 'local-trainer-v7');
  const enderecos = process.argv.slice(2);
  try {
    const campea = JSON.parse(fs.readFileSync(path.join(raiz, 'data', 'v9', 'campea.json'), 'utf8'));
    const r = exportarArquivo({ raiz, lt, campea, enderecos });
    console.log('Campeã ' + campea.quem + ' v' + campea.versao + ' exportada:\n  ' + r.atalho + '\n  ' + r.arq);
    if (r.baixado) console.log('  cópia em Downloads: ' + r.baixado);
    console.log('Funciona em: ' + r.origens.join(', '));
    if (r.avisos.length) console.log('Avisos (não impedem): ' + r.avisos.join('; '));
  } catch (e) { console.error('[ERRO] ' + e.message); process.exit(1); }
}
