'use strict';
/* =====================================================================
 *  LABORATÓRIO v9 — ESCOLA NO SIMULADOR (porta 8767)
 *  node v9/escola.js        (ou v9\iniciar-v9.bat)
 *
 *  Várias Jogadoras, cada uma com a sua rede (mesmo formato do Tampermonkey: v84-216).
 *  Cada uma tem 1 mundo VISÍVEL (tempo real, no painel) e pode ter mundos RÁPIDOS (só treino).
 *  A Professora Vidente (simulador) ensina: imitação -> DAgger (+ aula de cada morte).
 *  A banca fixa (mesmas sementes sempre, rede sozinha, sem ajuda) decide a campeã.
 *  Nada disso mexe no laboratório v8 (8766) nem na ponte do Windows (8765).
 *  A campeã só vai para o Tampermonkey quando VOCÊ aperta "Exportar" (com backup).
 * ===================================================================== */
const fs = require('fs'), path = require('path'), http = require('http'), os = require('os');
const { Worker } = require('worker_threads');

const RAIZ = path.resolve(__dirname, '..');
const LT = path.join(RAIZ, 'local-trainer-v7');
const RAIZ_EVADES = path.resolve(LT, '..');
const DADOS = path.join(RAIZ, 'data', 'v9');
// v9.5: acha o simulador mesmo com a pasta dentro de outra (evades-rust-main\\evades-rust-main)
const EXE = (() => {
  const nome = process.platform === 'win32' ? 'evades-trainer.exe' : 'evades-trainer';
  const bases = [path.join(RAIZ, 'evades-rust-main'), path.join(RAIZ, 'evades-rust-main', 'evades-rust-main')];
  try { for (const d of fs.readdirSync(RAIZ, { withFileTypes: true })) if (d.isDirectory() && /rust/i.test(d.name)) { bases.push(path.join(RAIZ, d.name)); try { for (const e of fs.readdirSync(path.join(RAIZ, d.name), { withFileTypes: true })) if (e.isDirectory()) bases.push(path.join(RAIZ, d.name, e.name)); } catch (_) {} } } catch (_) {}
  const cands = bases.map(b => path.join(b, 'target', 'release', nome)).filter(f => fs.existsSync(f));
  cands.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);   // o compilado mais novo
  return cands[0] || path.join(bases[1], 'target', 'release', nome);
})();
const NE = require(path.join(LT, 'player', 'neural.js'));
fs.mkdirSync(path.join(DADOS, 'campeas'), { recursive: true });
fs.mkdirSync(path.join(DADOS, 'versoes'), { recursive: true });

const PADRAO = {
  porta: 8767, jogadoras: 4, visiveis_por_jogadora: 1, rapidos_por_jogadora: 'auto',
  imitacao_exemplos: 6000, replay: 6, lote: 64, taxa_aprendizado: 0.0005, peso_aulas: 0.3, peso_humano: 0.15,
  banca_sementes: [101, 102, 103, 104, 105, 106], banca_segundos: 90, banca_a_cada_updates: 1500,
  futuros: 2, feixe: 3, ticks_por_decisao: 6, vida_max_segundos: 900, partir_da_campea_v8: true,
  treino_voidborne: 0.15,   // v9.5: fração das vidas que treinam direto no mapa Voidborne
  // v9.6
  config_versao: 97,
  banca_faixas: [1, 10, 20, 30],          // a banca começa provas em cada faixa de áreas
  curriculo_fracao: 0.55,                 // vidas que começam nas áreas onde ela mais morre
  margem_campea: 'auto',                  // quanto a nova precisa superar a campeã ('auto' = ruído da banca)
  regressao_provas: 3,                    // bancas ruins seguidas até voltar sozinha para a melhor versão
  atraso_max_decisoes: 2,                 // atraso de 0..200 ms (ping + captura)
  tremor_camera: 0.03,                    // fração dos quadros com tranco de câmera
  alturas_tela: [405, 450, 387],          // 405 = 16:9, 450 = janela 16:10 (ex.: 1152x720), 387 = janela 1384x744 (v9.7)
  peso_sem_professor: 0.3,                // áreas onde nem a Professora passa: exemplos valem menos
  relatorio_minutos: 30,
  // v9.7
  servidor_simulado: true,                // simulador de servidor entre a Jogadora e o mundo (v9/servidor.js)
  rede_perfis: require('./servidor.js').PERFIS_PADRAO,   // ping (ida e volta, ms), variação, reenvio, picos, quadros perdidos
  rede_pesos: require('./servidor.js').PESOS_PADRAO,     // quantas vidas treinam em cada perfil
  banca_perfis: ['local', 'lan', 'remoto'],              // perfil de cada semente da banca (fixo: a prova continua comparável)
  campea_criterio: 'media',               // 'com_voidborne', 'limpa' (só até a 1ª queda) ou 'media' das duas
  peso_segurar: 2,                        // jeito de gente: segura a tecla quando a troca quase não ajuda (1 = desliga)
  professora_calmo: 6,                    // sem inimigo a menos de N tiles a Professora pensa rápido (0 = desliga)
  variar_cores: 0.03,                     // variação de cor por vida no treino (0 = desliga); a banca vê as cores puras
};
const NOVOS_97 = ['variar_cores', 'servidor_simulado', 'rede_perfis', 'rede_pesos', 'banca_perfis', 'campea_criterio', 'peso_segurar', 'professora_calmo'];
const MUDOU_96 = { banca_sementes: [101, 102, 103], banca_segundos: 60, banca_a_cada_updates: 2000, imitacao_exemplos: 6000 };
const CFG_F = path.join(DADOS, 'config.json');
let CFG = Object.assign({}, PADRAO);
try {
  const salvo = JSON.parse(fs.readFileSync(CFG_F, 'utf8'));
  CFG = Object.assign(CFG, salvo);
  if ((salvo.config_versao | 0) < 96) {   // v9.6: banca por faixas (3 sementes x 4 faixas x 60 s) e novos campos
    Object.assign(CFG, MUDOU_96, { config_versao: 96 });
    for (const k of Object.keys(PADRAO)) if (!(k in salvo)) CFG[k] = PADRAO[k];
    fs.writeFileSync(CFG_F, JSON.stringify(CFG, null, 2));
  }
  if ((CFG.config_versao | 0) < 97) {   // v9.7: simulador de servidor, nota limpa, tela 1384x744
    for (const k of NOVOS_97) if (!(k in salvo)) CFG[k] = PADRAO[k];
    if (Array.isArray(CFG.alturas_tela) && !CFG.alturas_tela.includes(387)) CFG.alturas_tela = CFG.alturas_tela.concat([387]);
    CFG.config_versao = 97; fs.writeFileSync(CFG_F, JSON.stringify(CFG, null, 2));
  }
} catch (_) { CFG = Object.assign(CFG, MUDOU_96, { config_versao: 97 }); fs.writeFileSync(CFG_F, JSON.stringify(CFG, null, 2)); }
const lerJ = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return d; } };
const salvarJ = (f, o) => { fs.writeFileSync(f + '.tmp', JSON.stringify(o)); fs.renameSync(f + '.tmp', f); };
const anexar = (f, o) => fs.appendFileSync(path.join(DADOS, f), JSON.stringify(o) + '\n');
const LOG = [];
const log = (...a) => { const l = new Date().toLocaleTimeString() + ' ' + a.join(' '); console.log(l); LOG.push(l); if (LOG.length > 80) LOG.shift(); };

if (!fs.existsSync(EXE)) { console.error('Não achei o simulador em ' + EXE + '\nRode antes: v9\\iniciar-v9.bat (ele compila) ou cargo build --release -p evades-trainer'); process.exit(1); }

