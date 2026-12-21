'use strict';
/* v9.9 — PACOTE DE DADOS PARA ANÁLISE
 * Junta tudo do laboratório (data/v9) em poucos arquivos que cabem no chat:
 *   no máximo 8 arquivos soltos + 1 ZIP com os mesmos, tudo abaixo de ~18 MB.
 * O histórico COMPLETO entra resumido (por dia, por área, por versão) no 01_resumo.md;
 * os arquivos brutos entram inteiros quando cabem, senão: os mais novos + uma amostra espalhada dos antigos.
 * Vai para a pasta Downloads do Windows (ou a pasta evades, se não achar).
 * Uso direto (com o laboratório fechado ou aberto):  node v9\pacote_dados.js */
const fs = require('fs'), path = require('path'), os = require('os'), zlib = require('zlib'), readline = require('readline');

const LIMITE_TOTAL = 18 * 1024 * 1024;   // soma dos arquivos soltos (o ZIP sai bem menor)
const MB = 1024 * 1024;

/* ---------- pasta Downloads do Windows (respeita OneDrive/pasta movida) ---------- */
function pastaDownloads(reserva) {
  const cands = [];
  if (process.platform === 'win32') {
    try {
      const out = require('child_process').execSync('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders" /v {374DE290-123F-4565-9164-39C4925E467B}', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 });
      const m = out.match(/REG_SZ\s+(.+)/); if (m) cands.push(m[1].trim());
    } catch (_) {}
    if (process.env.USERPROFILE) cands.push(path.join(process.env.USERPROFILE, 'Downloads'));
  }
  cands.push(path.join(os.homedir(), 'Downloads'));
  for (const c of cands) { try { if (c && fs.statSync(c).isDirectory()) return c; } catch (_) {} }
  return reserva;
}

/* copia um arquivo para Downloads; devolve o caminho ou null */
function copiarParaDownloads(arq, nome, reserva) {
  try {
    const d = pastaDownloads(null); if (!d) return null;
    const alvo = path.join(d, nome || path.basename(arq));
    fs.copyFileSync(arq, alvo); return alvo;
  } catch (_) { return null; }
}

/* ---------- leitura ---------- */
const lerJ = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return d; } };
const tamanho = f => { try { return fs.statSync(f).size; } catch (_) { return 0; } };
async function cadaLinha(f, fn) {
  if (!fs.existsSync(f)) return 0;
  const rl = readline.createInterface({ input: fs.createReadStream(f, { encoding: 'utf8' }), crlfDelay: Infinity });
  let n = 0;
  for await (const l of rl) { if (!l.trim()) continue; let o; try { o = JSON.parse(l); } catch (_) { continue; } n++; fn(o, l); }
  return n;
}
const dia = t => { const d = new Date(t || 0); return isNaN(d) ? '?' : d.toISOString().slice(0, 10); };
const r2 = v => (v == null || !isFinite(v) ? null : Math.round(v * 100) / 100);
const mediana = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const plano = v => { const o = {}; for (const [c, x] of Object.entries(v)) { if (x && typeof x === 'object' && !Array.isArray(x)) { for (const [c2, y] of Object.entries(x)) if (y == null || typeof y !== 'object') o[c + '_' + c2] = y; } else if (x == null || typeof x !== 'object') o[c] = x; } return o; };
const semRede = o => { if (!o || typeof o !== 'object') return o; const { rede, ...resto } = o; return resto; };

/* guarda as linhas mais novas inteiras e uma amostra espalhada das antigas, dentro de um teto de bytes */
class Amostra {
  constructor(teto) { this.teto = teto; this.linhas = []; this.ini = 0; this.bytes = 0; this.total = 0; this.passo = 1; this.velhas = []; this.vb = 0; }
  add(l) {
    this.total++; this.linhas.push(l); this.bytes += l.length + 1;
    while (this.bytes > this.teto * 0.8 && this.linhas.length - this.ini > 1) {   // as antigas saem do bloco "novas" e viram amostra
      const v = this.linhas[this.ini++]; this.bytes -= v.length + 1;
      if ((this.total % this.passo) === 0) { this.velhas.push(v); this.vb += v.length + 1; }
      while (this.vb > this.teto * 0.2 && this.velhas.length > 1) {
        this.velhas = this.velhas.filter((_, i) => i % 2 === 0); this.passo *= 2;
        this.vb = this.velhas.reduce((x, y) => x + y.length + 1, 0);
      }
    }
    if (this.ini > 50000) { this.linhas = this.linhas.slice(this.ini); this.ini = 0; }
  }
  texto() { return [...this.velhas, ...this.linhas.slice(this.ini)].join('\n') + (this.total ? '\n' : ''); }
  get guardadas() { return this.velhas.length + this.linhas.length - this.ini; }
}

