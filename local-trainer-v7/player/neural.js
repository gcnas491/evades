/* =====================================================================
 *  CEREBRO NEURAL DA IA JOGADORA (Laboratorio v7)
 *
 *  Uma rede neural de verdade (108 entradas -> 64 -> 64 -> 9 acoes + valor),
 *  treinada AQUI no navegador enquanto ela joga. Os PESOS sao o que aprende.
 *
 *  Entradas (tudo derivado dos pixels pela VISAO):
 *    16 setores em volta dela x 5 numeros (proximidade, velocidade de
 *    aproximacao, velocidade lateral, tamanho, tempo ate colidir) = 80
 *    paredes em 8 direcoes, perto e longe                          = 16
 *    direcao do objetivo (2), velocidade (1), ultima acao (9)      = 12
 *
 *  Fases (o servidor decide, a Examinadora pode mudar):
 *    imitacao : o PROFESSOR (brain.js) joga, a rede copia cada decisao
 *    dagger   : a REDE joga, o professor corrige cada decisao dela
 *    reforco  : a REDE joga e aprende sozinha com recompensa
 *               (+ avancar, + sobreviver, - chegar perto de inimigo, - morrer, - ficar parada)
 *
 *  v7.2:
 *    - VOCE pode ser a professora (tecla Q no jogo): a rede copia as SUAS teclas.
 *      Suas jogadas ficam guardadas no servidor e continuam sendo ensinadas em
 *      todas as fases (peso_humano).
 *    - os ~1,5 s antes de cada morte saem dos exemplos (a rede nao copia o erro fatal).
 *    - critico mais estavel (erro do critico limitado: Huber).
 *  v8:
 *    - varias Jogadoras (?w=0..3 na pagina do jogo): cada uma com a sua rede no servidor.
 *      Nenhuma ve a outra. As SUAS jogadas sao de todas: quando chegam jogadas novas, as outras recarregam.
 *    - ?w=c = a CAMPEA so jogando (nao treina, nao salva).
 *  v8.1:
 *    - premio GRANDE por atravessar uma area (r_area): e o objetivo de verdade (passar sem morrer).
 *    - a ESCOLA: quando uma vida atravessa uma area, o trecho que levou ate la (sem o fim que matou)
 *      vai para o servidor e TODAS as Jogadoras revisam esses trechos (peso_escola).
 *    - suas jogadas (Q) chegam nas outras Jogadoras em segundos (antes so depois de ~250 KB).
 *  v8.3:
 *    - premio de avanco so pelo trecho NOVO da area (o ponto mais longe que ela ja chegou nesta area).
 *      Recuar para desviar nao e castigado e ir e voltar nao rende premio.
 *    - pellets (parados no mundo) nao entram mais como inimigos na visao.
 *  v8.4: REDE MAIOR E COM MEMORIA CURTA
 *    - entradas 108 -> 216: as 108 de agora + o quanto cada uma MUDOU nos ultimos ~0,15 s
 *      (inimigo chegando mais perto, mudando de lado, parede aparecendo). Antes a rede so via uma foto;
 *      agora ve o movimento, e isso ajuda a prever trajetorias.
 *    - camadas escondidas 64 -> 128 (4x mais pesos para aprender padroes de desvio).
 *    - a rede antiga NAO se perde: os pesos dela sao copiados para dentro da rede nova (alargamento).
 *      Logo depois de trocar, a rede nova joga EXATAMENTE como a antiga; os neuronios novos comecam
 *      sem influencia e vao ganhando peso conforme aprendem.
 *    - tempo vivo contado so com o jogo rodando (PC dormindo ou aba parada nao vira vida de horas).
 *    - ?w=p = a tela da PROFESSORA: voce joga, as redes param e aprendem com voce.
 * ===================================================================== */