/* ---------- redes ---------- */
const NOMES = ['J1', 'J2', 'J3', 'J4', 'J5', 'J6', 'J7', 'J8'], CORES = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#9a6324'];
function redeInicial() {
  if (CFG.partir_da_campea_v8) {
    const c = lerJ(path.join(LT, 'data', 'neural', 'campea.json'), null);
    const n = c && NE.deserialize(c);
    if (n) return { rede: n, origem: 'campeã do v8' };
  }
  return { rede: NE.newNet(), origem: 'rede nova' };
}
const humanos = [];
try {
  for (const l of fs.readFileSync(path.join(LT, 'data', 'neural', 'demos_voce.jsonl'), 'utf8').split('\n')) {
    if (!l.trim()) continue;
    const d = JSON.parse(l); if (!Array.isArray(d.x) || !(d.t >= 0 && d.t < NE.NA)) continue;
    const x = new Float32Array(NE.NIN); x.set(d.x.slice(0, NE.NIN)); humanos.push({ x, t: d.t | 0 });   // 108 antigas: a parte "mudança" fica 0
  }
} catch (_) {}

const J = [];
for (let j = 0; j < CFG.jogadoras; j++) {
  const salvo = lerJ(path.join(DADOS, 'jogadora' + j + '.json'), null);
  let rede = salvo && NE.deserialize(salvo.rede), origem = 'continuou de onde parou';
  if (!rede) { const r = redeInicial(); rede = r.rede; origem = r.origem; }
  J.push({ j, nome: NOMES[j], cor: CORES[j], rede, opt: NE.makeAdam(rede), buf: [], aulas: [], exemplos: salvo ? salvo.exemplos | 0 : 0,
    updates: salvo ? salvo.updates | 0 : 0, loss: 0, beta: salvo ? salvo.beta : 1, versao: salvo ? salvo.versao | 0 : 0, origem,
    vidas: [], trechos: [], pendentes: 0, ultimaBanca: null, bancaUpd: salvo ? salvo.updates | 0 : 0, bancaFila: false, copiou: salvo ? salvo.copiou : null,
    forca: (salvo && salvo.forca) || 'auto', areaInicial: (salvo && salvo.areaInicial) || 1, pausada: false });
}
try {   // as últimas vidas voltam para os gráficos depois de reabrir
  const ls = fs.readFileSync(path.join(DADOS, 'vidas.jsonl'), 'utf8').split('\n').slice(-4000);
  for (const l of ls) { if (!l.trim()) continue; const v = JSON.parse(l); if (J[v.j]) { J[v.j].vidas.push(v); if (J[v.j].vidas.length > 400) J[v.j].vidas.shift(); } }
} catch (_) {}
const MORTES = [];
try { for (const l of fs.readFileSync(path.join(DADOS, 'mortes.jsonl'), 'utf8').split('\n').slice(-300)) if (l.trim()) MORTES.push(JSON.parse(l)); } catch (_) {}
let campea = lerJ(path.join(DADOS, 'campea.json'), null);
const historicoBanca = [];
try { for (const l of fs.readFileSync(path.join(DADOS, 'banca.jsonl'), 'utf8').split('\n')) if (l.trim()) historicoBanca.push(JSON.parse(l)); } catch (_) {}

/* ---------- mundos ---------- */
const cpus = os.cpus().length;
const rapidos = CFG.rapidos_por_jogadora === 'auto'
  ? Math.max(0, Math.floor((cpus - 2 - 2 * CFG.jogadoras * CFG.visiveis_por_jogadora) / (2 * CFG.jogadoras)))
  : CFG.rapidos_por_jogadora | 0;
const MUNDOS = []; const QUADROS = {}; const REPLAYS = []; const ERROS = [];
let pausado = false, overlay = true, desligando = false, focoK = -1;
const MUNDOS_ULTIMA_REDE = {};
function novoMundo(dados) {
  const k = MUNDOS.length;
  const w = new Worker(path.join(__dirname, 'mundo.js'), { workerData: Object.assign({ k, lt: LT, exe: EXE, voidTreino: CFG.treino_voidborne,
    servidor: CFG.servidor_simulado, perfis: CFG.rede_perfis, pesosRede: CFG.rede_pesos, pesoSegurar: CFG.peso_segurar, calmo: CFG.professora_calmo, variarCores: CFG.variar_cores, atrasoMax: CFG.atraso_max_decisoes, tremor: CFG.tremor_camera, alturas: CFG.alturas_tela, ticks: CFG.ticks_por_decisao, futuros: CFG.futuros, feixe: CFG.feixe, maxSeg: CFG.vida_max_segundos, semente0: 1000 + Date.now() % 100000 * 10 }, dados) });
  const M = { k, w, ...dados, vidas: 0 }; delete M.rede; MUNDOS.push(M);
  w.on('message', m => receber(M, m));
  w.on('error', e => { ERROS.push(String(e.stack || e)); log('erro no mundo', k, e.message); });
  w.on('exit', c => { M.saiu = c; if (!desligando) log('mundo', k, 'parou (' + c + ')'); });
  return M;
}
for (const P of J) {
  for (let v = 0; v < CFG.visiveis_por_jogadora; v++) novoMundo({ j: P.j, visivel: true, rede: NE.serialize(P.rede), versao: P.versao });
  for (let v = 0; v < rapidos; v++) novoMundo({ j: P.j, visivel: false, rede: NE.serialize(P.rede), versao: P.versao });
}
const BANCA = novoMundo({ j: -1, modo: 'banca', visivel: false });
function pedirBanca(m) { MUNDOS_ULTIMA_REDE[m.id] = m.rede; BANCA.w.postMessage(m); }
for (const M of MUNDOS) if (M.j >= 0) { M.w.postMessage({ tipo: 'beta', beta: J[M.j].beta }); M.w.postMessage({ tipo: 'area', area: J[M.j].areaInicial }); }
for (const P of J) if (P.rede.alargada216) log(P.nome + ': rede alargada para v96-326 (3 quadros + energia), sem perder o que aprendeu');
for (const P of J) ajustarBeta(P);
log('v9: ' + J.length + ' Jogadoras, ' + MUNDOS.length + ' mundos (' + rapidos + ' rápidos por Jogadora + 1 banca), ' + cpus + ' núcleos, ' + humanos.length + ' jogadas suas');
for (const P of J) log(P.nome + ': ' + P.origem);