/* ---------- ZIP simples (deflate), sem dependências ---------- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function zip(arquivos) {   // [{nome, dados(Buffer)}]
  const partes = [], centrais = []; let pos = 0;
  const agora = new Date(), dt = ((agora.getHours() << 11) | (agora.getMinutes() << 5) | (agora.getSeconds() >> 1)) & 0xFFFF,
    dd = (((agora.getFullYear() - 1980) << 9) | ((agora.getMonth() + 1) << 5) | agora.getDate()) & 0xFFFF;
  for (const a of arquivos) {
    const nome = Buffer.from(a.nome, 'utf8'), comp = zlib.deflateRawSync(a.dados, { level: 9 }), crc = crc32(a.dados);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt16LE(dt, 10); h.writeUInt16LE(dd, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(a.dados.length, 22); h.writeUInt16LE(nome.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(dt, 12); c.writeUInt16LE(dd, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(a.dados.length, 24); c.writeUInt16LE(nome.length, 28); c.writeUInt32LE(pos, 42);
    partes.push(h, nome, comp); centrais.push(c, nome); pos += 30 + nome.length + comp.length;
  }
  const cd = Buffer.concat(centrais), fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(arquivos.length, 8); fim.writeUInt16LE(arquivos.length, 10); fim.writeUInt32LE(cd.length, 12); fim.writeUInt32LE(pos, 16);
  return Buffer.concat([...partes, cd, fim]);
}

/* ---------- o pacote ---------- */
async function gerarPacote({ raiz, vivo = null, destino = null }) {
  const D = path.join(raiz, 'data', 'v9');
  if (!fs.existsSync(D)) throw new Error('não achei ' + D + ' (o laboratório ainda não rodou?)');
  const carimbo = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})/, '$1_');
  const base = destino || pastaDownloads(raiz);
  const pasta = path.join(base, 'evades-dados-' + carimbo); fs.mkdirSync(pasta, { recursive: true });
  const arquivos = [];   // {nome, dados}
  const add = (nome, txt) => arquivos.push({ nome, dados: Buffer.from(txt, 'utf8') });

  /* --- vidas: histórico completo resumido + CSV (amostra se não couber) --- */
  const porDia = {}, porArea = {}, porVersao = {}, colunas = new Set(['t', 'j']);
  const vidasCsv = new Amostra(5.5 * MB);
  const totalVidasBytes = tamanho(path.join(D, 'vidas.jsonl'));
  const linhasVidas = [];
  await cadaLinha(path.join(D, 'vidas.jsonl'), (v) => {
    const d = dia(v.t), k = d + '|' + (v.j ?? '?');
    const a = (porDia[k] = porDia[k] || { dia: d, j: v.j, vidas: 0, mortes: 0, seg: [], area: [], areaMax: 0, quedas: 0, void: 0, voidPassou: 0, prof: 0, voidTreino: 0 });
    if (v.voidTreino) { a.voidTreino++; return; }
    a.vidas++; if (v.morreu) a.mortes++; if (isFinite(v.segundos)) a.seg.push(+v.segundos); if (isFinite(v.areaMax)) { a.area.push(+v.areaMax); a.areaMax = Math.max(a.areaMax, +v.areaMax); }
    a.quedas += v.quedas || 0; a.void += v.voids || 0; a.voidPassou += v.voidPassou || 0; if (v.ajuda === 'prof') a.prof++;
    const ar = v.areaMax | 0; const pa = (porArea[ar] = porArea[ar] || { vidas: 0, mortes: 0 }); pa.vidas++; if (v.morreu) pa.mortes++;
    const kv = (v.j ?? '?') + '|' + (v.versao ?? '?'); const pv = (porVersao[kv] = porVersao[kv] || { j: v.j, versao: v.versao, vidas: 0, area: [], seg: [] });
    pv.vidas++; if (isFinite(v.areaMax)) pv.area.push(+v.areaMax); if (isFinite(v.segundos)) pv.seg.push(+v.segundos);
    for (const c of Object.keys(plano(v))) colunas.add(c);
  });
  const cols = [...colunas];
  const esc = x => { if (x == null) return ''; const s = typeof x === 'number' ? String(r2(x)) : String(x); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  await cadaLinha(path.join(D, 'vidas.jsonl'), (v) => { const p = plano(v); vidasCsv.add(cols.map(c => esc(p[c])).join(',')); });
  add('04_vidas.csv', cols.join(',') + '\n' + vidasCsv.texto());

  /* --- mortes --- */
  const mortesA = new Amostra(3.5 * MB), causas = {}, mortesDiaArea = {};
  await cadaLinha(path.join(D, 'mortes.jsonl'), (m, l) => {
    mortesA.add(l);
    const c = (m.causa || '?').replace(/^no Voidborne[^:]*: /, '').replace(/\d+(\.\d+)?/g, '#').slice(0, 80);
    causas[c] = (causas[c] || 0) + 1;
    const k = dia(m.t); (mortesDiaArea[k] = mortesDiaArea[k] || {})[m.area] = ((mortesDiaArea[k] || {})[m.area] || 0) + 1;
  });
  add('03_mortes.jsonl', mortesA.texto());

  /* --- banca (sem as "corridas" quadro a quadro, que são enormes) --- */
  const bancas = [], bancaA = new Amostra(3 * MB);
  await cadaLinha(path.join(D, 'banca.jsonl'), (b) => {
    bancas.push({ t: b.t, quem: b.quem, j: b.j, versao: b.versao, nota: b.nota, notaLimpa: b.notaLimpa, notaCrit: b.notaCrit, ep: b.ep, mortes: b.mortes, esquema: b.esquema,
      faixas: b.faixas, porPerfil: b.porPerfil });
    const leve = Object.assign({}, b, { res: (b.res || []).map(r => { const { corrida, ...x } = r; return Object.assign(x, { corridaPontos: corrida ? corrida.length : 0 }); }) });
    bancaA.add(JSON.stringify(leve));
  });
  add('02_banca.jsonl', bancaA.texto());

  /* --- estado, config e metadados (sem pesos) --- */
  const jogadoras = [];
  for (let j = 0; j < 8; j++) { const s = lerJ(path.join(D, 'jogadora' + j + '.json'), null); if (s) jogadoras.push(Object.assign({ j }, semRede(s), { redeEntradas: s.rede && (s.rede.nin || (s.rede.L1 && s.rede.L1.nin)) })); }
  const campea = lerJ(path.join(D, 'campea.json'), null);
  const historicoCampeas = [];
  try { for (const f of fs.readdirSync(path.join(D, 'campeas')).sort()) { const c = lerJ(path.join(D, 'campeas', f), null); if (c) historicoCampeas.push(Object.assign({ arquivo: f }, semRede(c), { res: undefined })); } } catch (_) {}
  let versoes = []; try { versoes = fs.readdirSync(path.join(D, 'versoes')).sort(); } catch (_) {}
  let exportadas = []; try { exportadas = fs.readdirSync(path.join(D, 'exportadas')).sort(); } catch (_) {}
  const outros = {};
  try { for (const f of fs.readdirSync(D)) if (/\.json$/.test(f) && !/^jogadora\d|^campea\.json$/.test(f) && tamanho(path.join(D, f)) < 2 * MB) outros[f] = lerJ(path.join(D, f), null); } catch (_) {}
  const tamanhos = {}; try { for (const f of fs.readdirSync(D)) tamanhos[f] = tamanho(path.join(D, f)); } catch (_) {}
  const estado = { gerado: new Date().toISOString(), pasta: D, tamanhos, config_e_outros: outros, jogadoras, campea: campea ? Object.assign(semRede(campea), { res: campea.res }) : null,
    historicoCampeas, versoesGuardadas: versoes, exportadas, laboratorioAberto: !!vivo, vivo };
  add('05_estado_config.json', JSON.stringify(estado, null, 1));

  /* --- relatórios diários (mais novos primeiro, até 1,5 MB) --- */
  let rel = ''; try {
    const fs_ = fs.readdirSync(path.join(D, 'relatorios')).filter(f => /\.md$/.test(f)).sort().reverse();
    for (const f of fs_) { const t = fs.readFileSync(path.join(D, 'relatorios', f), 'utf8'); if (rel.length + t.length > 1.5 * MB) { rel += '\n\n_(relatórios mais antigos cortados para caber)_\n'; break; } rel += t + '\n\n---\n\n'; }
  } catch (_) {}
  add('06_relatorios.md', rel || '_nenhum relatório diário ainda_\n');

  /* --- rede da campeã (pesos) para eu poder testar --- */
  if (campea && campea.rede) { const s = JSON.stringify({ quem: campea.quem, versao: campea.versao, nota: campea.nota, rede: campea.rede }); if (s.length < 4 * MB) add('07_campea_rede.json', s); }

  /* --- resumo legível (01) --- */
  const linhasDia = Object.values(porDia).sort((a, b) => (a.dia + a.j).localeCompare(b.dia + b.j));
  let t = '# Pacote de dados — Laboratório Evades IA\n\n_Gerado em ' + new Date().toLocaleString() + ' · pasta ' + D + '_\n\n';
  t += '## O que tem aqui\n- 01_resumo.md: este resumo (usa o histórico INTEIRO)\n- 02_banca.jsonl: ' + bancaA.guardadas + ' de ' + bancaA.total + ' bancas\n- 03_mortes.jsonl: ' + mortesA.guardadas + ' de ' + mortesA.total + ' mortes\n- 04_vidas.csv: ' + vidasCsv.guardadas + ' de ' + vidasCsv.total + ' vidas (' + (totalVidasBytes / MB).toFixed(1) + ' MB no original)\n- 05_estado_config.json: config, Jogadoras, campeãs, versões' + (vivo ? ', estado ao vivo' : '') + '\n- 06_relatorios.md · 07_campea_rede.json\n';
  t += '\nQuando não cabe tudo, o arquivo tem as linhas mais novas inteiras e uma amostra espalhada das antigas.\n';
  t += '\n## Campeã\n' + (campea ? campea.quem + ' v' + campea.versao + ' · nota ' + campea.nota + ' · limpa ' + (campea.notaLimpa ?? '—') + (campea.faixas ? ' · ' + campea.faixas.map(f => 'área ' + f.a + ': ' + f.nota).join(' · ') : '') : 'nenhuma') + '\n';
  if (historicoCampeas.length) t += '\n### Troca de campeãs\n| # | quando | quem | nota | limpa |\n|---|---|---|---|---|\n' + historicoCampeas.map(c => '| ' + (c.n ?? '') + ' | ' + (c.t ? new Date(c.t).toLocaleString() : '—') + ' | ' + c.quem + ' v' + c.versao + ' | ' + c.nota + ' | ' + (c.notaLimpa ?? '—') + ' |').join('\n') + '\n';
  t += '\n## Evolução por dia (vidas fora do treino de Voidborne)\n| dia | J | vidas | mortes | vida mediana (s) | área média | área máx | Voidborne usos/passou | com Professora |\n|---|---|---|---|---|---|---|---|---|\n';
  t += linhasDia.map(a => '| ' + a.dia + ' | J' + ((a.j | 0) + 1) + ' | ' + a.vidas + ' | ' + a.mortes + ' | ' + (r2(mediana(a.seg)) ?? '—') + ' | ' + (r2(a.area.reduce((x, y) => x + y, 0) / (a.area.length || 1)) ?? '—') + ' | ' + a.areaMax + ' | ' + a.void + '/' + a.voidPassou + ' | ' + a.prof + ' |').join('\n') + '\n';
  const bdia = {}; for (const b of bancas) { const k = dia(b.t); (bdia[k] = bdia[k] || []).push(b); }
  t += '\n## Banca por dia\n| dia | bancas | melhor nota | média | melhor limpa |\n|---|---|---|---|---|\n' + Object.entries(bdia).map(([d, bs]) => '| ' + d + ' | ' + bs.length + ' | ' + r2(Math.max(...bs.map(b => b.nota || 0))) + ' | ' + r2(bs.reduce((a, b) => a + (b.nota || 0), 0) / bs.length) + ' | ' + (r2(Math.max(...bs.map(b => b.notaLimpa || 0))) ?? '—') + ' |').join('\n') + '\n';
  t += '\n## Últimas 40 bancas\n' + bancas.slice(-40).map(b => '- ' + new Date(b.t).toLocaleString() + ' ' + b.quem + ' v' + b.versao + ': ' + b.nota + (b.ep != null ? ' ± ' + b.ep : '') + ' · limpa ' + (b.notaLimpa ?? '—') + ' · mortes ' + b.mortes + (b.faixas ? ' (' + b.faixas.map(f => f.a + ': ' + f.nota).join(' · ') + ')' : '')).join('\n') + '\n';
  t += '\n## Onde ela morre (histórico inteiro)\n| área | vidas que pararam aqui | mortes |\n|---|---|---|\n' + Object.entries(porArea).sort((a, b) => +a[0] - +b[0]).map(([a, x]) => '| ' + a + ' | ' + x.vidas + ' | ' + x.mortes + ' |').join('\n') + '\n';
  t += '\n## Causas de morte (top 25)\n' + Object.entries(causas).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([c, n]) => '- ' + c + ': ' + n).join('\n') + '\n';
  t += '\n## Mortes por dia e área\n' + Object.entries(mortesDiaArea).map(([d, m]) => '- ' + d + ': ' + Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([a, n]) => 'área ' + a + ' ×' + n).join(', ')).join('\n') + '\n';
  const pvs = Object.values(porVersao).filter(v => v.vidas >= 5).sort((a, b) => (a.j - b.j) || (a.versao - b.versao));
  t += '\n## Por versão da rede (≥5 vidas; últimas 60)\n| J | versão | vidas | área média | vida mediana (s) |\n|---|---|---|---|---|\n' + pvs.slice(-60).map(v => '| J' + ((v.j | 0) + 1) + ' | v' + v.versao + ' | ' + v.vidas + ' | ' + r2(v.area.reduce((x, y) => x + y, 0) / (v.area.length || 1)) + ' | ' + r2(mediana(v.seg)) + ' |').join('\n') + '\n';
  t += '\n## Jogadoras agora\n' + jogadoras.map(p => '- J' + (p.j + 1) + ': v' + p.versao + ' · ' + p.exemplos + ' exemplos · ' + p.updates + ' atualizações · força ' + p.forca + ' · área inicial ' + p.areaInicial + ' · ' + (p.redeEntradas || '?') + ' entradas').join('\n') + '\n';
  if (vivo && vivo.log) t += '\n## Log recente do laboratório\n```\n' + vivo.log.join('\n') + '\n```\n';
  arquivos.unshift({ nome: '01_resumo.md', dados: Buffer.from(t, 'utf8') });

  /* --- teto total --- */
  let soma = arquivos.reduce((a, x) => a + x.dados.length, 0);
  for (const nome of ['07_campea_rede.json', '06_relatorios.md']) {
    if (soma <= LIMITE_TOTAL) break;
    const i = arquivos.findIndex(a => a.nome === nome); if (i >= 0) { soma -= arquivos[i].dados.length; arquivos.splice(i, 1); }
  }
  for (const a of arquivos) fs.writeFileSync(path.join(pasta, a.nome), a.dados);
  const z = zip(arquivos), arqZip = pasta + '.zip'; fs.writeFileSync(arqZip, z);
  return { pasta, zip: arqZip, arquivos: arquivos.map(a => ({ nome: a.nome, mb: +(a.dados.length / MB).toFixed(2) })), totalMb: +(soma / MB).toFixed(2), zipMb: +(z.length / MB).toFixed(2),
    vidas: vidasCsv.total, mortes: mortesA.total, bancas: bancaA.total };
}

module.exports = { gerarPacote, pastaDownloads, copiarParaDownloads, zip };

if (require.main === module) {
  const raiz = path.resolve(__dirname, '..');
  gerarPacote({ raiz }).then(r => {
    console.log('Pacote pronto (' + r.vidas + ' vidas, ' + r.mortes + ' mortes, ' + r.bancas + ' bancas):');
    console.log('  ZIP (mande este): ' + r.zip + '  [' + r.zipMb + ' MB]');
    console.log('  Pasta: ' + r.pasta + '  [' + r.totalMb + ' MB em ' + r.arquivos.length + ' arquivos]');
  }).catch(e => { console.error('[ERRO] ' + e.message); process.exit(1); });
}