(function () {
  'use strict';
  const FEAT = 'v96-326', FEAT_DADOS = 'v7-108', FEAT_ANTIGA = 'v7-108', FEAT_216 = 'v84-216';   // v9.6: 3 quadros + energia   // v8.4: rede nova; jogadas guardadas continuam com 108
  const VERSAO = '8.4';
  const QS = (typeof location !== 'undefined' && location.search) ? new URLSearchParams(location.search) : null;
  const SLOT = QS && QS.get('w') !== null ? String(QS.get('w')) : '0';
  const CAMPEA = SLOT === 'c';
  const PROF = SLOT === 'p';            // v8.4: tela da professora (voce joga; essa aba nao salva pesos)
  const NS = 16, VIEW = 10, NA = 9, NBASE = NS * 5 + 16 + 3 + NA, NH = 128, NH_ANTIGA = 64;
  const NIN_216 = NBASE * 2;            // v8.4: 108 de agora + 108 de mudanca
  const NIN = NBASE * 3 + 2;            // v9.6: + 108 de mudanca em ~0,3 s (aceleracao) + energia (2)
  const NMOV = NBASE - NA;              // a ultima acao (9) nao entra na parte de mudanca
  const MEM_MS = 150, MEM_ESCALA = 3, MEM2_MS = 300, ENERGIA_VOID = 5 / 30;
  const SQ = Math.SQRT1_2;
  const DIRS = [[0, 0], [1, 0], [SQ, SQ], [0, 1], [-SQ, SQ], [-1, 0], [-SQ, -SQ], [0, -1], [SQ, -SQ]];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const TAU = Math.PI * 2, SECT = TAU / NS;

  /* ---------------- entradas da rede ---------------- */
  function features(s, prevAction) {
    const x = new Float32Array(NBASE);
    const p = s.p || { x: 0, y: 0, r: 0.47, v: 5 };
    const best = new Float32Array(NS).fill(1e9);
    for (const e of s.enemies || []) {
      if (e.lethal === false) continue;
      const dx = e.x - p.x, dy = e.y - p.y, dc = Math.hypot(dx, dy) || 1e-3;
      const gap = dc - (e.r || 0) - (p.r || 0.47);
      if (gap > VIEW) continue;
      const ux = dx / dc, uy = dy / dc, vx = e.vx || 0, vy = e.vy || 0;
      const closing = -(vx * ux + vy * uy);              // >0 vindo na direcao dela
      const tang = -vx * uy + vy * ux;
      const ang = (Math.atan2(dy, dx) + TAU) % TAU;
      const half = Math.asin(clamp(((e.r || 0) + (p.r || 0.47)) / Math.max(dc, 1e-3), 0, 1)) + SECT / 2;
      for (let k = 0; k < NS; k++) {
        let da = Math.abs(((k + 0.5) * SECT - ang + TAU) % TAU); if (da > Math.PI) da = TAU - da;
        if (da > half || gap >= best[k]) continue;
        best[k] = gap;
        const o = k * 5;
        x[o] = clamp(1 - Math.max(0, gap) / VIEW, 0, 1);
        x[o + 1] = clamp(closing / 15, -1, 1);
        x[o + 2] = clamp(tang / 15, -1, 1);
        x[o + 3] = clamp((e.r || 0) / 3, 0, 1);
        x[o + 4] = closing > 0.05 ? Math.exp(-Math.max(0, gap) / closing) : 0;
      }
    }
    let o = NS * 5;
    for (let a = 1; a <= 8; a++) {
      x[o++] = s.wallProbe && s.wallProbe(DIRS[a][0] * 1.15, DIRS[a][1] * 1.15) ? 1 : 0;
      x[o++] = s.wallProbe && s.wallProbe(DIRS[a][0] * 2.5, DIRS[a][1] * 2.5) ? 1 : 0;
    }
    const g = s.goal || { x: 1, y: 0 }, gl = Math.hypot(g.x, g.y) || 1;
    x[o++] = g.x / gl; x[o++] = g.y / gl;
    x[o++] = clamp((p.v || 0) / 15, 0, 2);
    x[o + clamp(prevAction | 0, 0, NA - 1)] = 1;
    return x;
  }

  /* v8.4: memoria curta. v9.6: x = [108 de agora, mudanca desde ~0,15 s, mudanca desde ~0,3 s, energia, voidborne pronto]
   * Com duas mudancas a rede ve velocidade E aceleracao (inimigos que aceleram/freiam nas areas 10-40). */
  function featuresMem(s, prevAction, now, mem) {
    const b = features(s, prevAction), x = new Float32Array(NIN);
    x.set(b, 0);
    const achar = ms => {
      let o = null;
      for (let i = mem.length - 1; i >= 0; i--) if (now - mem[i].at >= ms) { o = mem[i]; break; }
      if (!o && mem.length && now - mem[0].at >= ms * 0.4) o = mem[0];
      return o;
    };
    const o1 = achar(MEM_MS), o2 = achar(MEM2_MS);
    if (o1) for (let i = 0; i < NMOV; i++) x[NBASE + i] = clamp((b[i] - o1.x[i]) * MEM_ESCALA, -1, 1);
    if (o2) for (let i = 0; i < NMOV; i++) x[NBASE * 2 + i] = clamp((b[i] - o2.x[i]) * MEM_ESCALA * 0.5, -1, 1);
    const en = Number.isFinite(s.energia) ? clamp(s.energia, 0, 1) : 0;
    x[NBASE * 3] = en; x[NBASE * 3 + 1] = en >= ENERGIA_VOID - 0.01 ? 1 : 0;
    if (!mem.length || mem[mem.length - 1].at !== now) mem.push({ at: now, x: b });
    while (mem.length > 2 && now - mem[1].at > MEM2_MS * 2) mem.shift();
    return x;
  }
  /* v9.6: energia pela BARRA AZUL em cima da Jogadora (so pixels). f = quadro RGBA, (pcx, pcy) = centro dela
   * no quadro, ppt = pixels por tile. Devolve 0..1 (fracao cheia) ou null se nao achou a barra. */
  function energyFromPixels(f, pcx, pcy, ppt) {
    if (!f || !f.data) return null;
    const { data, w, h } = f, half = Math.round(ppt * 0.75);
    let melhor = 0, achou = false;
    const y0 = Math.max(0, Math.round(pcy - ppt * 1.1)), y1 = Math.min(h - 1, Math.round(pcy - ppt * 0.4));
    for (let y = y0; y <= y1; y++) {
      let n = 0, fundo = 0;
      for (let x = Math.max(0, Math.round(pcx - half)); x <= Math.min(w - 1, Math.round(pcx + half)); x++) {
        const i = (y * w + x) * 4, r = data[i], g = data[i + 1], bl = data[i + 2];
        if (bl > 170 && r < 90 && g < 90) n++;
        else if (Math.abs(r - g) < 25 && bl - r > 8 && bl - r < 60 && r < 200) fundo++;
      }
      if (n > melhor) melhor = n;
      if (n || fundo > ppt * 0.5) achou = true;
    }
    return achou ? clamp(melhor / Math.max(1, ppt), 0, 1) : null;
  }
  const base108 = x => (x.length > NBASE ? x.subarray(0, NBASE) : x);

  /* ---------------- rede neural (MLP com Adam) ---------------- */
  function dense(nin, nout, scale) {
    const W = new Float32Array(nin * nout), s = (scale || 1) * Math.sqrt(1 / nin);
    for (let i = 0; i < W.length; i++) W[i] = (Math.random() * 2 - 1) * s * 1.73;
    return { nin, nout, W, b: new Float32Array(nout) };
  }
  function newNet() {
    return { feat: FEAT, L1: dense(NIN, NH), L2: dense(NH, NH), P: dense(NH, NA, 0.1), V: dense(NH, 1, 0.1) };
  }
  const LAYERS = ['L1', 'L2', 'P', 'V'];
  function affine(L, inp, out, act) {
    const n = Math.min(L.nin, inp.length);     // v8.4: jogadas guardadas com 108 = sem a parte de mudanca (zeros)
    for (let j = 0; j < L.nout; j++) {
      let z = L.b[j];
      for (let i = 0, k = j; i < n; i++, k += L.nout) z += inp[i] * L.W[k];
      out[j] = act ? Math.tanh(z) : z;
    }
    return out;
  }
  function forward(net, x) {
    const h1 = affine(net.L1, x, new Float32Array(NH), true);
    const h2 = affine(net.L2, h1, new Float32Array(NH), true);
    const z = affine(net.P, h2, new Float32Array(NA), false);
    const v = affine(net.V, h2, new Float32Array(1), false)[0];
    return { x, h1, h2, z, v };
  }
  function softmax(z, temp) {
    const t = Math.max(0.05, temp || 1), p = new Float32Array(z.length);
    let m = -Infinity; for (const q of z) m = Math.max(m, q / t);
    let s = 0; for (let i = 0; i < z.length; i++) { p[i] = Math.exp(z[i] / t - m); s += p[i]; }
    for (let i = 0; i < z.length; i++) p[i] /= s;
    return p;
  }
  function zeroGrads(net) {
    const g = {}; for (const k of LAYERS) g[k] = { W: new Float32Array(net[k].W.length), b: new Float32Array(net[k].b.length) };
    return g;
  }
  function backLayer(L, G, inp, dOut, needIn) {
    const dIn = needIn ? new Float32Array(L.nin) : null;
    for (let j = 0; j < L.nout; j++) G.b[j] += dOut[j];
    const n = Math.min(L.nin, inp.length);
    for (let i = 0; i < n; i++) {
      const xi = inp[i]; let acc = 0; const base = i * L.nout;
      for (let j = 0; j < L.nout; j++) { G.W[base + j] += xi * dOut[j]; if (needIn) acc += L.W[base + j] * dOut[j]; }
      if (needIn) dIn[i] = acc;
    }
    return dIn;
  }
  /* dz: gradiente nos logits da politica; dv: gradiente no valor */
  function backward(net, G, f, dz, dv) {
    const dh2 = new Float32Array(NH);
    const a = backLayer(net.P, G.P, f.h2, dz, true);
    const b = backLayer(net.V, G.V, f.h2, [dv], true);
    for (let i = 0; i < NH; i++) dh2[i] = (a[i] + b[i]) * (1 - f.h2[i] * f.h2[i]);
    const dh1 = backLayer(net.L2, G.L2, f.h1, dh2, true);
    for (let i = 0; i < NH; i++) dh1[i] *= (1 - f.h1[i] * f.h1[i]);
    backLayer(net.L1, G.L1, f.x, dh1, false);
  }
  function makeAdam(net) { return { t: 0, m: zeroGrads(net), v: zeroGrads(net) }; }
  function adamStep(net, opt, G, n, lr, clip) {
    let norm = 0;
    for (const k of LAYERS) for (const q of ['W', 'b']) { const g = G[k][q]; for (let i = 0; i < g.length; i++) { g[i] /= n; norm += g[i] * g[i]; } }
    norm = Math.sqrt(norm);
    const sc = norm > clip ? clip / norm : 1;
    opt.t++;
    const b1 = 0.9, b2 = 0.999, c1 = 1 - Math.pow(b1, opt.t), c2 = 1 - Math.pow(b2, opt.t);
    for (const k of LAYERS) for (const q of ['W', 'b']) {
      const g = G[k][q], w = net[k][q], m = opt.m[k][q], v = opt.v[k][q];
      for (let i = 0; i < g.length; i++) {
        const gi = g[i] * sc;
        m[i] = b1 * m[i] + (1 - b1) * gi; v[i] = b2 * v[i] + (1 - b2) * gi * gi;
        w[i] -= lr * (m[i] / c1) / (Math.sqrt(v[i] / c2) + 1e-8);
      }
    }
    return norm;
  }
  function serialize(net) {
    const out = { feat: net.feat, nin: NIN, nh: NH };
    const r = a => Array.from(a, q => Math.round(q * 1e5) / 1e5);
    for (const k of LAYERS) out[k] = { nin: net[k].nin, nout: net[k].nout, W: r(net[k].W), b: r(net[k].b) };
    return out;
  }
  /* v8.4: rede antiga (108 -> 64 -> 64) vira a rede nova (216 -> 128 -> 128) SEM mudar o que ela faz:
   * os pesos antigos vao para o canto da matriz nova; neuronio novo comeca sem influencia na saida. */
  function widen(o) {
    const rnd = (s) => (Math.random() * 2 - 1) * s * 1.73;
    const L1 = { nin: NIN, nout: NH, W: new Float32Array(NIN * NH), b: new Float32Array(NH) };
    const s1 = Math.sqrt(1 / NIN);
    for (let i = 0; i < NIN; i++) for (let j = 0; j < NH; j++) {
      const k = i * NH + j;
      if (i < NBASE && j < NH_ANTIGA) L1.W[k] = o.L1.W[i * NH_ANTIGA + j];
      else if (j >= NH_ANTIGA) L1.W[k] = rnd(s1);
    }
    for (let j = 0; j < NH_ANTIGA; j++) L1.b[j] = o.L1.b[j];
    const L2 = { nin: NH, nout: NH, W: new Float32Array(NH * NH), b: new Float32Array(NH) };
    const s2 = Math.sqrt(1 / NH);
    for (let i = 0; i < NH; i++) for (let j = 0; j < NH; j++) {
      const k = i * NH + j;
      if (i < NH_ANTIGA && j < NH_ANTIGA) L2.W[k] = o.L2.W[i * NH_ANTIGA + j];
      else if (j >= NH_ANTIGA) L2.W[k] = rnd(s2);
    }
    for (let j = 0; j < NH_ANTIGA; j++) L2.b[j] = o.L2.b[j];
    const out = (L) => {
      const R = { nin: NH, nout: L.nout, W: new Float32Array(NH * L.nout), b: Float32Array.from(L.b) };
      for (let i = 0; i < NH_ANTIGA; i++) for (let j = 0; j < L.nout; j++) R.W[i * L.nout + j] = L.W[i * L.nout + j];
      return R;
    };
    return { feat: FEAT, L1, L2, P: out(o.P), V: out(o.V), alargada: true };
  }
  function deserializeAntiga(o) {
    if (!o || o.feat !== FEAT_ANTIGA || o.nin !== NBASE || o.nh !== NH_ANTIGA) return null;
    const net = {};
    for (const k of LAYERS) {
      const L = o[k]; if (!L || !Array.isArray(L.W)) return null;
      net[k] = { nin: L.nin, nout: L.nout, W: Float32Array.from(L.W), b: Float32Array.from(L.b) };
      if (net[k].W.length !== L.nin * L.nout) return null;
    }
    return widen(net);
  }
  /* v9.6: rede v84-216 -> v96-326 sem perder nada: as 216 entradas antigas mantem os pesos, as novas comecam em 0
   * (logo depois de trocar ela joga EXATAMENTE como antes; as entradas novas vao ganhando peso no treino). */
  function widen216(o) {
    if (!o || o.nin !== NIN_216 || o.nh !== NH) return null;
    const net = { feat: FEAT, alargada216: true };
    for (const k of LAYERS) {
      const L = o[k]; if (!L || !Array.isArray(L.W) || L.W.length !== L.nin * L.nout) return null;
      if (k === 'L1') {
        const W = new Float32Array(NIN * NH);
        for (let i = 0; i < NIN_216; i++) for (let j = 0; j < NH; j++) W[i * NH + j] = L.W[i * NH + j];
        net[k] = { nin: NIN, nout: NH, W, b: Float32Array.from(L.b) };
      } else net[k] = { nin: L.nin, nout: L.nout, W: Float32Array.from(L.W), b: Float32Array.from(L.b) };
    }
    return net;
  }
  function deserialize(o) {
    if (o && o.feat === FEAT_ANTIGA) return deserializeAntiga(o);
    if (o && o.feat === FEAT_216) return widen216(o);
    if (!o || o.feat !== FEAT || o.nin !== NIN || o.nh !== NH) return null;
    const net = { feat: FEAT };
    for (const k of LAYERS) {
      const L = o[k]; if (!L || !Array.isArray(L.W)) return null;
      net[k] = { nin: L.nin, nout: L.nout, W: Float32Array.from(L.W), b: Float32Array.from(L.b) };
      if (net[k].W.length !== L.nin * L.nout) return null;
    }
    return net;
  }

  /* ---------------- configuracao (vem do servidor; a Examinadora ajusta) ---------------- */
  const CFG = {
    fase: 'imitacao', taxa_aprendizado: 0.001, lote: 64, treinar_a_cada: 4, passos_reforco: 32,
    gamma: 0.97, entropia: 0.01, peso_valor: 0.5, peso_imitacao: 0.3, temperatura: 1.0, exploracao: 0.02,
    mistura_professor: 0.15, seguranca: 0.3, r_avanco: 0.12, r_sobreviver: 0.01, r_perigo: 0.05,
    r_morte: 3.0, r_parada: 1.0, orcamento_ms: 5, peso_humano: 0.5, corte_morte_ms: 1500, taxa_humano: 0.0005,
    r_area: 4.0, peso_escola: 0.5,
  };

  /* ---------------- estado do aprendizado ---------------- */
  const NN = {
    net: newNet(), opt: null, epoch: -1, cfgVersion: -1, ready: false, enabled: true,
    buf: [], bufMax: 30000, traj: [], last: null, lastTeacher: 0, lastNet: 0, lastProbs: null,
    tick: 0, updates: 0, samples: 0, lossBC: 0, lossV: 0, ent: 0, gnorm: 0,
    life: null, lastSave: 0, saving: false, origin: (typeof location !== 'undefined' ? location.origin : ''),
    // v7.2: VOCE como professora
    mem: [], hmem: [], activeMs: 0, gapMs: 0, lastTickAt: 0,   // v8.4: memoria curta + relogio do jogo
    human: false, hbuf: [], hbufMax: 40000, hSamples: 0, hPending: [], hLife: null, hLast: null, hTick: 0, hUploading: false, cutTotal: 0,
    // v7.3: prova fixa com 1 de cada 10 jogadas suas (a rede NUNCA treina nelas) e sessoes de ensino
    htest: [], htestMax: 3000, sess: null,
    // v8: tamanho do arquivo das suas jogadas da ultima vez que carregou (cresceu = recarrega)
    demosBytes: -1, slot: SLOT, campea: CAMPEA,
    // v8.1: suas jogadas novas (contagem do servidor), a Escola e o trecho da vida atual
    demosTotal: -1, demosAt: 0, ebuf: [], ebufMax: 30000, escolaSeq: 0, escolaLoading: false, lifeX: [], lifeXMax: 6000, pendingArea: 0,
    newLife() {
      this.life = { start: performance.now(), ticks: 0, netActs: 0, agree: 0, overrides: 0, progress: 0, reward: 0, maxDanger: 0, travelA: 0, bestA: 0,
        area0: null, areaMax: null, crossed: 0, crossIdx: 0, activeMs: 0, gapMs: 0, lastAt: 0 };
      this.lifeX = []; this.pendingArea = 0; this.mem = [];
    },
    newHumanLife() { this.hLife = { start: performance.now(), ticks: 0, agree: 0, recorded: 0, activeMs: 0, gapMs: 0, lastAt: 0 }; this.hLast = null; this.hmem = []; },
  };
  NN.opt = makeAdam(NN.net); NN.newLife(); NN.newHumanLife();

  /* v8.4: relogio do jogo. Soma so o tempo entre decisoes (no maximo 0,25 s por vez).
   * Se a aba parou (PC dormindo, aba escondida, pausa), o buraco vai para gapMs e nao conta como vida. */
  function clockTick(L, now) {
    if (L.lastAt) {
      const dt = now - L.lastAt;
      if (dt > 0) { L.activeMs += Math.min(dt, 250); if (dt > 2000) L.gapMs += dt; }
    }
    L.lastAt = now;
  }
  function api(path, body) {
    if (typeof fetch === 'undefined') return Promise.reject(new Error('sem fetch'));
    const opt = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' };
    return fetch(NN.origin + '/api/neural' + path + (path.indexOf('?') >= 0 ? '&' : '?') + 'w=' + encodeURIComponent(SLOT), opt).then(r => r.json());
  }
  async function loadFromServer() {
    try {
      const j = await api('');
      if (j.cfg) Object.assign(CFG, j.cfg);
      NN.cfgVersion = j.cfg_version; NN.epoch = j.epoch;
      const net = deserialize(j.weights);
      if (net) {
        NN.net = net; NN.opt = makeAdam(net);
        console.info('[Neural] pesos carregados: versao', j.version, 'fase', CFG.fase, net.alargada ? '(rede antiga 108-64-64 alargada para 216-128-128, joga igual)' : '');
        if (net.alargada) { delete net.alargada; setTimeout(() => save('rede alargada v8.4'), 3000); }
      }
      else { NN.net = newNet(); NN.opt = makeAdam(NN.net); console.info('[Neural] rede nova (pesos aleatorios), fase', CFG.fase); }
      NN.ready = true;
    } catch (e) { console.warn('[Neural] servidor sem /api/neural; rede local sem salvar', e); NN.ready = true; }
    loadDemos();
  }
  /* v7.2: suas jogadas guardadas no servidor voltam para a memoria da rede */
  async function loadDemos() {
    try {
      const j = await api('/demos?limit=30000');
      if (!j || j.feat !== FEAT_DADOS || !Array.isArray(j.samples)) return;
      const ok = j.samples.filter(s => Array.isArray(s.x) && s.x.length === NBASE && s.t >= 0 && s.t < NA)
        .map(s => ({ x: Float32Array.from(s.x), t: s.t | 0, at: -1, p: s.p === 1 && isTest(s.x) }));
      NN.htest = ok.filter(s => s.p).slice(-NN.htestMax);
      NN.hbuf = ok.filter(s => !s.p);
      if (NN.hbuf.length) console.info('[Neural] ' + NN.hbuf.length + ' jogadas suas carregadas (voce como professora)');
    } catch (_) {}
  }
  /* v7.3: 1 de cada 10 jogadas suas vai para a PROVA (sempre a mesma, decidida pelo conteudo) */
  function isTest(x) {
    let h = 0;
    for (let k = 0; k < x.length; k += 3) h = (h * 31 + Math.round(x[k] * 1000) + 7) % 1000003;
    return h % 10 === 0;
  }
  /* quanto a rede acerta as SUAS teclas em jogadas que ela nunca treinou (0..1), ou null se nao ha prova */
  function humanAccuracy() {
    const T = NN.htest; if (T.length < 30) return null;
    let ok = 0;
    for (const s of T) if (argmax(forward(NN.net, s.x).z) === s.t) ok++;
    return +(ok / T.length).toFixed(3);
  }
  async function sync() {
    try {
      const j = await api('/sync?epoch=' + NN.epoch + '&cfgv=' + NN.cfgVersion + '&h=' + (NN.hbuf.length + NN.htest.length));
      if (j.cfg_version !== NN.cfgVersion) { Object.assign(CFG, j.cfg || {}); NN.cfgVersion = j.cfg_version; }
      if (j.epoch !== NN.epoch) { console.info('[Neural] servidor trocou os pesos (rollback/reset/selecao)'); await loadFromServer(); NN.buf = []; NN.traj = []; }
      // v8.1: chegaram jogadas suas novas (ensinadas em QUALQUER Jogadora): recarrega em segundos
      else if (Number.isFinite(j.demos_total)) {
        if (NN.human || NN.demosTotal < 0) NN.demosTotal = j.demos_total;
        else if (j.demos_total !== NN.demosTotal && performance.now() - NN.demosAt > 15000) {
          NN.demosTotal = j.demos_total; NN.demosAt = performance.now(); loadDemos();
        }
      }
      // v8.1: a Escola cresceu (alguma Jogadora atravessou uma area)
      if (!CAMPEA && !PROF && Number.isFinite(j.escola_seq) && j.escola_seq !== NN.escolaSeq) loadEscola(j.escola_seq);
      if (performance.now() - NN.lastSave > 60000) save('periodico');
    } catch (_) {}
  }
  /* v8.1: os trechos das vidas que passaram de area (de todas as Jogadoras) */
  async function loadEscola(seq) {
    if (NN.escolaLoading) return;
    NN.escolaLoading = true;
    try {
      if (seq < NN.escolaSeq) { NN.ebuf = []; NN.escolaSeq = 0; }          // servidor com outra Escola
      const j = await api('/escola?since=' + NN.escolaSeq);
      if (j && j.feat === FEAT_DADOS && Array.isArray(j.samples)) {
        for (const s of j.samples) if (Array.isArray(s.x) && s.x.length === NBASE && s.t >= 0 && s.t < NA) NN.ebuf.push({ x: Float32Array.from(s.x), t: s.t | 0 });
        if (NN.ebuf.length > NN.ebufMax) NN.ebuf.splice(0, NN.ebuf.length - NN.ebufMax);
        NN.escolaSeq = j.seq | 0;
      }
    } catch (_) {}
    NN.escolaLoading = false;
  }
  function trainEscola(n, lr) {
    const S = NN.ebuf; if (S.length < 256 || !(lr > 0)) return;
    const G = zeroGrads(NN.net);
    for (let k = 0; k < n; k++) {
      const it = S[(Math.random() * S.length) | 0];
      const f = forward(NN.net, it.x), p = softmax(f.z, 1);
      const dz = new Float32Array(NA);
      for (let j = 0; j < NA; j++) dz[j] = p[j] - (j === it.t ? 1 : 0);
      backward(NN.net, G, f, dz, 0);
    }
    adamStep(NN.net, NN.opt, G, n, lr, 1.0);
  }
  function stats() {
    return { updates: NN.updates, samples: NN.samples, lossBC: +NN.lossBC.toFixed(4), lossV: +NN.lossV.toFixed(4),
      entropy: +NN.ent.toFixed(3), gnorm: +NN.gnorm.toFixed(3), buffer: NN.buf.length, fase: CFG.fase,
      humanos: NN.hbuf.length, prova: NN.htest.length, cortados: NN.cutTotal, escola: NN.ebuf.length };
  }
  function save(why) {
    if (CAMPEA || PROF || NN.saving || NN.epoch < 0) return;
    NN.saving = true; NN.lastSave = performance.now();
    api('/save', { epoch: NN.epoch, why, weights: serialize(NN.net), stats: stats() })
      .catch(() => {}).finally(() => { NN.saving = false; });
  }

  /* ---------------- treino ---------------- */
  /* um exemplo para copiar: das SUAS jogadas (chance ph) ou do professor brain.js */
  function pickSample(ph) {
    const B = NN.buf, H = NN.hbuf;
    const useH = H.length >= 64 && (B.length < 64 || Math.random() < ph);
    const S = useH ? H : B;
    return S[(Math.random() * S.length) | 0];
  }
  function trainBC(n, ph, lr) {
    if (NN.buf.length + NN.hbuf.length < 256) return;
    if (ph === undefined) ph = CFG.peso_humano;
    if (!(lr > 0)) lr = CFG.taxa_aprendizado;
    const G = zeroGrads(NN.net); let loss = 0, ent = 0;
    for (let s = 0; s < n; s++) {
      const it = pickSample(ph);
      const f = forward(NN.net, it.x), p = softmax(f.z, 1);
      loss -= Math.log(p[it.t] + 1e-8);
      const dz = new Float32Array(NA);
      for (let j = 0; j < NA; j++) { dz[j] = p[j] - (j === it.t ? 1 : 0); ent -= p[j] * Math.log(p[j] + 1e-8); }
      backward(NN.net, G, f, dz, 0);
    }
    NN.gnorm = adamStep(NN.net, NN.opt, G, n, lr, 1.0);
    NN.lossBC = NN.lossBC * 0.95 + (loss / n) * 0.05; NN.ent = NN.ent * 0.95 + (ent / n) * 0.05; NN.updates++;
  }
  /* v9.6: treino com as NOTAS de todas as teclas (alvo suave) e peso por exemplo.
   * it = { x, t, q (9 probabilidades-alvo ou null = so a tecla t), w (peso) } */
  function trainSoft(net, opt, items, lr) {
    if (!items.length) return null;
    const G = zeroGrads(net); let loss = 0, ent = 0, sw = 0;
    for (const it of items) {
      const f = forward(net, it.x), p = softmax(f.z, 1), w = it.w > 0 ? it.w : 1;
      const dz = new Float32Array(NA);
      for (let j = 0; j < NA; j++) {
        const alvo = it.q ? it.q[j] : (j === it.t ? 1 : 0);
        dz[j] = w * (p[j] - alvo);
        if (alvo > 0) loss -= w * alvo * Math.log(p[j] + 1e-8);
        ent -= p[j] * Math.log(p[j] + 1e-8);
      }
      sw += w;
      backward(net, G, f, dz, 0);
    }
    const gnorm = adamStep(net, opt, G, Math.max(1, sw), lr, 1.0);
    return { loss: loss / Math.max(1e-6, sw), ent: ent / items.length / Math.log(NA), gnorm };
  }
  /* A2C: ator-critico com vantagem; + um pouco de imitacao (peso_imitacao) para nao esquecer o professor */
  function trainRL(bootstrapX, done) {
    const T = NN.traj; if (T.length < 4) { NN.traj = []; return; }
    let R = done ? 0 : forward(NN.net, bootstrapX).v;
    const ret = new Float32Array(T.length);
    for (let i = T.length - 1; i >= 0; i--) { R = T[i].r + CFG.gamma * R * (T[i].done ? 0 : 1); ret[i] = R; }
    const fs = T.map(t => forward(NN.net, t.x));
    const adv = fs.map((f, i) => ret[i] - f.v);
    const mu = adv.reduce((a, b) => a + b, 0) / adv.length;
    const sd = Math.sqrt(adv.reduce((a, b) => a + (b - mu) ** 2, 0) / adv.length) + 1e-6;
    const G = zeroGrads(NN.net); let lv = 0, ent = 0;
    // v7.3: com suas jogadas guardadas, o puxao para o professor antigo diminui (o resto vem de voce, logo abaixo)
    const wImit = CFG.peso_imitacao * (NN.hbuf.length >= 1000 ? 1 - CFG.peso_humano : 1);
    for (let i = 0; i < T.length; i++) {
      const f = fs[i], p = softmax(f.z, 1), A = (adv[i] - mu) / sd;
      let H = 0; for (let j = 0; j < NA; j++) H -= p[j] * Math.log(p[j] + 1e-8);
      const dz = new Float32Array(NA);
      for (let j = 0; j < NA; j++) {
        dz[j] = (p[j] - (j === T[i].a ? 1 : 0)) * A;                                  // politica
        dz[j] += CFG.entropia * p[j] * (Math.log(p[j] + 1e-8) + H);                    // explorar
        dz[j] += wImit * (p[j] - (j === T[i].t ? 1 : 0));                             // lembrar do professor antigo
      }
      const dv = 2 * CFG.peso_valor * clamp(f.v - ret[i], -1, 1);       // v7.2: Huber (critico estavel)
      lv += (f.v - ret[i]) ** 2; ent += H;
      backward(NN.net, G, f, dz, dv);
    }
    NN.gnorm = adamStep(NN.net, NN.opt, G, T.length, CFG.taxa_aprendizado, 0.5);
    NN.lossV = NN.lossV * 0.9 + (lv / T.length) * 0.1; NN.ent = NN.ent * 0.9 + (ent / T.length) * 0.1; NN.updates++;
    NN.traj = [];
    // v7.3: depois de cada passo do reforco, uma revisao das SUAS jogadas (antes era quase nada)
    if (NN.hbuf.length >= 256 && CFG.peso_humano > 0)
      trainBC(Math.max(16, (CFG.lote | 0) >> 1), 1, CFG.taxa_humano * Math.min(1, 2 * CFG.peso_humano));
    // v8.1: e uma revisao da Escola (trechos que passaram de area, de todas as Jogadoras)
    if (NN.ebuf.length >= 256 && CFG.peso_escola > 0)
      trainEscola(Math.max(16, (CFG.lote | 0) >> 1), CFG.taxa_aprendizado * Math.min(1, 2 * CFG.peso_escola));
  }

  function sample(p) {
    let r = Math.random(), a = 0;
    for (; a < p.length - 1; a++) { r -= p[a]; if (r <= 0) break; }
    return a;
  }
  function argmax(a) { let b = 0; for (let i = 1; i < a.length; i++) if (a[i] > a[b]) b = i; return b; }

  /* recompensa do passo anterior (o que aconteceu depois da acao) */
  function rewardFor(info, x, dtMs) {
    const dt = clamp(dtMs / 1000, 0, 0.25);
    let fwd = 0;
    if (info && info.motion && (info.motion.xValid || info.motion.yValid) && info.heading)
      fwd = (info.motion.xValid ? info.motion.x : 0) * info.heading.x + (info.motion.yValid ? info.motion.y : 0) * info.heading.y;
    let danger = 0; for (let k = 0; k < NS; k++) danger = Math.max(danger, x[k * 5]);
    NN.life.progress += Math.max(0, fwd) * dt;
    NN.life.maxDanger = Math.max(NN.life.maxDanger, danger);
    // v8.3: so o trecho novo da area vale premio (recorde de distancia nesta area)
    const L = NN.life;
    L.travelA = (L.travelA || 0) + fwd * dt;
    const novo = Math.max(0, L.travelA - (L.bestA || 0));
    if (novo > 0) L.bestA = L.travelA;
    return CFG.r_avanco * novo + CFG.r_sobreviver * dt * 10 - CFG.r_perigo * danger * danger;
  }

  /* chamado pela Jogadora a cada decisao. teacherPlan = brain.js (professor) */
  function decide(s, now, teacherPlan, info) {
    const res = teacherPlan(s, now);
    if (!NN.ready || !NN.enabled) return res;
    const t0 = performance.now();
    const prev = (info && Number.isFinite(info.prevAction)) ? info.prevAction : 0;
    clockTick(NN.life, now);
    const x = featuresMem(s, prev, now, NN.mem);
    const f = forward(NN.net, x);
    const teacher = res.action | 0;
    const greedy = argmax(f.z);
    const coll = (info && info.collisionCost) || 2200;
    if (NN.last && NN.last.at === now) {
      // a Jogadora recalculou no mesmo instante (troca de rumo): decide de novo, sem contar como passo novo
      let a = CFG.fase === 'imitacao' ? teacher : greedy;
      if (a !== teacher && res.costs && res.costs[a] >= coll) a = teacher;
      NN.last.x = x; NN.last.t = teacher; NN.last.a = a;
      return a === teacher ? res : Object.assign({}, res, { action: a, dir: DIRS[a], neural: true });
    }
    NN.life.ticks++; if (greedy === teacher) NN.life.agree++;
    NN.samples++;
    // v8.1: atravessou uma area? (premio vai para a decisao anterior, que levou ate la)
    if (info && Number.isFinite(info.area)) {
      const L = NN.life;
      if (L.area0 === null) { L.area0 = info.area; L.areaMax = info.area; }
      else if (info.area > L.areaMax) { const d = info.area - L.areaMax; L.areaMax = info.area; L.crossed += d; L.crossIdx = NN.lifeX.length; NN.pendingArea += d; L.travelA = 0; L.bestA = 0; }
    }
    NN.buf.push({ x, t: teacher, at: now }); if (NN.buf.length > NN.bufMax) NN.buf.splice(0, NN.buf.length - NN.bufMax);

    // recompensa do passo anterior + guarda a transicao (so no reforco)
    if (NN.last) {
      const r = rewardFor(info, x, now - NN.last.at) + CFG.r_area * NN.pendingArea;
      NN.pendingArea = 0;
      NN.life.reward += r;
      if (CFG.fase === 'reforco' && !CAMPEA) {
        NN.traj.push({ x: NN.last.x, a: NN.last.a, t: NN.last.t, r, done: false });
        if (NN.traj.length >= CFG.passos_reforco) trainRL(x, false);
      }
    }

    let act = teacher, who = 'professor';
    if (CFG.fase === 'dagger') {
      act = Math.random() < CFG.mistura_professor ? teacher : greedy; who = act === teacher && greedy !== teacher ? 'professor' : 'rede';
    } else if (CFG.fase === 'reforco') {
      act = Math.random() < CFG.exploracao ? ((Math.random() * NA) | 0) : sample(softmax(f.z, CFG.temperatura)); who = 'rede';
    }
    // rede de seguranca: se a escolha da rede bate num inimigo segundo o professor, o professor assume (as vezes)
    if (who === 'rede' && res.costs && res.costs[act] >= coll && res.costs[teacher] < coll && Math.random() < CFG.seguranca) {
      act = teacher; who = 'professor'; NN.life.overrides++;
    }
    if (who === 'rede') NN.life.netActs++;

    if (CAMPEA) {
      // v8: a campea so joga
    } else if (CFG.fase !== 'reforco' && NN.tick % Math.max(1, CFG.treinar_a_cada | 0) === 0) {
      trainBC(Math.max(8, CFG.lote | 0));        // imitacao/dagger: copia o professor
    } else if (CFG.fase === 'reforco' && NN.tick % (Math.max(1, CFG.treinar_a_cada | 0) * 4) === 0 && performance.now() - t0 < CFG.orcamento_ms) {
      trainBC(16);                               // um pouco de imitacao tambem no reforco
    }
    NN.tick++;
    let rec = null;
    if (!CAMPEA && CFG.fase === 'reforco') {            // v8.1: o trecho da vida (para a Escola, se passar de area)
      rec = { x, t: act };
      NN.lifeX.push(rec);
      if (NN.lifeX.length > NN.lifeXMax) { NN.lifeX.shift(); NN.life.crossIdx = Math.max(0, NN.life.crossIdx - 1); }
    }
    NN.last = { x, a: act, t: teacher, at: now, rec };
    NN.lastProbs = softmax(f.z, 1); NN.lastNet = greedy; NN.lastTeacher = teacher;
    if (act === teacher) return res;
    return Object.assign({}, res, { action: act, dir: DIRS[act], neural: true });
  }

  /* v7.2: tira do fim da memoria os exemplos dos ultimos ms antes da morte (o erro fatal nao e copiado) */
  function cutBeforeDeath(B, now) {
    const lim = now - Math.max(0, +CFG.corte_morte_ms || 0); let n = 0;
    while (B.length && B[B.length - 1].at >= lim) { B.pop(); n++; }
    NN.cutTotal += n;
    return n;
  }

  /* v7.2: VOCE joga e a rede copia. action = tecla que voce esta apertando (0 = parada) */
  function observeHuman(s, now, action, info) {
    if (!NN.ready) return null;
    const prev = (info && Number.isFinite(info.prevAction)) ? info.prevAction : 0;
    const x = featuresMem(s, prev, now, NN.hmem);
    const f = forward(NN.net, x);
    const greedy = argmax(f.z);
    action = clamp(action | 0, 0, NA - 1);
    if (NN.hLast && NN.hLast.at === now) return greedy;
    clockTick(NN.hLife, now);
    NN.hLast = { at: now };
    NN.hLife.ticks++; if (greedy === action) NN.hLife.agree++;
    if (!(info && info.afk)) {                       // parada ha muito tempo (longe do teclado) nao ensina
      const xr = Array.from(base108(x), q => Math.round(q * 1000) / 1000);   // v8.4: guarda as 108 (vale para todas as redes)
      if (isTest(xr)) { NN.htest.push({ x, t: action, at: now }); if (NN.htest.length > NN.htestMax) NN.htest.shift(); }
      else { NN.hbuf.push({ x, t: action, at: now }); if (NN.hbuf.length > NN.hbufMax) NN.hbuf.splice(0, NN.hbuf.length - NN.hbufMax); }
      NN.hSamples++; NN.hLife.recorded++;
      NN.hPending.push({ x: xr, t: action, at: now });
      if (NN.hPending.length > 6000) NN.hPending.splice(0, NN.hPending.length - 6000);
    }
    if (NN.hTick % Math.max(1, CFG.treinar_a_cada | 0) === 0) trainBC(Math.max(8, CFG.lote | 0), 0.85, CFG.taxa_humano);
    NN.hTick++;
    // so manda para o servidor o que ja ficou 2 s para tras (se voce morrer, o fim e cortado antes)
    if (NN.hPending.length >= 200 && NN.hPending[NN.hPending.length - 1].at - NN.hPending[0].at > 2000) {
      const lim = now - Math.max(2000, +CFG.corte_morte_ms || 0);
      let k = 0; while (k < NN.hPending.length && NN.hPending[k].at < lim) k++;
      if (k >= 200 && !NN.hUploading) {
        const batch = NN.hPending.splice(0, k).map(p => ({ x: p.x, t: p.t }));
        NN.hUploading = true;
        api('/demo', { feat: FEAT_DADOS, samples: batch }).catch(() => {}).finally(() => { NN.hUploading = false; });
      }
    }
    NN.lastProbs = softmax(f.z, 1); NN.lastNet = greedy; NN.lastTeacher = action;
    return greedy;
  }
  function flushHuman(now) {
    if (!NN.hPending.length || NN.hUploading) return;
    const batch = NN.hPending.splice(0, NN.hPending.length).map(p => ({ x: p.x, t: p.t }));
    NN.hUploading = true;
    api('/demo', { feat: FEAT_DADOS, samples: batch }).catch(() => {}).finally(() => { NN.hUploading = false; });
  }
  /* liga/desliga VOCE como professora. A vida que estava em andamento e descartada (nao conta) */
  function setHuman(on) {
    on = !!on;
    if (NN.human && !on) flushHuman(performance.now());
    // v7.3: cada vez que voce liga e desliga o Q vira uma linha na tabela "Seu impacto como professora"
    if (on && !NN.human) {
      NN.sess = { acc0: humanAccuracy(), n0: NN.hSamples, t0: performance.now(), u0: NN.updates };
      api('/sessao', { evento: 'inicio', acc: NN.sess.acc0, prova: NN.htest.length }).catch(() => {});
    } else if (!on && NN.human && NN.sess) {
      const S = NN.sess; NN.sess = null;
      api('/sessao', { evento: 'fim', acc_antes: S.acc0, acc_depois: humanAccuracy(), prova: NN.htest.length,
        jogadas: NN.hSamples - S.n0, dur_s: Math.round((performance.now() - S.t0) / 1000), treinos: NN.updates - S.u0 }).catch(() => {});
      save('fim do ensino');
    }
    NN.human = on;
    NN.last = null; NN.traj = []; NN.newLife(); NN.newHumanLife();
    return NN.human;
  }
  /* voltou para a Area 1 (tecla): a vida atual nao conta como morte nem parada */
  function discardLife() {
    NN.last = null; NN.traj = []; NN.newLife(); NN.newHumanLife();
  }

  /* a Jogadora pode trocar a acao depois (fallbacks); guardamos a que foi executada de verdade */
  function executed(a) { if (NN.last) { NN.last.a = a | 0; if (NN.last.rec) NN.last.rec.t = a | 0; } }

  function endLife(kind, now, extra) {
    if (NN.human) {                                   // v7.2: quem morreu foi VOCE (modo professora)
      let cut = 0;
      if (kind === 'morte') {
        cut = cutBeforeDeath(NN.hbuf, now);
        { const lim = now - Math.max(0, +CFG.corte_morte_ms || 0); while (NN.htest.length && NN.htest[NN.htest.length - 1].at >= lim) NN.htest.pop(); }
        const lim = now - Math.max(0, +CFG.corte_morte_ms || 0);
        while (NN.hPending.length && NN.hPending[NN.hPending.length - 1].at >= lim) NN.hPending.pop();
      }
      flushHuman(now);
      const H = NN.hLife;
      const body = { humano: true, kind, aliveMs: Math.round(Math.min(now - H.start, H.activeMs || (now - H.start))), pausaMs: Math.round(H.gapMs), ticks: H.ticks, recorded: H.recorded, cortados: cut,
        agree: H.ticks ? +(H.agree / H.ticks).toFixed(3) : 0, epoch: NN.epoch, humanos: NN.hbuf.length };
      NN.newHumanLife();
      return body;
    }
    if (kind === 'morte' && CFG.fase !== 'reforco') cutBeforeDeath(NN.buf, now);   // v7.2: nao copia o erro fatal do professor
    if (NN.last && CFG.fase === 'reforco' && !CAMPEA) {
      const pen = kind === 'morte' ? -CFG.r_morte : -CFG.r_parada;
      NN.traj.push({ x: NN.last.x, a: NN.last.a, t: NN.last.t, r: pen, done: true });
      NN.life.reward += pen;
      trainRL(null, true);
    }
    const L = NN.life, aliveMs = Math.round(now - L.start);
    // v8.1: a vida atravessou area(s): o trecho ate a ultima travessia vai para a Escola de todas
    if (!CAMPEA && !PROF && L.crossed >= 1 && L.crossIdx > 20 && typeof fetch !== 'undefined') {
      const tr = NN.lifeX.slice(Math.max(0, L.crossIdx - 4000), L.crossIdx)
        .map(r => ({ x: Array.from(base108(r.x), q => Math.round(q * 1000) / 1000), t: r.t }));
      api('/escola', { feat: FEAT_DADOS, cruzou: L.crossed, samples: tr }).catch(() => {});
    }
    const body = Object.assign({
      kind, aliveMs, fase: CFG.fase, ticks: L.ticks, netActs: L.netActs, overrides: L.overrides,
      agree: L.ticks ? +(L.agree / L.ticks).toFixed(3) : 0, progress: +L.progress.toFixed(2),
      reward: +L.reward.toFixed(3), maxDanger: +L.maxDanger.toFixed(2), epoch: NN.epoch,
      area0: L.area0, cruzou: L.crossed,
      ativoMs: Math.round(L.activeMs), pausaMs: Math.round(L.gapMs),   // v8.4: tempo de jogo de verdade
    }, stats(), extra || {});
    NN.last = null; NN.newLife();
    if (performance.now() - NN.lastSave > 20000) save(kind);
    if (typeof setTimeout !== 'undefined' && typeof fetch !== 'undefined') setTimeout(sync, 1500);  // fase/aula podem ter mudado
    return body;              // vai junto com a morte para /api/death
  }

  /* v8.4: enquanto voce ensina na tela da professora, as redes ficam paradas revisando as SUAS jogadas */
  function offlineTrain() {
    if (!NN.ready || CAMPEA || PROF || NN.hbuf.length < 256) return false;
    trainBC(Math.max(16, (CFG.lote | 0) >> 1), 1, CFG.taxa_humano);
    return true;
  }
  const EvadesNeural = {
    SLOT, CAMPEA, PROF, offlineTrain, featuresMem, energyFromPixels, trainSoft, widen216, NIN_216, widen, NBASE, NH, decide, executed, features, forward, softmax, newNet, makeAdam, serialize, deserialize, trainBC, trainRL, NN, CFG, NIN, NA, FEAT,
    onDeath(n, now, extra) { return endLife('morte', now || performance.now(), extra); },
    onStall(now, extra) { return endLife('parada', now || performance.now(), extra); },
    observeHuman, setHuman, discardLife, cutBeforeDeath, pickSample, loadDemos, humanAccuracy, isTest, loadEscola, trainEscola,
    get human() { return NN.human; },
    status() {
      if (NN.human) {
        const H = NN.hLife;
        return 'VOCE e a professora | suas jogadas ' + NN.hbuf.length + ' | a rede concorda ' + (H.ticks ? Math.round(100 * H.agree / H.ticks) : 0) + '% | upd ' + NN.updates;
      }
      const L = NN.life;
      if (CAMPEA) return 'CAMPEA jogando (sem treino) | upd ' + NN.updates;
      if (PROF) return 'tela da professora | suas jogadas ' + NN.hbuf.length;
      return 'J' + (+SLOT + 1) + ' ' + CFG.fase + ' | areas nesta vida ' + L.crossed + ' | escola ' + NN.ebuf.length + ' | conc ' + (L.ticks ? Math.round(100 * L.agree / L.ticks) : 0) + '% | upd ' + NN.updates;
    },
    start() { loadFromServer().then(() => { setInterval(sync, 5000); }); },
  };
  if (typeof window !== 'undefined') { window.EvadesNeural = EvadesNeural; if (typeof fetch !== 'undefined' && !window.__NEURAL_NO_AUTOSTART) EvadesNeural.start(); }
  if (typeof module !== 'undefined') module.exports = EvadesNeural;
})();