function receber(M, m) {
  if (m.tipo === 'amostras') {
    const P = J[m.j];
    for (let i = 0; i < m.n; i++) {
      const it = { x: m.x.subarray(i * NE.NIN, (i + 1) * NE.NIN), t: m.t[i], q: m.q ? m.q.subarray(i * 9, i * 9 + 9) : null, w: m.p ? m.p[i] : 1 };
      (m.w[i] ? P.aulas : P.buf).push(it);
    }
    if (P.buf.length > 45000) P.buf.splice(0, P.buf.length - 45000);
    if (P.aulas.length > 20000) P.aulas.splice(0, P.aulas.length - 20000);
    P.exemplos += m.n; P.pendentes += m.n * CFG.replay / CFG.lote;
  } else if (m.tipo === 'vida') {
    const P = J[m.j]; M.vidas++;
    m.t = Date.now();
    P.void = P.void || { usos: 0, passou: 0, treinos: 0, treinosOk: 0, ultimos: [] };
    if (m.voidTreino) { P.void.treinos++; if (m.voidPassou > 0) P.void.treinosOk++; P.void.ultimos.push(m.voidPassou > 0 ? 1 : 0); if (P.void.ultimos.length > 50) P.void.ultimos.shift(); }
    else { P.void.usos += m.voids || 0; P.void.passou += m.voidPassou || 0; P.vidas.push(m); if (P.vidas.length > 400) P.vidas.shift(); }
    anexar('vidas.jsonl', m);
    ajustarBeta(P);
  } else if (m.tipo === 'trecho') {
    const P = J[m.j]; m.t = Date.now(); P.trechos.push(m); if (P.trechos.length > 2000) P.trechos.shift();
    ajustarBeta(P);
  } else if (m.tipo === 'quadro') QUADROS[m.k] = m;
  else if (m.tipo === 'replay') {
    m.t = Date.now(); m.nome = J[m.j].nome; m.id = (MORTES.length ? MORTES[MORTES.length - 1].id : 0) + 1;
    const resumo = { id: m.id, t: m.t, j: m.j, nome: m.nome, k: m.k, area: m.area, segundos: m.segundos, versao: m.versao, ajuda: m.ajuda, causa: m.causa,
      saiu: m.saiu, tentativas: m.tentativas, profMorreu: m.profMorreu, voidborne: m.voidborne || 0 };
    MORTES.push(resumo); if (MORTES.length > 300) MORTES.shift(); anexar('mortes.jsonl', resumo);
    REPLAYS.unshift(m); if (REPLAYS.length > 15) REPLAYS.pop();
  }
  else if (m.tipo === 'banca_parcial') { BANCA.progresso = m; }
  else if (m.tipo === 'banca') fimBanca(m);
  else if (m.tipo === 'erro') { ERROS.push(m.erro); if (ERROS.length > 20) ERROS.shift(); log('erro no mundo', M.k + ':', m.erro.split('\n')[0]); }
}

function taxa(ts, num, den) { let a = 0, b = 0; for (const t of ts) { a += t[num]; b += t[den]; } return b ? a / b : null; }
function porMinuto(ts, campo) { let a = 0, s = 0; for (const t of ts) { a += t[campo]; s += t.segundos; } return s ? a / (s / 60) : null; }

/* DAgger: depois da imitação, a Professora assume menos conforme a Jogadora concorda com ela NO PERIGO */
function ajustarBeta(P) {
  if (P.forca === 'imitacao') P.beta = 1;
  else if (P.forca === 'sozinha') P.beta = 0;
  else if (P.forca === 'dagger') { const c = taxa(P.trechos.slice(-30), 'concPerigo', 'perigo'); P.beta = Math.max(0.1, Math.min(0.8, 1.1 - (c || 0))); }
  else if (P.exemplos < CFG.imitacao_exemplos) { P.beta = 1; }
  else {
    const c = taxa(P.trechos.slice(-30), 'concPerigo', 'perigo');
    P.beta = Math.max(0.1, Math.min(0.8, 1.1 - (c || 0)));
  }
  for (const M of MUNDOS) if (M.j === P.j) M.w.postMessage({ tipo: 'beta', beta: P.beta });
}

/* ---------- treino (aqui, na thread principal) ---------- */
/* v9.6: alvo = notas das 9 teclas (suave) e cada exemplo com o seu peso (momento decisivo pesa mais) */
function treinarUm(P, n) {
  const lote = [], pa = P.aulas.length >= 64 ? CFG.peso_aulas : 0;
  for (let i = 0; i < n; i++) {
    const S = Math.random() < pa ? P.aulas : P.buf; if (!S.length) continue;
    const it = S[(Math.random() * S.length) | 0];
    lote.push(S === P.aulas ? { x: it.x, t: it.t, q: it.q, w: (it.w || 1) * 1.5 } : it);
  }
  const r = NE.trainSoft(P.rede, P.opt, lote, CFG.taxa_aprendizado);
  if (r) { P.loss = P.loss ? P.loss * 0.95 + r.loss * 0.05 : r.loss; P.entTreino = P.entTreino == null ? r.ent : P.entTreino * 0.95 + r.ent * 0.05; }
  if (humanos.length >= 256 && CFG.peso_humano > 0 && Math.random() < CFG.peso_humano) {
    const h = []; for (let i = 0; i < Math.max(16, n >> 1); i++) h.push(humanos[(Math.random() * humanos.length) | 0]);
    NE.trainSoft(P.rede, P.opt, h, CFG.taxa_aprendizado * 0.5);
  }
  P.updates++;
}
let treinoMs = 0;
function cicloTreino() {
  if (!pausado) {
    const t0 = Date.now();
    let fez = true;
    while (fez && Date.now() - t0 < 40) {
      fez = false;
      for (const P of J) if (P.pendentes >= 1 && P.buf.length + P.aulas.length >= 512) { treinarUm(P, CFG.lote); P.pendentes -= 1; fez = true; }
    }
    treinoMs += Date.now() - t0;
    for (const P of J) {
      if (P.updates - (P.ultimoEnvio || 0) >= 50) {
        P.ultimoEnvio = P.updates; P.versao++;
        const s = NE.serialize(P.rede);
        for (const M of MUNDOS) if (M.j === P.j) M.w.postMessage({ tipo: 'rede', rede: s, versao: P.versao });
      }
      if (!P.bancaFila && P.updates - P.bancaUpd >= CFG.banca_a_cada_updates) {
        P.bancaFila = true; P.bancaUpd = P.updates;
        pedirBanca({ tipo: 'banca', j: P.j, versao: P.versao, id: P.nome + '.' + P.versao, rede: NE.serialize(P.rede), tarefas: tarefasBanca(), maxSeg: CFG.banca_segundos });
        log(P.nome + ' v' + P.versao + ' foi para a banca fixa');
      }
    }
  }
  setTimeout(cicloTreino, 5);
}
setTimeout(cicloTreino, 50);

