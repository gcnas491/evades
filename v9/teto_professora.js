'use strict';
/* v9.6 — TETO DA PROFESSORA POR ÁREA
 *   node v9\teto_professora.js                 (todas as áreas 1-40, 2 provas de 40 s cada)
 *   node v9\teto_professora.js --areas 10-20 --provas 3 --segundos 60 --paralelo 4
 *   node v9\teto_professora.js --fundo 1      (v9.7: com a Professora no modo fundo, para comparar)
 * Só a Professora joga (sem rede, sem desenhar a tela: rápido). Em cada área ela começa no
 * início da área com os status que teria chegando lá, e anota se caiu (Voidborne), morreu ou passou.
 * Onde ela falha em >= 50% das provas, a escola marca "sem professor": esses exemplos valem menos
 * (a imitação não ensina o que nem ela sabe) e o currículo manda menos vidas para lá.
 * Resultado: data\v9\teto_professora.json (a escola relê sozinha). */
const fs = require('fs'), path = require('path'), os = require('os');
const { Sim } = require('./sim.js');
const RAIZ = path.resolve(__dirname, '..'), DADOS = path.join(RAIZ, 'data', 'v9');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const [a0, a1] = String(arg('areas', '1-40')).split('-').map(Number);
const FUNDO = arg('fundo', '0') === '1';   // v9.7: mede o teto com a Professora no modo fundo
const PROVAS = +arg('provas', 2), SEG = +arg('segundos', 40), PAR = +arg('paralelo', Math.max(1, os.cpus().length - 1));
const cfg = (() => { try { return JSON.parse(fs.readFileSync(path.join(DADOS, 'config.json'), 'utf8')); } catch (_) { return {}; } })();
const EXE = (() => {
  const nome = process.platform === 'win32' ? 'evades-trainer.exe' : 'evades-trainer', c = [];
  for (const d of fs.readdirSync(RAIZ, { withFileTypes: true })) if (d.isDirectory() && /rust/i.test(d.name)) {
    c.push(path.join(RAIZ, d.name, 'target', 'release', nome));
    for (const e of fs.readdirSync(path.join(RAIZ, d.name), { withFileTypes: true })) if (e.isDirectory()) c.push(path.join(RAIZ, d.name, e.name, 'target', 'release', nome));
  }
  return c.filter(f => fs.existsSync(f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
})();
if (!EXE) { console.error('Não achei o simulador compilado. Rode antes v9\\iniciar-v9.bat uma vez.'); process.exit(1); }

async function prova(area, semente) {
  const s = new Sim(EXE, ['--cada', '6', '--futuros', String(cfg.futuros || 2), '--feixe', String(cfg.feixe || 3), '--calmo', String(cfg.professora_calmo == null ? 6 : cfg.professora_calmo), '--fundo', FUNDO ? '1' : '0']);
  try {
    let h = await s.cmd({ c: 'novo', semente, area }), a = 0, quedas = 0, noVoid = false;
    const t0 = h.tick;
    for (;;) {
      h = await s.cmd({ c: 'passo', acao: a, ticks: 6, quadro: false, prof: true });
      const p = await h.plano;
      if (h.void && !noVoid) quedas++;
      noVoid = !!h.void;
      if (!h.vivo) return { morreu: true, quedas, passou: false, seg: (h.tick - t0) / 60 };
      if (h.completo || (h.regiao_ok && h.area > area && !h.void)) return { morreu: false, quedas, passou: true, seg: (h.tick - t0) / 60 };
      if ((h.tick - t0) / 60 >= SEG) return { morreu: false, quedas, passou: false, seg: SEG };
      if (p) a = p.a;
    }
  } finally { s.fechar(); }
}
(async () => {
  const fila = []; for (let a = a0; a <= a1; a++) for (let k = 0; k < PROVAS; k++) fila.push({ a, semente: 7000 + a * 100 + k });
  const antigo = (() => { try { return JSON.parse(fs.readFileSync(path.join(DADOS, 'teto_professora.json'), 'utf8')); } catch (_) { return { areas: {} }; } })();
  const R = {}, t0 = Date.now(); let feitas = 0;
  console.log('Teto da Professora: áreas ' + a0 + '-' + a1 + ', ' + PROVAS + ' provas de ' + SEG + ' s, ' + PAR + ' ao mesmo tempo (' + fila.length + ' provas)');
  async function trabalhador() {
    for (let t; (t = fila.shift());) {
      const r = await prova(t.a, t.semente).catch(e => ({ erro: String(e.message || e) }));
      const x = R[t.a] = R[t.a] || { provas: 0, mortes: 0, quedas: 0, passou: 0, falhas: 0, segundos: 0 };
      if (r.erro) { console.log('  área ' + t.a + ': erro ' + r.erro.split('\n')[0]); continue; }
      x.provas++; x.mortes += r.morreu ? 1 : 0; x.quedas += r.quedas; x.passou += r.passou ? 1 : 0; x.falhas += (r.morreu || r.quedas) ? 1 : 0; x.segundos += r.seg;
      feitas++;
      if (x.provas === PROVAS) console.log('  área ' + String(t.a).padStart(2) + ': passou ' + x.passou + '/' + x.provas + ', caiu ' + x.quedas + ', morreu ' + x.mortes + '   (' + feitas + ' provas, ' + Math.round((Date.now() - t0) / 1000) + ' s)');
    }
  }
  await Promise.all(Array.from({ length: PAR }, trabalhador));
  const areas = Object.assign({}, antigo.areas || {}, R);
  fs.mkdirSync(DADOS, { recursive: true });
  fs.writeFileSync(path.join(DADOS, 'teto_professora.json'), JSON.stringify({ t: Date.now(), provas: PROVAS, segundos: SEG, areas }, null, 1));
  const ruins = Object.entries(areas).filter(([, v]) => v.provas && v.falhas / v.provas >= 0.5).map(([a]) => a);
  console.log('\nPronto em ' + Math.round((Date.now() - t0) / 1000) + ' s. ' + (ruins.length ? 'Sem professor (falha em >= 50%): áreas ' + ruins.join(', ') : 'A Professora passou em todas.'));
  console.log('Salvo em data\\v9\\teto_professora.json (a escola relê sozinha).');
})();