/* ---------- banca fixa e campeã (v9.6: por faixas de áreas, trava de regressão) ---------- */
function tarefasBanca() {
  const t = [], pf = CFG.servidor_simulado && Array.isArray(CFG.banca_perfis) && CFG.banca_perfis.length ? CFG.banca_perfis : ['local'];
  for (const a of CFG.banca_faixas) CFG.banca_sementes.forEach((s, i) => t.push({ semente: s + a * 1000, area: a, perfil: pf[i % pf.length] }));
  return t;
}
// pontos de uma prova: áreas que ela atravessou a partir de onde começou (+0,5 sem morrer, +5 se terminar)
const pontos = r => (r.areaMax - (r.areaInicio || 1)) + (r.completo ? 5 : 0) + (!r.morreu ? 0.5 : 0);
// v9.7: pontos "limpos" = só até a 1ª queda no Voidborne (desvio de verdade, sem resgate)
const pontosLimpa = r => r.areaLimpa == null ? pontos(r) : (r.areaLimpa - (r.areaInicio || 1)) + (r.completo && !r.quedas ? 5 : 0) + (!r.morreu && !r.quedas ? 0.5 : 0);
const notaLimpa = res => res.length ? +(res.reduce((a, r) => a + pontosLimpa(r), 0) / res.length).toFixed(2) : 0;
function notaCrit(res) {   // a nota que decide a campeã
  if (CFG.campea_criterio === 'limpa') return notaLimpa(res);
  if (CFG.campea_criterio === 'com_voidborne') return nota(res);
  return +((nota(res) + notaLimpa(res)) / 2).toFixed(2);
}
function porPerfil(res) { const f = {}; for (const r of res) { const p = r.perfil || 'local'; (f[p] = f[p] || []).push(pontos(r)); } return Object.keys(f).map(p => ({ perfil: p, nota: +(f[p].reduce((x, y) => x + y, 0) / f[p].length).toFixed(2), n: f[p].length })); }
function nota(res) { return res.length ? +(res.reduce((a, r) => a + pontos(r), 0) / res.length).toFixed(2) : 0; }
function porFaixa(res) { const f = {}; for (const r of res) { const a = r.areaInicio || 1; (f[a] = f[a] || []).push(pontos(r)); } return Object.keys(f).map(a => ({ a: +a, nota: +(f[a].reduce((x, y) => x + y, 0) / f[a].length).toFixed(2), n: f[a].length })); }
function erroPadrao(res) { const p = res.map(pontos), n = p.length; if (n < 2) return 1; const m = p.reduce((a, b) => a + b, 0) / n; return Math.sqrt(p.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1) / n); }
function margem(a, b) {
  if (CFG.margem_campea !== 'auto' && Number.isFinite(+CFG.margem_campea)) return +CFG.margem_campea;
  return +Math.max(0.25, 1.5 * Math.sqrt(erroPadrao(a) ** 2 + erroPadrao(b || a) ** 2)).toFixed(2);
}
const novaBanca = b => b && b.esquema === 97;
const ALERTAS = [];
function alerta(txt, nivel = 'am') { ALERTAS.push({ t: Date.now(), txt, nivel }); if (ALERTAS.length > 30) ALERTAS.shift(); log('AVISO: ' + txt); }
// a campeã antiga (banca de outra versão) passa de novo pela banca nova antes de valer (v9.7: banca com rede simulada)
if (campea && campea.esquema !== 97) {
  const r = NE.deserialize(campea.rede);
  if (r) { campea.rede = NE.serialize(r); setTimeout(() => { BANCA.w.postMessage({ tipo: 'banca', j: -1, versao: campea.versao, id: 'campea', rede: campea.rede, tarefas: tarefasBanca(), maxSeg: CFG.banca_segundos }); log('a campeã ' + campea.quem + ' v' + campea.versao + ' refaz a prova na banca nova (faixas ' + CFG.banca_faixas.join(', ') + ')'); }, 500); }
}
function fimBanca(m) {
  BANCA.progresso = null;
  const n = nota(m.res);
  if (m.id === 'campea') {   // nota nova da campeã antiga
    campea = Object.assign(campea, { nota: n, notaLimpa: notaLimpa(m.res), notaCrit: notaCrit(m.res), porPerfil: porPerfil(m.res), res: m.res, esquema: 97, faixas: porFaixa(m.res) });
    salvarJ(path.join(DADOS, 'campea.json'), campea);
    log('campeã ' + campea.quem + ' v' + campea.versao + ' na banca nova: nota ' + n + ' (' + campea.faixas.map(f => 'área ' + f.a + ': ' + f.nota).join(' · ') + ')');
    return;
  }
  const P = J[m.j]; P.bancaFila = false;
  const nl = notaLimpa(m.res), nc = notaCrit(m.res);
  const reg = { t: Date.now(), quem: P.nome, j: m.j, versao: m.versao, nota: n, notaLimpa: nl, notaCrit: nc, porPerfil: porPerfil(m.res), mortes: m.res.filter(r => r.morreu).length, res: m.res, esquema: 97, faixas: porFaixa(m.res), ep: +erroPadrao(m.res).toFixed(2) };
  P.ultimaBanca = reg; historicoBanca.push(reg); anexar('banca.jsonl', reg);
  log('banca ' + P.nome + ' v' + m.versao + ': nota ' + n + ' (limpa ' + nl + ', decide ' + nc + ') ± ' + reg.ep + ' · rede: ' + reg.porPerfil.map(p => p.perfil + ' ' + p.nota).join(', ') + ' (' + reg.faixas.map(f => 'área ' + f.a + ': ' + f.nota).join(' · ') + ')');
  const testada = MUNDOS_ULTIMA_REDE[m.id]; delete MUNDOS_ULTIMA_REDE[m.id];
  if (testada) { salvarJ(arqVersao(P, m.versao), { quem: P.nome, versao: m.versao, nota: n, mortes: reg.mortes, t: reg.t, esquema: 97, rede: testada }); podarVersoes(P); }
  // trava: só vira campeã se passar a atual por mais que o ruído da banca
  const esperando = campea && campea.esquema !== 97;
  const mg = campea && !esperando ? margem(m.res, campea.res) : 0;
  const cc = campea && !esperando ? notaCrit(campea.res || []) : 0;   // v9.7: compara pelo critério escolhido
  if (!esperando && (!campea || nc > cc + mg)) {
    campea = { t: Date.now(), quem: P.nome, j: m.j, versao: m.versao, nota: n, notaLimpa: nl, notaCrit: nc, porPerfil: reg.porPerfil, res: m.res, esquema: 97, faixas: reg.faixas, rede: testada || NE.serialize(P.rede), n: (campea ? (campea.n | 0) + 1 : 1) };
    salvarJ(path.join(DADOS, 'campea.json'), campea);
    salvarJ(path.join(DADOS, 'campeas', String(campea.n).padStart(4, '0') + '.json'), campea);
    log('NOVA CAMPEÃ: ' + P.nome + ' v' + m.versao + ' nota ' + n + (mg ? ' (critério ' + CFG.campea_criterio + ': ' + nc + ', precisava passar de ' + cc.toFixed(2) + ' + margem)' : ''));
  } else if (campea && !esperando && nc > cc) log(P.nome + ' v' + m.versao + ' passou a campeã por pouco (' + nc + ' vs ' + cc + ', margem ' + mg + '): não troca, pode ser sorte');
  // regressão: várias bancas seguidas bem abaixo da melhor dela -> volta sozinha para a melhor
  const minhas = historicoBanca.filter(b => b.j === P.j && novaBanca(b));
  const melhor = minhas.reduce((a, b) => (!a || b.nota > a.nota ? b : a), null);
  if (melhor && melhor !== reg && n < melhor.nota - margem(m.res, melhor.res)) P.ruins = (P.ruins | 0) + 1; else P.ruins = 0;
  if (P.ruins >= CFG.regressao_provas) {
    P.ruins = 0;
    const r = acaoJogadora(P, 'melhor');
    alerta(P.nome + ' caiu ' + CFG.regressao_provas + ' bancas seguidas: ' + (r.ok ? 'voltou sozinha para a v' + melhor.versao + ' (nota ' + melhor.nota + ')' : 'não consegui voltar (' + r.msg + ')'), 'ru');
  }
  // a pior Jogadora (com banca feita) copia a campeã, se estiver bem atrás
  const feitas = J.filter(q => q.ultimaBanca && novaBanca(q.ultimaBanca));
  if (feitas.length === J.length && campea && campea.esquema === 97) {
    const pior = feitas.reduce((a, q) => (q.ultimaBanca.nota < a.ultimaBanca.nota ? q : a));
    if (pior.j !== campea.j && pior.ultimaBanca.nota < campea.nota - 1) {
      const r = NE.deserialize(campea.rede);
      if (r) {
        pior.rede = r; pior.opt = NE.makeAdam(r); pior.versao++; pior.copiou = campea.quem + ' v' + campea.versao; pior.ultimaBanca = null;
        for (const M of MUNDOS) if (M.j === pior.j) M.w.postMessage({ tipo: 'rede', rede: NE.serialize(r), versao: pior.versao });
        log(pior.nome + ' estava atrás e copiou a campeã (' + pior.copiou + ')');
      }
    }
  }
}

/* ---------- versões (cada versão que passou pela banca fica guardada: dá para voltar) ---------- */
const arqVersao = (P, v) => path.join(DADOS, 'versoes', P.nome + '_v' + String(v).padStart(6, '0') + '.json');
function versoesDe(P) {
  return historicoBanca.filter(b => b.j === P.j).map(b => ({ versao: b.versao, nota: b.nota, mortes: b.mortes, t: b.t, nova: novaBanca(b), arquivo: fs.existsSync(arqVersao(P, b.versao)) }));
}
function podarVersoes(P) {   // guarda as 40 mais novas + as 5 melhores de cada Jogadora
  const vs = versoesDe(P).filter(v => v.arquivo);
  const manter = new Set([...vs.slice(-40), ...[...vs].sort((a, b) => b.nota - a.nota).slice(0, 5)].map(v => v.versao));
  for (const v of vs) if (!manter.has(v.versao)) { try { fs.unlinkSync(arqVersao(P, v.versao)); } catch (_) {} }
}
function guardarAtual(P, motivo) {
  const f = path.join(DADOS, 'versoes', P.nome + '_antes_' + motivo + '_' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
  salvarJ(f, { quem: P.nome, versao: P.versao, rede: NE.serialize(P.rede), exemplos: P.exemplos, updates: P.updates });
  return path.basename(f);
}
function trocarRede(P, rede, msg) {
  P.rede = rede; P.opt = NE.makeAdam(rede); P.versao++; P.ultimaBanca = null;
  const s = NE.serialize(rede);
  for (const M of MUNDOS) if (M.j === P.j) M.w.postMessage({ tipo: 'rede', rede: s, versao: P.versao });
  log(P.nome + ': ' + msg + ' (agora v' + P.versao + ')');
}
function acaoJogadora(P, acao, v) {
  const mundos = MUNDOS.filter(M => M.j === P.j);
  if (acao === 'fase') {
    if (!['auto', 'imitacao', 'dagger', 'sozinha'].includes(v)) return { ok: false, msg: 'fase desconhecida' };
    P.forca = v; ajustarBeta(P); log(P.nome + ': fase ' + v); return { ok: true };
  }
  if (acao === 'area') {
    P.areaInicial = Math.max(1, Math.min(40, v | 0));
    for (const M of mundos) M.w.postMessage({ tipo: 'area', area: P.areaInicial, agora: true });
    log(P.nome + ': começa as vidas na área ' + P.areaInicial); return { ok: true };
  }
  if (acao === 'pausar') {
    P.pausada = !P.pausada;
    for (const M of mundos) M.w.postMessage({ tipo: 'pausa', on: pausado || P.pausada });
    log(P.nome + (P.pausada ? ' pausada' : ' voltou a jogar')); return { ok: true, pausada: P.pausada };
  }
  if (acao === 'banca') {
    if (P.bancaFila) return { ok: false, msg: P.nome + ' já está na fila da banca' };
    P.bancaFila = true; P.bancaUpd = P.updates;
    pedirBanca({ tipo: 'banca', j: P.j, versao: P.versao, id: P.nome + '.' + P.versao, rede: NE.serialize(P.rede), tarefas: tarefasBanca(), maxSeg: CFG.banca_segundos });
    log(P.nome + ' v' + P.versao + ' foi para a banca (pedido seu)'); return { ok: true };
  }
  if (acao === 'restaurar' || acao === 'melhor') {
    let alvo = null;
    const vs = versoesDe(P).filter(x => x.arquivo);
    if (acao === 'melhor') { const nv = vs.filter(x => x.nova); alvo = (nv.length ? nv : vs).sort((a, b) => b.nota - a.nota)[0]; }
    else alvo = vs.find(x => x.versao === (v | 0));
    if (!alvo) return { ok: false, msg: 'não achei essa versão guardada (só ficam as que passaram pela banca)' };
    const d = lerJ(arqVersao(P, alvo.versao), null), r = d && NE.deserialize(d.rede);
    if (!r) return { ok: false, msg: 'arquivo da versão estragado' };
    const bk = guardarAtual(P, 'restaurar');
    trocarRede(P, r, 'voltou para a v' + alvo.versao + ' (nota ' + alvo.nota + '); a de antes ficou em versoes/' + bk);
    return { ok: true };
  }
  if (acao === 'reiniciar_rede') {
    const bk = guardarAtual(P, 'reiniciar');
    P.exemplos = 0; P.updates = 0; P.bancaUpd = 0; P.buf = []; P.aulas = []; P.beta = 1; P.forca = 'auto';
    trocarRede(P, NE.newNet(), 'rede nova do zero; a de antes ficou em versoes/' + bk);
    ajustarBeta(P); return { ok: true };
  }
  return { ok: false, msg: 'ação desconhecida' };
}

/* ---------- v9.6: currículo por falha, teto da Professora, painel aberto, alarmes, relatório ---------- */
const TETO_F = path.join(DADOS, 'teto_professora.json');
let teto = lerJ(TETO_F, null), semProf = [];
function lerTeto() {
  teto = lerJ(TETO_F, null);
  semProf = teto && teto.areas ? Object.entries(teto.areas).filter(([, v]) => v.provas && v.falhas / v.provas >= 0.5).map(([a]) => +a) : [];
  for (const M of MUNDOS) M.w.postMessage({ tipo: 'semprof', areas: semProf, peso: CFG.peso_sem_professor });
}
lerTeto();
try { fs.watchFile(TETO_F, { interval: 5000 }, (cur) => { if (!cur.mtimeMs) return; lerTeto(); log('teto da Professora atualizado: ' + (semProf.length ? 'sem professor nas áreas ' + semProf.join(', ') : 'ela passa em todas as áreas testadas')); }); } catch (_) {}
let curriculo = [];
function calcularCurriculo() {
  const n = {};
  for (const m of MORTES.slice(-300)) if (m.area && !m.voidborne) n[m.area] = (n[m.area] || 0) + 1;
  const ub = historicoBanca.filter(novaBanca).slice(-J.length);
  for (const b of ub) for (const r of b.res) if (r.morreu || r.quedas) n[r.areaMax] = (n[r.areaMax] || 0) + 2;
  const tot = Object.values(n).reduce((a, b) => a + b, 0);
  curriculo = tot < 5 ? [] : Object.entries(n).map(([a, c]) => ({ a: +a, w: +(c / tot * (semProf.includes(+a) ? 0.4 : 1)).toFixed(3) })).filter(c => c.a > 1).sort((x, y) => y.w - x.w).slice(0, 12);
  for (const M of MUNDOS) if (M.j >= 0) M.w.postMessage({ tipo: 'curriculo', frac: curriculo.length ? CFG.curriculo_fracao : 0, areas: curriculo });
}
setTimeout(calcularCurriculo, 3000); setInterval(calcularCurriculo, 60000);
// sem ninguém olhando o painel, os mundos visíveis não desenham nem esperam o relógio (treinam no máximo)
let ultimoOlhar = Date.now(), painelOn = true, lento = 1;
setInterval(() => {
  const on = Date.now() - ultimoOlhar < 8000;
  if (on !== painelOn) { painelOn = on; for (const M of MUNDOS) if (M.visivel) M.w.postMessage({ tipo: 'painel', on }); log(on ? 'painel aberto: mundos visíveis em tempo real' : 'painel fechado: mundos visíveis correndo no máximo'); }
}, 2000);
// alarmes: confiança cedo demais (entropia ~0) e "no perigo" parado
const avisado = {};
function checarAlarmes() {
  for (const P of J) {
    const tr = P.trechos.slice(-30), nE = tr.reduce((a, t) => a + (t.nEnt || 0), 0), e = nE ? tr.reduce((a, t) => a + (t.ent || 0), 0) / nE : null;
    const k1 = P.nome + 'ent';
    if (e != null && e < 0.05 && P.exemplos < CFG.imitacao_exemplos * 8) { if (!avisado[k1]) { avisado[k1] = 1; alerta(P.nome + ': a rede ficou quase 100% certa cedo demais (entropia ' + e.toFixed(3) + '). Pode estar decorando; vale olhar a banca.'); } }
    else if (e != null && e > 0.1) avisado[k1] = 0;
    const se = serie(P).map(x => x[1]).filter(v => v != null), k2 = P.nome + 'plato';
    if (se.length >= 40) {
      const a = Math.max(...se.slice(-40, -20)), b = Math.max(...se.slice(-20));
      if (b <= a + 0.005) { if (!avisado[k2]) { avisado[k2] = 1; alerta(P.nome + ': "concorda no perigo" parou de subir há ~20 min de jogo (' + Math.round(b * 100) + '%).'); } }
      else avisado[k2] = 0;
    }
  }
}
setInterval(checarAlarmes, 60000);
// relatório do dia em data/v9/relatorios/AAAA-MM-DD.md
function relatorio() {
  const dia = new Date().toISOString().slice(0, 10), d0 = new Date(dia + 'T00:00:00Z').getTime();
  const mortes = MORTES.filter(m => m.t >= d0), porArea = {}, causas = {};
  for (const m of mortes) { porArea[m.area] = (porArea[m.area] || 0) + 1; const c = (m.causa || '').replace(/^no Voidborne[^:]*: /, ''); causas[c] = (causas[c] || 0) + 1; }
  const bancas = historicoBanca.filter(b => b.t >= d0 && novaBanca(b));
  let t = '# Laboratório v9.7 — relatório de ' + dia + '\n\n_Atualizado ' + new Date().toLocaleString() + '_\n\n';
  t += '## Campeã\n' + (campea ? campea.quem + ' v' + campea.versao + ' · nota ' + campea.nota + (campea.faixas ? ' (' + campea.faixas.map(f => 'área ' + f.a + ': ' + f.nota).join(' · ') + ')' : '') : 'ainda nenhuma') + '\n\n';
  t += '## Jogadoras\n| | versão | exemplos | fase | concorda no perigo | entropia | última banca |\n|---|---|---|---|---|---|---|\n';
  for (const P of J) { const tr = P.trechos.slice(-30); const c = taxa(tr, 'concPerigo', 'perigo');
    t += '| ' + P.nome + ' | v' + P.versao + ' | ' + P.exemplos + ' | ' + (P.exemplos < CFG.imitacao_exemplos ? 'imitação' : 'DAgger') + ' | ' + (c == null ? '—' : Math.round(c * 100) + '%') + ' | ' + (P.entTreino == null ? '—' : P.entTreino.toFixed(2)) + ' | ' + (P.ultimaBanca ? P.ultimaBanca.nota : '—') + ' |\n'; }
  t += '\n## Mortes de hoje por área (' + mortes.length + ')\n' + (Object.keys(porArea).length ? Object.entries(porArea).sort((a, b) => b[1] - a[1]).map(([a, n]) => '- área ' + a + ': ' + n).join('\n') : '- nenhuma') + '\n';
  t += '\n## Causas\n' + (Object.keys(causas).length ? Object.entries(causas).sort((a, b) => b[1] - a[1]).map(([c, n]) => '- ' + c + ': ' + n).join('\n') : '- —') + '\n';
  t += '\n## Bancas de hoje\n' + (bancas.length ? bancas.map(b => '- ' + new Date(b.t).toLocaleTimeString() + ' ' + b.quem + ' v' + b.versao + ': ' + b.nota + ' ± ' + b.ep + ' (' + b.faixas.map(f => f.a + ': ' + f.nota).join(' · ') + ')').join('\n') : '- nenhuma ainda') + '\n';
  // v9.7: rede simulada
  t += '\n## Simulador de servidor\n' + (CFG.servidor_simulado ? '| perfil | ping médio (ms) | vidas | mortes | áreas por vida |\n|---|---|---|---|---|\n' + resumoRede().map(x => '| ' + x.perfil + ' | ' + (x.pingMedio ?? '—') + ' | ' + x.vidas + ' | ' + x.mortesPct + '% | ' + x.areasPorVida + ' |').join('\n') : 'desligado (servidor_simulado: false)') + '\n';
  t += '\n## Campeã: nota limpa x com Voidborne\n' + (campea ? 'com Voidborne ' + campea.nota + ' · limpa (até a 1ª queda) ' + (campea.notaLimpa ?? '—') + ' · decide (' + CFG.campea_criterio + ') ' + (campea.notaCrit ?? '—') + (campea.porPerfil ? '\nPor rede: ' + campea.porPerfil.map(p => p.perfil + ' ' + p.nota).join(' · ') : '') : '—') + '\n';
  t += '\n## Currículo agora\n' + (curriculo.length ? curriculo.map(c => 'área ' + c.a + ' (' + Math.round(c.w * 100) + '%)').join(', ') : 'ainda sem mortes suficientes') + '\n';
  t += '\n## Teto da Professora\n' + (teto ? (semProf.length ? 'Sem professor (ela falha em ≥50%): áreas ' + semProf.join(', ') : 'Ela passou em todas as áreas testadas.') : 'Ainda não medido (rode `node v9\\teto_professora.js`).') + '\n';
  t += '\n## Avisos\n' + (ALERTAS.filter(a => a.t >= d0).map(a => '- ' + new Date(a.t).toLocaleTimeString() + ' ' + a.txt).join('\n') || '- nenhum') + '\n';
  fs.mkdirSync(path.join(DADOS, 'relatorios'), { recursive: true });
  fs.writeFileSync(path.join(DADOS, 'relatorios', dia + '.md'), t);
}
setTimeout(relatorio, 20000); setInterval(relatorio, Math.max(5, CFG.relatorio_minutos | 0) * 60000);

function salvarTudo() {
  for (const P of J) salvarJ(path.join(DADOS, 'jogadora' + P.j + '.json'), { rede: NE.serialize(P.rede), exemplos: P.exemplos, updates: P.updates, beta: P.beta, versao: P.versao, copiou: P.copiou, forca: P.forca, areaInicial: P.areaInicial });
}
setInterval(salvarTudo, 60000);

/* ---------- exportar para o Tampermonkey (só quando você manda) ---------- */
function exportar(endereco) {
  if (!campea) return { ok: false, msg: 'ainda não há campeã (espere a primeira banca)' };
  const alvo = path.join(LT, 'data', 'neural', 'campea.json');
  const bk = path.join(LT, 'data', 'neural', 'backup_v9');
  fs.mkdirSync(bk, { recursive: true });
  const carimbo = new Date().toISOString().replace(/[:.]/g, '-');
  // v9.8: o script independente para o SEU servidor (rede embutida, roda sozinho no Tampermonkey)
  const prefs = lerJ(path.join(DADOS, 'exportar.json'), {});
  const end = String(endereco || prefs.endereco || '').trim();
  if (!end) return { ok: false, msg: 'diga o endereço do seu servidor (ex.: http://localhost:8080)' };
  let r;
  try { r = require('./exportar_campea.js').exportarArquivo({ raiz: RAIZ_EVADES, lt: LT, campea, enderecos: end.split(/[\s,]+/) }); }
  catch (e) { return { ok: false, msg: String(e.message || e) }; }
  salvarJ(path.join(DADOS, 'exportar.json'), { endereco: end, t: Date.now() });
  if (fs.existsSync(alvo)) fs.copyFileSync(alvo, path.join(bk, 'campea_antes_' + carimbo + '.json'));
  fs.writeFileSync(alvo, JSON.stringify(campea.rede));
  log('exportada: ' + campea.quem + ' v' + campea.versao + ' -> ' + r.atalho + ' (para ' + r.origens.join(', ') + ')' + (r.avisos.length ? ' · avisos: ' + r.avisos.join('; ') : ''));
  return { ok: true, endereco: end, baixado: r.baixado, msg: 'Campeã ' + campea.quem + ' v' + campea.versao + ' exportada como script independente:\n' + r.atalho +
    (r.baixado ? '\n\nCópia em Downloads: ' + r.baixado : '') +
    '\n\nFunciona em: ' + r.origens.join(', ') + '\nAbra o arquivo no navegador com o Tampermonkey (ou cole em um script novo) e instale. No jogo: F2 liga/desliga.' +
    (r.avisos.length ? '\n\nAvisos: ' + r.avisos.join('; ') : '') };
}

/* ---------- v9.9: pacote com TODOS os dados para mandar no chat ---------- */
let gerandoPacote = false;
async function pacoteDados() {
  if (gerandoPacote) return { ok: false, msg: 'já estou montando um pacote, espere terminar' };
  gerandoPacote = true;
  try {
    try { salvarTudo(); } catch (_) {}
    try { relatorio(); } catch (_) {}
    let vivo = null;
    try { const e = estado(); vivo = { log: LOG.slice(-80), alertas: ALERTAS.slice(-30), erros: ERROS.slice(-20), recordes: e.recordes, v96: e.v96, v97: e.v97, cpus: e.cpus, inicio: e.inicio,
      jogadoras: e.jogadoras.map(({ vidasSerie, ...x }) => x), config: CFG }; } catch (_) {}
    log('montando o pacote de dados para análise...');
    const r = await require('./pacote_dados.js').gerarPacote({ raiz: RAIZ, vivo });
    log('pacote de dados pronto: ' + r.zip + ' (' + r.zipMb + ' MB)');
    return Object.assign({ ok: true, msg: 'Pacote de dados pronto (' + r.vidas + ' vidas, ' + r.mortes + ' mortes, ' + r.bancas + ' bancas).\n\nMande no chat este arquivo:\n' + r.zip + '  (' + r.zipMb + ' MB)\n\nSe preferir os arquivos soltos (' + r.arquivos.length + ', ' + r.totalMb + ' MB):\n' + r.pasta }, r);
  } catch (e) { return { ok: false, msg: 'não consegui montar o pacote: ' + (e.message || e) }; }
  finally { gerandoPacote = false; }
}

/* ---------- painel ---------- */
const media = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const r2 = v => (v === null || v === undefined ? null : Math.round(v * 100) / 100);
/* série: blocos de ~1 min de jogo (somando os mundos da Jogadora) */
function serie(P) {
  const out = []; let bloco = [], seg = 0;
  const nm = MUNDOS.filter(M => M.j === P.j).length || 1;
  for (const t of P.trechos) { bloco.push(t); seg += t.segundos; if (seg >= 60 * nm) { out.push([t.t, taxa(bloco, 'concPerigo', 'perigo'), porMinuto(bloco.filter(b => b.ajuda === 'dagger'), 'correcoes'), null]); bloco = []; seg = 0; } }
  return out.slice(-80);
}
/* v9.7: como ela vai em cada perfil de rede (últimas vidas de treino) */
function resumoRede() {
  const g = {};
  for (const P of J) for (const v of P.vidas) { const p = v.rede ? v.rede.perfil : 'sem rede (v9.6)';
    const x = g[p] = g[p] || { perfil: p, vidas: 0, mortes: 0, areas: 0, ms: 0, nms: 0 };
    x.vidas++; if (v.morreu) x.mortes++; x.areas += (v.areaMax || 1) - (v.areaInicial || 1); if (v.rede) { x.ms += v.rede.medio; x.nms++; } }
  return Object.values(g).map(x => ({ perfil: x.perfil, vidas: x.vidas, mortesPct: Math.round(100 * x.mortes / x.vidas), areasPorVida: r2(x.areas / x.vidas), pingMedio: x.nms ? Math.round(x.ms / x.nms) : null }));
}
function estado() {
  return {
    v97: { rede: resumoRede(), servidor: CFG.servidor_simulado, perfis: CFG.rede_perfis, pesos: CFG.rede_pesos, bancaPerfis: CFG.banca_perfis, criterio: CFG.campea_criterio,
      campea: campea ? { nota: campea.nota, notaLimpa: campea.notaLimpa, notaCrit: campea.notaCrit, porPerfil: campea.porPerfil } : null },
    v96: { alertas: ALERTAS.slice(-8).reverse(), curriculo, curriculoFrac: CFG.curriculo_fracao, semProf, teto: teto ? { t: teto.t, areas: teto.areas } : null, painelOn, lento,
      faixas: CFG.banca_faixas, campeaFaixas: campea && campea.faixas, campeaEsperando: !!(campea && campea.esquema !== 97), margem: CFG.margem_campea },
    inicio: INICIO, agora: Date.now(), pausado, overlay, cpus, treinoMs, humanos: humanos.length, log: LOG.slice(-25), erros: ERROS.slice(-5),
    focoK, recordes: recordes(),
    mortes: MORTES.slice(-80).reverse(),
    jogadoras: J.map(P => {
      const v = P.vidas.slice(-10), prov = P.vidas.filter(x => x.saiuSozinha !== null).slice(-20), tr = P.trechos.slice(-30);
      const nEnt = tr.reduce((a, t) => a + (t.nEnt || 0), 0), ent = tr.reduce((a, t) => a + (t.ent || 0), 0);
      const minhas = historicoBanca.filter(b => b.j === P.j), melhor = minhas.length ? minhas.reduce((a, b) => (b.nota > a.nota ? b : a)) : null;
      return { j: P.j, nome: P.nome, cor: P.cor, versao: P.versao, exemplos: P.exemplos, aulas: P.aulas.length, updates: P.updates, loss: r2(P.loss), beta: r2(P.beta),
        fase: P.exemplos < CFG.imitacao_exemplos ? 'imitação (' + Math.round(100 * P.exemplos / CFG.imitacao_exemplos) + '%)' : 'DAgger', origem: P.origem, copiou: P.copiou,
        vidas: P.vidas.length, mortes: P.vidas.filter(x => x.morreu).length, areaMedia: r2(media(v.map(x => x.areaMax))),
        concPerigo: r2(taxa(tr, 'concPerigo', 'perigo')), conc: r2(taxa(tr, 'conc', 'decisoes')), correcoesMin: r2(porMinuto(tr.filter(b => b.ajuda === 'dagger'), 'correcoes')),
        saiuSozinha: prov.length ? r2(prov.filter(x => x.saiuSozinha).length / prov.length) : null,
        banca: P.ultimaBanca ? { versao: P.ultimaBanca.versao, nota: P.ultimaBanca.nota, mortes: P.ultimaBanca.mortes } : null, naBanca: P.bancaFila,
        serie: serie(P),
        forca: P.forca, areaInicial: P.areaInicial, pausada: P.pausada,
        medianaVida: r2(mediana(v.map(x => x.segundos))), medianaVidaProf: r2(mediana(P.vidas.filter(x => x.ajuda === 'prof').slice(-10).map(x => x.segundos))),
        recordeArea: P.vidas.length ? Math.max(...P.vidas.map(x => x.areaMax)) : null,
        entropia: nEnt ? r2(ent / nEnt) : null, entTreino: r2(P.entTreino), ruins: P.ruins | 0,
        voidborne: (() => { const d = P.void || { usos: 0, passou: 0, treinos: 0, treinosOk: 0, ultimos: [] };
          const ult = P.vidas.length ? P.vidas[P.vidas.length - 1] : null;
          return { usos: d.usos, passou: d.passou, treinos: d.treinos, treinosOk: d.treinosOk,
            taxaTreino: d.ultimos.length ? r2(d.ultimos.reduce((a, b) => a + b, 0) / d.ultimos.length) : null,
            quedasMedia: r2(media(v.map(x => x.quedas || 0))), status: ult && ult.status }; })(),
        melhor: melhor ? { versao: melhor.versao, nota: melhor.nota } : null,
        vidasSerie: P.vidas.slice(-120).map(x => [x.segundos, x.ajuda, x.areaMax, x.morreu ? 1 : 0, x.areaInicial || 1]),
        versoes: versoesDe(P).slice(-60).reverse(),
        ultimoExame: P.ultimaBanca ? { versao: P.ultimaBanca.versao, nota: P.ultimaBanca.nota, t: P.ultimaBanca.t, res: P.ultimaBanca.res.map(r => ({ semente: r.semente, areaInicio: r.areaInicio || 1, areaMax: r.areaMax, morreu: r.morreu, completo: r.completo, segundos: r.segundos })), faixas: P.ultimaBanca.faixas } : null };
    }),
    mundos: MUNDOS.map(M => ({ k: M.k, j: M.j, visivel: !!M.visivel, modo: M.modo || 'treino', vidas: M.vidas, parado: M.saiu !== undefined })),
    banca: { progresso: BANCA.progresso || null, sementes: CFG.banca_sementes, segundos: CFG.banca_segundos, total: CFG.banca_sementes.length * CFG.banca_faixas.length,
      historico: historicoBanca.slice(-40).map(b => ({ t: b.t, quem: b.quem, j: b.j, versao: b.versao, nota: b.nota, notaLimpa: b.notaLimpa, notaCrit: b.notaCrit, porPerfil: b.porPerfil, mortes: b.mortes })),
      ultimo: historicoBanca.length ? (b => ({ t: b.t, quem: b.quem, versao: b.versao, nota: b.nota, res: b.res.map(r => ({ semente: r.semente, areaInicio: r.areaInicio || 1, areaMax: r.areaMax, morreu: r.morreu, completo: r.completo, segundos: r.segundos })) }))(historicoBanca[historicoBanca.length - 1]) : null },
    campea: campea ? { quem: campea.quem, versao: campea.versao, nota: campea.nota, n: campea.n, t: campea.t } : null,
    fantasmas: fantasmas(),
    replays: REPLAYS.map((r, i) => ({ i, id: r.id, nome: r.nome, area: r.area, saiu: r.saiu, tentativas: r.tentativas, profMorreu: r.profMorreu, t: r.t, causa: r.causa, quadros: (r.frames || []).length })),
  };
}
function mediana(a) { if (!a.length) return null; const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; }
function recordes() {
  let vida = null, banca = null;
  for (const P of J) for (const v of P.vidas) if (v.ajuda !== 'prof' && (!vida || v.areaMax > vida.area || (v.areaMax === vida.area && v.segundos > vida.segundos))) vida = { quem: P.nome, area: v.areaMax, segundos: v.segundos, sozinha: v.ajuda === 'nenhuma' || v.beta === 0 };
  for (const b of historicoBanca) for (const r of b.res) if (!banca || r.areaMax > banca.area) banca = { quem: b.quem, versao: b.versao, area: r.areaMax, semente: r.semente };
  return { vida, banca };
}
/* fantasmas: a corrida (área x segundos) das 4 melhores versões nas MESMAS sementes */
function fantasmas() {
  const melhores = [...historicoBanca].sort((a, b) => b.nota - a.nota).slice(0, 4).sort((a, b) => a.t - b.t);
  return melhores.map(b => ({ quem: b.quem, versao: b.versao, nota: b.nota, t: b.t, res: b.res.map(r => ({ semente: r.semente, corrida: r.corrida, areaMax: r.areaMax, morreu: r.morreu })) }));
}
function binario(meta, px) {
  const j = Buffer.from(JSON.stringify(meta)), h = Buffer.alloc(4); h.writeUInt32LE(j.length, 0);
  return Buffer.concat([h, j, Buffer.from(px.buffer, px.byteOffset, px.byteLength)]);
}
const INICIO = Date.now();
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (o, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
  try {
    if (u.pathname === '/' || u.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(__dirname, 'painel.html')));
    }
    if (u.pathname === '/api/estado') { ultimoOlhar = Date.now(); return json(estado()); }
    if (req.method === 'POST' && u.pathname === '/api/lento') {   // v9.6: câmera lenta na tela grande
      lento = Math.max(0.1, Math.min(1, +u.searchParams.get('f') || 1));
      for (const M of MUNDOS) if (M.visivel) M.w.postMessage({ tipo: 'lento', f: lento });
      return json({ lento });
    }
    if (u.pathname === '/api/quadro') {
      const q = QUADROS[+u.searchParams.get('k')]; if (!q) { res.writeHead(204); return res.end(); }
      const { px, ...meta } = q; res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }); return res.end(binario(meta, px));
    }
    if (u.pathname === '/api/replay') {
      const r = REPLAYS[+u.searchParams.get('i')]; if (!r) { res.writeHead(204); return res.end(); }
      if (u.searchParams.get('filme') === '1' && r.bufs && r.bufs.length) {
        const { px, bufs, ...meta } = r;
        const tudo = Buffer.concat(bufs.map(b => Buffer.from(b.buffer, b.byteOffset, b.byteLength)));
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return res.end(binario(meta, tudo));
      }
      const { px, bufs, frames, ...meta } = r; res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return res.end(binario(meta, px));
    }
    if (req.method === 'POST' && u.pathname === '/api/pausa') { pausado = !pausado; for (const M of MUNDOS) M.w.postMessage({ tipo: 'pausa', on: pausado || (M.j >= 0 && J[M.j].pausada) }); return json({ pausado }); }
    if (req.method === 'POST' && u.pathname === '/api/foco') {
      const k = +u.searchParams.get('k'); const ant = focoK; focoK = Number.isFinite(k) ? k : -1;
      for (const M of MUNDOS) if (M.k === ant || M.k === focoK) M.w.postMessage({ tipo: 'foco', on: M.k === focoK });
      return json({ focoK });
    }
    if (req.method === 'POST' && u.pathname === '/api/todas') {
      const a = Math.max(1, Math.min(40, +u.searchParams.get('area') || 1));
      for (const P of J) P.areaInicial = a;
      for (const M of MUNDOS) if (M.j >= 0) M.w.postMessage({ tipo: 'area', area: a, agora: true });
      log('todas as Jogadoras recomeçam na área ' + a); return json({ ok: true });
    }
    if (req.method === 'POST' && u.pathname === '/api/jogadora') {
      const P = J[+u.searchParams.get('j')]; if (!P) return json({ ok: false, msg: 'Jogadora não existe' }, 404);
      return json(acaoJogadora(P, u.searchParams.get('acao'), u.searchParams.get('v')));
    }
    if (req.method === 'POST' && u.pathname === '/api/overlay') { overlay = !overlay; for (const M of MUNDOS) M.w.postMessage({ tipo: 'overlay', on: overlay }); return json({ overlay }); }
    if (req.method === 'POST' && u.pathname === '/api/exportar') return json(exportar(u.searchParams.get('endereco')));
    if (req.method === 'POST' && u.pathname === '/api/pacote') { pacoteDados().then(r => json(r)).catch(e => json({ ok: false, msg: String(e) }, 500)); return; }
    if (req.method === 'GET' && u.pathname === '/api/exportar') return json(lerJ(path.join(DADOS, 'exportar.json'), {}));
    json({ erro: 'não existe' }, 404);
  } catch (e) { json({ erro: String(e) }, 500); }
});
server.on('error', e => { console.error('Porta ' + CFG.porta + ' ocupada? ' + e.message); process.exit(1); });
server.listen(CFG.porta, '127.0.0.1', () => log('painel v9: http://127.0.0.1:' + CFG.porta + '/'));

function desligar() {
  if (desligando) return; desligando = true;
  log('salvando e desligando...'); salvarTudo();
  for (const M of MUNDOS) M.w.postMessage({ tipo: 'parar' });
  setTimeout(() => process.exit(0), 1500);
}
process.on('SIGINT', desligar); process.on('SIGTERM', desligar);
