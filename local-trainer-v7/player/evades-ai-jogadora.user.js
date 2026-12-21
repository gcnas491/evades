// ==UserScript==
// @name         Evades AI — Jogadora (laboratorio local) v5
// @namespace    local.evades.ai
// @version      5.6.0
// @description  IA JOGADORA por visao (pixels) para o sandbox local. Cerebro (brain.js) e visao (vision.js) recarregados do servidor da Examinadora (127.0.0.1:8766). F2 liga/desliga, F9 para, Q voce ensina, Home volta para a Area 1.
// @match        http://127.0.0.1:8766/*
// @match        http://localhost:8766/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';
  if (window.__evadesAI) return;
  window.__evadesAI = true;
  /* V8: varias Jogadoras. ?w=0..3 = qual delas (cada uma num jogo separado; nenhuma ve a outra). ?w=c = a campea. */
  const POP_QS = new URLSearchParams(window.location.search);
  const POP_MODE = POP_QS.has('w');
  const POP_SLOT = POP_MODE ? String(POP_QS.get('w')) : '0';
  const POP_TAG = POP_SLOT === 'c' ? 'CAMPEA' : POP_SLOT === 'p' ? 'PROFESSORA' : 'J' + ((+POP_SLOT || 0) + 1);
  const IS_PROF = POP_SLOT === 'p';          // v8.4: tela da professora (voce joga; as redes param e aprendem)
  const LAB_JOGADORA = POP_MODE && !IS_PROF && POP_SLOT !== 'c';   // v8.4: Jogadora do /lab (o Q antigo fica desligado aqui)

  /* ====================================================================
   *  CONFIGURACAO
   * ==================================================================== */
  const CFG = {
    tickMs: 26,              // intervalo de decisao (sandbox)
    visionTickMs: 24,        // intervalo de decisao (visao / captura)
    reactionJitterMs: [0, 0],
    pathNoise: 0,
    microCorrection: false,
    t1: 0.22,                // duracao da 1a acao do plano (s)
    t2: 0.68,                // duracao da 2a acao do plano (s)
    step: 0.05,              // passo da simulacao (s)
    hardMargin: 0.24,        // folga minima (tiles) para nao morrer no mapa facil
    softRange: 1.95,         // distancia (tiles) onde o risco comeca a pesar
    softWeight: 3.6,
    collisionCost: 2200,
    goalWeight: 10.5,        // avanca para o outro lado sem atropelar risco
    switchPenalty: 0.65,     // evita troca nervosa de tecla em rota segura
    idlePenalty: 5.0,
    noProgressWindowMs: 650, // janela para detectar falta de progresso ao objetivo
    noProgressPenalty: 7.5,  // penaliza estagnacao / andar para tras sem motivo
    holdMs: 160,             // sustenta direcao brevemente como um jogador
    turnThreshold: 0.35,
    edgeWeight: 3.2,
    edgeRange: 1.85,
    laneWeight: 0.12,        // leve preferencia pelo meio do corredor
    auraWeight: 4.0,
    auraDangerMul: 2.1,
    slowedRiskMul: 1.65,
    maxIdleMs: 320,
    idleTurnFactor: 0.16,
    auraMildWeight: 1.0,
    directTolerance: 2.2,
    reversePenalty: 1.35,    // evita virar 180 graus sem necessidade
    aggression: 0.65,        // equilibrio entre sobreviver e fluir
    hotkey: 'F2',
    keyboardHotkey: 'F4',
    visionPxPerTile: 0,
    visionPlayerSpeed: 5.0,
    visionMaxPlayerSpeed: 20,  // v8.3: tiles/s maximo na medicao da rolagem (Speed 17 = ~16 tiles/s)
    visionMaxWidth: 720,
    visionRadiusPadding: 0.15,
    visionWallMargin: 0.12,
    visionRoi: { x: 0.0, y: 0.17, w: 1.0, h: 0.68 },
    visionDarkLuma: 85,
    visionMinTiles: 0.10,
    visionMaxTiles: 4.5,
    /* ROI da barra inferior onde ficam os indicadores de atributos (speed/regen/pontos).
       Coordenadas normalizadas (0-1) em relacao ao canvas do jogo. */
    visionAttrRoi: { x: 0.0, y: 0.82, w: 1.0, h: 0.18 },
    visionAttrCooldownMs: 400,  // minimo entre leituras de atributos para evitar spam
    trackMaxSpeed: 30,          // tiles/s: velocidade maxima aceita no rastreio (v4.8 era 15 e perdia dashers)
    // v8.3: o que fica PARADO no mundo (pellets) nao e inimigo. Nao olha tamanho, so movimento.
    paradoJanelaMs: 600,        // tempo observando um objeto antes de decidir que ele esta parado
    paradoMaxTiles: 0.15,       // andou menos que isso no mundo durante a janela = parado (inimigo mais lento do Central Core anda ~0,28 em 0,6 s)
    paradoMexeuTiles: 0.3,      // andou mais que isso = se mexe (volta a ser inimigo na hora)
    paradoMexeuVezes: 3,        // se mexeu 3 vezes = inimigo para sempre (dasher parado esperando nao vira pellet)
    paradoMexeuRapido: 0.8,     // tiles/s: so movimento mais rapido que isso conta para "inimigo para sempre"
    fastEnemyPad: 0.15,
    wallRepelWeight: 2.0,
    wallRepelRange: 0.75,
    wallIdleWeight: 1.5,        // v5.6: mesmo sem inimigo perto, nao fica colada na parede
    upgradeSpeedBuys: 16,       // compras de Speed (nivel 1 -> 17)
    upgradeRegenBuys: 2,        // compras de Regen (nivel 1 -> 3)
  };
  const centralCoreTraining = new URLSearchParams(window.location.search).get('train') === '1';
  const requestedProfile = new URLSearchParams(window.location.search).get('profile');
  const trainingProfile = centralCoreTraining && ['cautious', 'defensive', 'aggressive', 'aggressive_safe'].includes(requestedProfile)
    ? requestedProfile : 'baseline';
  if (trainingProfile === 'cautious') {
    Object.assign(CFG, {
      t1: 0.28,
      t2: 0.84,
      hardMargin: 0.38,
      softRange: 2.6,
      softWeight: 4.8,
      goalWeight: 8.5,
      aggression: 0.45,
    });
  } else if (trainingProfile === 'defensive') {
    Object.assign(CFG, {
      t1: 0.3,
      t2: 1.0,
      hardMargin: 0.5,
      softRange: 3.0,
      softWeight: 6.2,
      goalWeight: 7.5,
      aggression: 0.25,
      visionRadiusPadding: 0.28,
    });
  } else if (trainingProfile === 'aggressive') {
    Object.assign(CFG, {
      t1: 0.26,
      t2: 0.78,
      hardMargin: 0.30,
      softRange: 2.4,
      softWeight: 4.2,
      goalWeight: 13.0,
      aggression: 0.75,
      visionRadiusPadding: 0.15,
    });
  } else if (trainingProfile === 'aggressive_safe') {
    Object.assign(CFG, {
      t1: 0.27,
      t2: 0.80,
      hardMargin: 0.38,
      softRange: 2.7,
      softWeight: 5.2,
      goalWeight: 12.0,
      aggression: 0.70,
      visionRadiusPadding: 0.24,
    });
  }

  /* ====================================================================
   *  UTILITARIOS
   * ==================================================================== */
  const SQ = Math.SQRT1_2;
  const DIRS = [
    [0, 0], [1, 0], [SQ, SQ], [0, 1], [-SQ, SQ], [-1, 0], [-SQ, -SQ], [0, -1], [SQ, -SQ],
  ];

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function tri(x, L) {
    if (L <= 1e-6) return 0;
    const m = ((x % (2 * L)) + 2 * L) % (2 * L);
    return m < L ? m : 2 * L - m;
  }
  function closestOnRect(px, py, r) {
    return [clamp(px, r.x, r.x + r.w), clamp(py, r.y, r.y + r.h)];
  }

  /* ====================================================================
   *  ENTRADA - TECLADO VIRTUAL (WASD + setas)
   * ==================================================================== */
  const KEYMAP = {
    up:    { wasd: { code: 'KeyW', key: 'w', keyCode: 87 }, arrow: { code: 'ArrowUp',    key: 'ArrowUp',    keyCode: 38 } },
    left:  { wasd: { code: 'KeyA', key: 'a', keyCode: 65 }, arrow: { code: 'ArrowLeft',  key: 'ArrowLeft',  keyCode: 37 } },
    down:  { wasd: { code: 'KeyS', key: 's', keyCode: 83 }, arrow: { code: 'ArrowDown',  key: 'ArrowDown',  keyCode: 40 } },
    right: { wasd: { code: 'KeyD', key: 'd', keyCode: 68 }, arrow: { code: 'ArrowRight', key: 'ArrowRight', keyCode: 39 } },
  };
  /* Teclas de upgrade (1-5): velocidade, energia, regeneração, habilidade 1, habilidade 2.
   * Mantidas separadas do movimento para não soltar teclas WASD/setas ao gastar pontos. */
  const UPGRADE_KEYMAP = {
    '1': { code: 'Digit1', key: '1', keyCode: 49 },
    '2': { code: 'Digit2', key: '2', keyCode: 50 },
    '3': { code: 'Digit3', key: '3', keyCode: 51 },
    '4': { code: 'Digit4', key: '4', keyCode: 52 },
    '5': { code: 'Digit5', key: '5', keyCode: 53 },
  };

  const VK = {
    open: false,
    layout: 'wasd',
    el: null, keyEls: {},
    manual: new Set(),
  };
  try { const sv = JSON.parse(localStorage.getItem('evadesAI.vk') || '{}'); if (sv.layout) VK.layout = sv.layout; if (sv.open && !POP_MODE) VK.open = true; } catch (_) {}   // V8: nas 4 Jogadoras o teclado virtual fica escondido
  function saveVK() { try { localStorage.setItem('evadesAI.vk', JSON.stringify({ open: VK.open, layout: VK.layout })); } catch (_) {} }

  function gameCanvas() {
    let best = null, area = 0;
    for (const c of document.querySelectorAll('canvas')) {
      if (c === dbgCanvasRef()) continue;
      const a = c.width * c.height; if (a > area) { area = a; best = c; }
    }
    return best;
  }
  function dbgCanvasRef() { try { return dbgCanvas; } catch (_) { return null; } }

  function makeEvent(type, k, rep) {
    const e = new KeyboardEvent(type, {
      key: k.key, code: k.code, keyCode: k.keyCode, which: k.keyCode, charCode: 0, repeat: !!rep,   // v9.7: repetição marcada como no teclado de verdade
      bubbles: true, cancelable: true, composed: true, view: window,
    });
    try { Object.defineProperty(e, 'keyCode', { get: () => k.keyCode }); } catch (_) {}
    try { Object.defineProperty(e, 'which', { get: () => k.keyCode }); } catch (_) {}
    e.__evadesAI = true;
    return e;
  }
  function fireKey(type, k, rep) {
    if (Bridge.mode === 'windows') return;
    const target = gameCanvas() || document;
    try { target.dispatchEvent(makeEvent(type, k, rep)); } catch (_) {}
  }

  function variants(dir) {
    const m = KEYMAP[dir];
    if (VK.layout === 'wasd') return [m.wasd];
    if (VK.layout === 'arrow') return [m.arrow];
    return [m.wasd, m.arrow];
  }

  const held = new Set();
  const upgradeHeld = new Set();
  function press(dir) { for (const k of variants(dir)) fireKey('keydown', k); }
  function release(dir) {
    fireKey('keyup', KEYMAP[dir].wasd); fireKey('keyup', KEYMAP[dir].arrow);
  }

  /* Entrada de upgrade (teclas 1-5) — independente do movimento. */
  function pressUpgrade(num) {
    const k = UPGRADE_KEYMAP[num];
    if (!k) return;
    if (Bridge.mode === 'windows') return; // a ponte envia via Bridge.send()
    fireKey('keydown', k);
  }
  function releaseUpgrade(num) {
    const k = UPGRADE_KEYMAP[num];
    if (!k) return;
    if (Bridge.mode === 'windows') return;
    fireKey('keyup', k);
  }

  const Bridge = {
    mode: 'browser', socket: null, ready: false, armed: false, seq: 0,
    heartbeat: null, reason: 'Desconectado',
    connect(token) {
      this.disconnect();
      if (!token.trim()) { this.reason = 'Cole o codigo da janela Python.'; renderBridge(); return; }
      this.mode = 'windows';
      let socket;
      try { socket = new WebSocket('ws://127.0.0.1:8765'); }
      catch (_) { this.reason = 'Conexao local bloqueada pelo navegador.'; renderBridge(); return; }
      this.socket = socket; this.seq = 0; this.reason = 'Conectando...'; renderBridge();
      socket.addEventListener('open', () => {
        if (this.socket !== socket) return;
        socket.send(JSON.stringify({ type: 'auth', token: token.trim() }));
        token = '';
      });
      socket.addEventListener('message', event => {
        if (this.socket !== socket) return;
        let message; try { message = JSON.parse(event.data); } catch (_) { this.disconnect(); return; }
        if (message.type === 'ready') {
          this.ready = true; this.reason = 'Conectado; F8 no jogo para autorizar.';
          this.heartbeat = setInterval(() => this.send(), 100); this.send();
        } else if (message.type === 'status') {
          const wasArmed = this.armed;
          this.armed = message.armed === true; this.reason = String(message.reason || '');
          if (wasArmed && !this.armed) setEnabled(false);
        }
        renderBridge();
      });
      socket.addEventListener('error', () => {
        if (this.socket !== socket) return;
        this.reason = 'Abra a ponte Python; confira a permissao de rede local.'; renderBridge();
      });
      socket.addEventListener('close', () => {
        if (this.socket !== socket) return;
        this.ready = false; this.armed = false;
        if (this.heartbeat) clearInterval(this.heartbeat);
        this.heartbeat = null; this.socket = null;
        this.reason = 'Desconectado; abra a ponte e conecte novamente.';
        setEnabled(false); renderBridge();
      });
    },
    send() {
      if (!this.ready || this.socket?.readyState !== WebSocket.OPEN) return;
      if (this.socket.bufferedAmount > 1024) { this.disconnect(); return; }
      const moveKeys = this.mode === 'windows' && enabled && !document.hidden
        ? [...held].map(d => KEYMAP[d].wasd.key) : [];
      const upgKeys = this.mode === 'windows' && enabled && !document.hidden
        ? [...upgradeHeld] : [];
      const keys = [...moveKeys, ...upgKeys];
      try { this.socket.send(JSON.stringify({ type: 'state', keys, seq: ++this.seq })); }
      catch (_) { this.disconnect(); }
    },
    disconnect() {
      setEnabled(false);
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = null; this.ready = false; this.armed = false;
      const socket = this.socket; this.socket = null;
      if (socket) socket.close();
      this.reason = 'Desconectado'; renderBridge();
    },
  };
  let repeatTimer = null;
  function startRepeat() {
    if (repeatTimer || Bridge.mode === 'windows') return;
    repeatTimer = setInterval(() => { for (const d of held) for (const k of variants(d)) fireKey('keydown', k, true); }, 250);
  }
  function stopRepeat() { if (repeatTimer) { clearInterval(repeatTimer); repeatTimer = null; } }

  function setDirection(dx, dy) {
    const want = new Set();
    if (dx > 0.3) want.add('right'); else if (dx < -0.3) want.add('left');
    if (dy > 0.3) want.add('down'); else if (dy < -0.3) want.add('up');
    for (const d of [...held]) if (!want.has(d)) { release(d); held.delete(d); }
    for (const d of want) if (!held.has(d)) { press(d); held.add(d); }
    if (held.size) startRepeat(); else stopRepeat();
    Bridge.send(); renderVK();
  }
  function releaseAll() {
    setDirection(0, 0);
    for (const d of Object.keys(KEYMAP)) release(d);
    for (const num of Object.keys(UPGRADE_KEYMAP)) releaseUpgrade(num);
    upgradeHeld.clear();
    VK.manual.clear(); Bridge.send(); renderVK();
  }

  let vkSignature = '';
  function renderVK() {
    if (!VK.el) return;
    const signature = [VK.open, VK.layout, ...held, '|', ...VK.manual].join(':');
    if (signature === vkSignature) return;
    vkSignature = signature;
    if (vkFrame) vkFrame.style.display = VK.open ? 'block' : 'none';
    VK.el.style.display = VK.open ? 'grid' : 'none';
    for (const d of Object.keys(VK.keyEls)) {
      const on = held.has(d) || VK.manual.has(d);
      const el = VK.keyEls[d];
      el.style.background = on ? (VK.manual.has(d) ? '#3b82f6' : '#22c55e') : '#0009';
      el.style.transform = on ? 'scale(0.92)' : 'scale(1)';
      el.style.boxShadow = on ? '0 0 12px ' + (VK.manual.has(d) ? '#3b82f6' : '#22c55e') : '0 2px 4px #0006';
      const lbl = { up: ['W', '↑'], left: ['A', '←'], down: ['S', '↓'], right: ['D', '→'] }[d];
      el.textContent = VK.layout === 'arrow' ? lbl[1] : VK.layout === 'both' ? lbl[0] + lbl[1] : lbl[0];
    }
  }
  function buildVK() {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:16px;top:96px;z-index:2147483647;display:none;grid-template-columns:repeat(3,52px);grid-template-rows:repeat(2,52px);gap:6px;user-select:none;touch-action:none;font:bold 18px system-ui,sans-serif';
    const pos = { up: [2, 1], left: [1, 2], down: [2, 2], right: [3, 2] };
    for (const d of Object.keys(pos)) {
      const k = document.createElement('div');
      k.style.cssText = `grid-column:${pos[d][0]};grid-row:${pos[d][1]};display:flex;align-items:center;justify-content:center;color:#fff;border:1px solid #fff4;border-radius:10px;cursor:pointer;transition:background .06s,transform .06s`;
      const down = (e) => { e.preventDefault(); e.stopPropagation(); if (enabled || Bridge.mode === 'windows') return; VK.manual.add(d); press(d); renderVK(); };
      const up = (e) => { e.preventDefault(); if (!VK.manual.has(d)) return; VK.manual.delete(d); release(d); renderVK(); };
      k.addEventListener('pointerdown', down);
      k.addEventListener('pointerup', up);
      k.addEventListener('pointerleave', up);
      k.addEventListener('pointercancel', up);
      VK.keyEls[d] = k; box.appendChild(k);
    }
    const tag = document.createElement('div');
    tag.style.cssText = 'grid-column:1;grid-row:1;align-self:start;font:10px/1.2 system-ui;color:#fff;background:#000a;border-radius:6px;padding:3px 5px';
    tag.textContent = 'Teclado virtual';
    box.appendChild(tag);
    vkFrame = mountIsolated(box, 'Teclado WASD', false);
    VK.el = box; renderVK();
  }
  function setVKOpen(on) {
    VK.open = on; saveVK();
    if (!on) { releaseAll(); if (enabled) setEnabled(false); }
    renderVK(); if (typeof renderVKBtn === 'function') renderVKBtn();
  }

  /* ====================================================================
   *  ASSOCIACAO DE ALVOS COM FILTRO DE RUIDO
   * ==================================================================== */
  /* v8.3: cada objeto rastreado guarda quanto andou NO MUNDO (posicao relativa + movimento da Jogadora).
   * Pellets ficam parados no mundo; inimigos do evades se mexem. Novo na tela = inimigo ate provar o contrario. */
  function novoParado(c, now) { c.ox = 0; c.oy = 0; c.t0 = now; c.parado = false; c.mexeuN = 0; c.quietos = 0; }
  function seguirParado(c, q, dt, now, pvx, pvy, confiavel) {
    c.t0 = q.t0 || now; c.parado = !!q.parado; c.mexeuN = q.mexeuN | 0; c.quietos = q.quietos | 0;
    if (!confiavel) {
      // quadro sem medida confiavel do movimento da camera: pula este quadro (para um objeto parado
      // o que ele "andou" na tela e o que a camera andou se cancelam, entao nao perder nada importante)
      c.ox = q.ox || 0; c.oy = q.oy || 0; return;
    }
    c.ox = (q.ox || 0) + (c.x - q.x) + pvx * dt; c.oy = (q.oy || 0) + (c.y - q.y) + pvy * dt;
    const d = Math.hypot(c.ox, c.oy);
    const passou = Math.max(1, now - c.t0) / 1000;
    if (d > CFG.paradoMexeuTiles) {
      // andou de verdade: volta a ser inimigo na hora. Andou RAPIDO = conta para "inimigo para sempre"
      c.parado = false; c.quietos = 0; if (d / passou > CFG.paradoMexeuRapido) c.mexeuN++;
      c.ox = 0; c.oy = 0; c.t0 = now;
    } else if (now - c.t0 >= CFG.paradoJanelaMs) {
      // fim da janela: quem ja estava parado continua (so sai se andar); quem nao estava precisa ter andado quase nada
      const quieto = d < CFG.paradoMaxTiles;
      c.quietos = quieto ? c.quietos + 1 : 0;
      if (c.quietos >= 3 && c.mexeuN > 0) { c.mexeuN--; c.quietos = 0; }   // erro de rastreio antigo se apaga devagar
      c.parado = c.mexeuN < CFG.paradoMexeuVezes && (c.parado || quieto);
      c.ox = 0; c.oy = 0; c.t0 = now;
    }
  }
  function copiaRastro(c) {
    return { x: c.x, y: c.y, r: c.r, vx: c.vx, vy: c.vy, hasV: !!c.hasV, ox: c.ox, oy: c.oy, t0: c.t0, parado: !!c.parado, mexeuN: c.mexeuN | 0, quietos: c.quietos | 0 };
  }
  function trackTargets(cur, prev, prevT, now, pvx, pvy, confiavel = true) {
    const dt = prevT ? (now - prevT) / 1000 : 0;
    for (const c of cur) novoParado(c, now);
    if (!(dt > 0.008 && dt < 0.45 && prev.length)) {
      for (const c of cur) { c.vx = 0; c.vy = 0; c.hasV = false; }
      return;
    }
    const pairs = [];
    const maxMove = CFG.trackMaxSpeed * dt + 0.6;
    for (let i = 0; i < cur.length; i++) {
      const c = cur[i];
      c.vx = 0; c.vy = 0; c.hasV = false;
      for (let j = 0; j < prev.length; j++) {
        const q = prev[j];
        const rDiff = Math.abs(q.r - c.r);
        if (rDiff > Math.max(0.18, c.r * 0.4)) continue;
        const predX = q.x + ((q.vx || 0) - pvx) * dt;
        const predY = q.y + ((q.vy || 0) - pvy) * dt;
        const d = Math.hypot(predX - c.x, predY - c.y);
        if (d < maxMove) pairs.push({ i, j, score: d + rDiff * 1.4 });
      }
    }
    pairs.sort((a, b) => a.score - b.score);
    const usedC = new Set(), usedP = new Set();
    for (const p of pairs) {
      if (usedC.has(p.i) || usedP.has(p.j)) continue;
      usedC.add(p.i); usedP.add(p.j);
      const c = cur[p.i], q = prev[p.j];
      const ax = (c.x - q.x) / dt + pvx, ay = (c.y - q.y) / dt + pvy;
      if (Math.hypot(ax, ay) > CFG.trackMaxSpeed) continue; // descarta saltos de erro de rastreio
      seguirParado(c, q, dt, now, pvx, pvy, confiavel);
      c.vx = q.hasV ? q.vx * 0.65 + ax * 0.35 : ax;
      c.vy = q.hasV ? q.vy * 0.65 + ay * 0.35 : ay;
      c.hasV = true;
    }
  }

  /* ====================================================================
   *  PLANEJADOR (SOBREVIVENCIA + RITMO HUMANO + PROGRESSO)
   * ==================================================================== */
  /* Memoria do cerebro entre ticks (o brain.js le/escreve via M). */
  const M = { prevAction: 0, lastTurnAt: -Infinity, stuckUntil: 0, idleSince: 0, stalledSince: 0, lastGoalDist: Infinity };
  /* Auto-upgrade sequencial: Speed(1) -> 17, depois Regen(3) -> 3, depois habilidades 4/5 */
  let upgradeState = 'SPEED';        // 'SPEED' | 'REGEN' | 'ABILITIES' | 'DONE'
  let upgradeLastKeyAt = 0;          // timestamp da ultima tecla de upgrade enviada
  let upgradeAttr = { speedLvl: 0, regenLvl: 0, points: 0 };
  let upgradeAttrLastRead = 0;       // timestamp da ultima leitura de atributos
  const UPGRADE_KEY_COOLDOWN_MS = 350; // minimo entre teclas de upgrade
  let contextKey = '', progressSample = null;

  function resetMotion() {
    M.prevAction = 0; M.lastTurnAt = -Infinity;
    progressSample = null; M.stuckUntil = 0; M.idleSince = 0;
    M.stalledSince = 0; M.lastGoalDist = Infinity;
    Vision.prev = []; Vision.prevT = 0; Vision.lastCmd = [0, 0];
    Vision.travelDistance = 0; Vision.motion = { x: 0, y: 0, xValid: false, yValid: false };
    Vision.heading = { x: 1, y: 0 }; Vision.stalledSince = 0; Vision.lastHeadingChange = -Infinity;
    Capture.prev = []; Capture.prevT = 0; Capture.lastCmd = [0, 0];
  }

  function inRect(x, y, r, pad) {
    return x > r.x - pad && x < r.x + r.w + pad && y > r.y - pad && y < r.y + r.h + pad;
  }

  function sweptDistance(ax, ay, bx, by, ex0, ey0, ex1, ey1) {
    const rx = ax - ex0, ry = ay - ey0;
    const dx = bx - ax - (ex1 - ex0), dy = by - ay - (ey1 - ey0);
    const dd = dx * dx + dy * dy;
    const t = dd > 1e-10 ? clamp(-(rx * dx + ry * dy) / dd, 0, 1) : 0;
    return Math.hypot(rx + t * dx, ry + t * dy);
  }

  /* ====================================================================
   *  CEREBRO (brain.js) — carregado do servidor da IA EXAMINADORA
   *  O planejador (enemyTrack/plan) mora em brain.js. A Examinadora edita
   *  esse arquivo; o userscript baixa a versao nova, valida e troca a quente.
   *  Se a versao nova falhar, a anterior continua rodando.
   * ==================================================================== */
  const TRAINING_LIMITS = {
    hardMargin: [0.20, 0.70], softRange: [1.5, 3.5], softWeight: [2, 8], goalWeight: [7, 16],
    edgeWeight: [2, 6], edgeRange: [1.2, 2.5], reversePenalty: [0.5, 2.5], switchPenalty: [0.3, 1.2],
    aggression: [0.20, 0.85], t1: [0.18, 0.35], t2: [0.5, 1.1], visionRadiusPadding: [0.10, 0.35],
    fastEnemyPad: [0.0, 0.40], wallRepelWeight: [0.0, 6.0], wallRepelRange: [0.3, 1.5],
  };
  const BASE_LIMITED = {};
  for (const k of Object.keys(TRAINING_LIMITS)) BASE_LIMITED[k] = CFG[k];
  const FALLBACK_BRAIN = "// @brain-version 1\n/* =====================================================================\n *  CEREBRO DA IA JOGADORA (editavel pela IA EXAMINADORA)\n *\n *  Carregado pelo userscript via new Function('lib', codigo).\n *  REGRAS (o validador rejeita a mudanca se quebrar qualquer uma):\n *   1. So usar o que vem em `lib` e no `state` (100% derivado de pixels).\n *      Proibido: game, window, document, fetch, eval, Function, localStorage,\n *      WebSocket, setTimeout, setInterval, import, require, deathCounter, inMenu.\n *   2. OVERRIDES so aceita numeros dentro de TRAINING_LIMITS (servidor e\n *      userscript fazem clamp de novo).\n *   3. O arquivo precisa terminar com: return { OVERRIDES, plan };\n *   4. plan(state, now) devolve { action, dir, cost, costs, emergency, clearance }.\n *\n *  state = {\n *    p: { x:0, y:0, r:0.47, v:velocidadeEstimada },   // jogador no centro da camera\n *    enemies: [{ x, y, r, vx, vy, hasV }],            // tiles, relativo ao jogador\n *    goal: { x, y },                                  // direcao de avanco estimada\n *    wallProbe(x, y) -> true se o corpo do jogador em (x,y) bate em parede (pixels)\n *    bounds/enemyBounds/forbidden/safe: vazios no modo visao\n *  }\n *  M = memoria entre ticks: prevAction, lastTurnAt, stuckUntil, idleSince,\n *      stalledSince, lastGoalDist (o userscript zera ao trocar de area/morrer).\n * ===================================================================== */\n'use strict';\nconst { CFG, M, DIRS, clamp, tri, inRect, sweptDistance, closestOnRect } = lib;\n\n/* Valores que a examinadora pode ajustar (aplicados sobre o CFG do userscript). */\nconst OVERRIDES = {\n  t1: 0.22,\n  t2: 0.68,\n  hardMargin: 0.24,\n  softRange: 1.95,\n  softWeight: 3.6,\n  goalWeight: 10.5,\n  switchPenalty: 0.65,\n  edgeWeight: 3.2,\n  edgeRange: 1.85,\n  reversePenalty: 1.35,\n  aggression: 0.65,\n  visionRadiusPadding: 0.15,\n  fastEnemyPad: 0.15,\n  wallRepelWeight: 2.0,\n  wallRepelRange: 0.75,\n};\n/* O userscript aplica OVERRIDES no CFG com clamp em TRAINING_LIMITS. */\n\nfunction enemyTrack(state, steps) {\n  const horizon = steps * CFG.step;\n  const reach = state.p.v * horizon + tuned().softRange + state.p.r;\n  const candidates = state.enemies.filter(e => {\n    const radius = Math.max(e.r || 0, e.aura || 0);\n    return Math.hypot(e.x - state.p.x, e.y - state.p.y) <=\n      reach + radius + Math.hypot(e.vx || 0, e.vy || 0) * horizon;\n  });\n  const n = steps;\n  return candidates.map(e => {\n    const xs = new Float32Array(n + 1), ys = new Float32Array(n + 1);\n    const b = e.bounds || state.enemyBounds;\n    const lx = b ? b.x + e.r : 0, ly = b ? b.y + e.r : 0;\n    const wx = b ? b.w - 2 * e.r : 0, wy = b ? b.h - 2 * e.r : 0;\n    const bounce = b && e.x >= lx && e.x <= lx + wx && e.y >= ly && e.y <= ly + wy && wx > 0 && wy > 0;\n    for (let i = 0; i <= n; i++) {\n      const t = i * CFG.step;\n      xs[i] = bounce ? lx + tri(e.x - lx + e.vx * t, wx) : e.x + e.vx * t;\n      ys[i] = bounce ? ly + tri(e.y - ly + e.vy * t, wy) : e.y + e.vy * t;\n    }\n    return {\n      xs, ys, r: e.r + (Math.hypot(e.vx || 0, e.vy || 0) > state.p.v * 1.6 ? CFG.fastEnemyPad : 0), aura: e.aura || 0, auraKind: e.auraKind || null, slow: e.slow || 0,\n      lethal: e.lethal !== false, nuisance: !!e.nuisance, killsInSafe: !!e.killsInSafe,\n    };\n  });\n}\n\nfunction tuned() {\n  const a = clamp(CFG.aggression, 0, 1);\n  return {\n    goalWeight: CFG.goalWeight * (0.85 + a * 0.55),\n    softWeight: CFG.softWeight * (1.25 - a * 0.5),\n    softRange: CFG.softRange * (1.15 - a * 0.3),\n    idlePenalty: CFG.idlePenalty * (0.85 + a * 0.65),\n  };\n}\n\nfunction plan(state, now = performance.now()) {\n  const { p, bounds, goal } = state;\n  const K = tuned();\n  const speedRatio = clamp(p.v / 6.5, 0.3, 2.5);\n  const marginScale = clamp(1 + (1 - speedRatio) * 0.5, 1, 1.8);\n  const dynHardMargin = CFG.hardMargin * marginScale;\n  const dynSoftRange = K.softRange * marginScale;\n  const n1 = Math.round(CFG.t1 / CFG.step);\n  const baseN2 = Math.round(CFG.t2 / CFG.step);\n  const threatRange = p.v * (CFG.t1 + CFG.t2) + dynSoftRange + p.r;\n  const extendLookahead = state.enemies.some(e =>\n    e.lethal !== false && (e.r || 0) >= 3 &&\n    Math.hypot(e.x - p.x, e.y - p.y) <= threatRange + (e.r || 0)\n  );\n  const n2 = extendLookahead ? Math.max(baseN2, Math.round(1.4 / CFG.step)) : baseN2;\n  const tracks = enemyTrack(state, n1 + n2);\n  const reach = p.v * (CFG.t1 + CFG.t2) + dynSoftRange + p.r;\n  const relevant = tracks.filter(T => {\n    const R = Math.max(T.lethal || T.nuisance ? T.r : 0, T.aura);\n    for (let i = 0; i < T.xs.length; i += 2) {\n      if (Math.hypot(T.xs[i] - p.x, T.ys[i] - p.y) < reach + R) return true;\n    }\n    return false;\n  });\n  const lethalNear = relevant.some(T => T.lethal);\n  const laneY = bounds ? bounds.y + bounds.h / 2 : null;\n  const turnCost = (a, b) => {\n    if (a === b) return 0;\n    if (a === 0 || b === 0) return CFG.switchPenalty * CFG.idleTurnFactor;\n    const dot = DIRS[a][0] * DIRS[b][0] + DIRS[a][1] * DIRS[b][1];\n    return CFG.switchPenalty * (1 - dot) + (dot < -0.5 ? CFG.reversePenalty : 0);\n  };\n  const safeAt = (x, y) => state.safe?.some(z => inRect(x, y, z, -p.r - 0.05));\n  const gR = state.goalRect || null;\n  const goalDist = (x, y) => {\n    if (gR) { const [cx, cy] = closestOnRect(x, y, gR); return Math.hypot(x - cx, y - cy); }\n    return goal ? Math.hypot(x - goal.x, y - goal.y) : 0;\n  };\n  const arrivedAt = (x, y) => gR ? inRect(x, y, gR, 0) : (goal ? Math.hypot(x - goal.x, y - goal.y) < 0.3 : false);\n  const nTot = n1 + n2;\n  const arriveBonus = K.goalWeight * p.v;\n\n  const curGoalDist = goal\n    ? (Number.isFinite(state.travelDistance) ? -state.travelDistance : goalDist(p.x, p.y))\n    : 0;\n  if (goal) {\n    if (M.lastGoalDist - curGoalDist > 0.30) {\n      M.stalledSince = 0;\n      M.lastGoalDist = curGoalDist;\n    } else {\n      if (!M.stalledSince) M.stalledSince = now;\n      if (M.lastGoalDist === Infinity) M.lastGoalDist = curGoalDist;\n    }\n  }\n  const noProgress = !!(goal && M.stalledSince && (now - M.stalledSince > CFG.noProgressWindowMs));\n\n  function leg(x, y, action, steps, offset) {\n    const [ux, uy] = DIRS[action];\n    let cost = 0, clearance = Infinity, blocked = 0, sf = 1, arrived = false;\n    for (let s = 1; s <= steps; s++) {\n      const oldX = x, oldY = y;\n      let nx = x + ux * p.v * sf * CFG.step, ny = y + uy * p.v * sf * CFG.step;\n      if (bounds) {\n        nx = clamp(nx, bounds.x + p.r, bounds.x + bounds.w - p.r);\n        ny = clamp(ny, bounds.y + p.r, bounds.y + bounds.h - p.r);\n      }\n      if (state.wallProbe && state.wallProbe(nx, ny)) {\n        if (!state.wallProbe(nx, y)) ny = y;\n        else if (!state.wallProbe(x, ny)) nx = x;\n        else { nx = x; ny = y; }\n      }\n      if (action !== 0 && Math.hypot(nx - x, ny - y) < p.v * sf * CFG.step * 0.15) blocked++;\n      x = nx; y = ny;\n      const idx = offset + s, urgency = 1 + (1 - idx / (n1 + n2));\n      if (arrivedAt(x, y)) {\n        arrived = true; cost -= arriveBonus * (nTot - idx) * CFG.step; break;\n      }\n      if (goal) cost += goalDist(x, y) * K.goalWeight * (noProgress ? 0.25 : 0.16) * CFG.step;\n      const inSafe = safeAt(oldX, oldY) && safeAt(x, y);\n      sf = 1;\n      let slowedHere = false;\n      if (!inSafe) for (const T of relevant) {\n        if (T.aura > 0 && T.auraKind !== 'good') {\n          const da = Math.hypot(x - T.xs[idx], y - T.ys[idx]) - p.r;\n          if (da < T.aura) {\n            const depth = clamp((T.aura - da) / Math.max(0.25, T.aura), 0.15, 1.3);\n            if (T.auraKind === 'move') {\n              slowedHere = true;\n              cost += CFG.auraWeight * depth * (lethalNear ? CFG.auraDangerMul : 1) * CFG.step;\n            } else cost += CFG.auraMildWeight * depth * CFG.step;\n            if (T.slow > 0) sf = Math.min(sf, clamp(1 - T.slow, 0.15, 1));\n            else if (T.auraKind === 'move') sf = Math.min(sf, 0.65);\n          }\n        }\n      }\n      const riskMul = slowedHere ? CFG.slowedRiskMul : 1;\n      for (const T of relevant) {\n        if (T.lethal && (!inSafe || T.killsInSafe)) {\n          const d = sweptDistance(oldX, oldY, x, y, T.xs[idx - 1], T.ys[idx - 1], T.xs[idx], T.ys[idx]) - T.r - p.r;\n          clearance = Math.min(clearance, d);\n          const localSoft = (T.r < 0.35 ? dynSoftRange * 0.9 : dynSoftRange) * riskMul;\n          if (d < dynHardMargin) cost += CFG.collisionCost * urgency;\n          else if (d < localSoft) cost += K.softWeight * riskMul * ((localSoft - d) / localSoft) ** 2 * urgency * CFG.step;\n        } else if (T.nuisance && !inSafe) {\n          const d = sweptDistance(oldX, oldY, x, y, T.xs[idx - 1], T.ys[idx - 1], T.xs[idx], T.ys[idx]) - T.r - p.r;\n          if (d < dynHardMargin) cost += 45 * urgency;\n          else if (d < dynSoftRange * 0.6) cost += K.softWeight * 0.5 * ((dynSoftRange * 0.6 - d) / (dynSoftRange * 0.6)) ** 2 * CFG.step;\n        }\n      }\n      if (cost >= CFG.collisionCost) return { x, y, cost, clearance, blocked, arrived };\n      for (const f of state.forbidden || []) {\n        const [fx, fy] = closestOnRect(x, y, f);\n        if (Math.hypot(x - fx, y - fy) < p.r || inRect(x, y, f, 0)) cost += CFG.collisionCost;\n      }\n      if (cost >= CFG.collisionCost) return { x, y, cost, clearance, blocked, arrived };\n      if (!bounds && state.wallProbe && lethalNear && CFG.wallRepelWeight > 0 && (s & 1) === 0) {\n        const R = CFG.wallRepelRange;\n        let hits = 0;\n        if (state.wallProbe(x + R, y)) hits++;\n        if (state.wallProbe(x - R, y)) hits++;\n        if (state.wallProbe(x, y + R)) hits++;\n        if (state.wallProbe(x, y - R)) hits++;\n        cost += CFG.wallRepelWeight * (hits / 4) * 2 * CFG.step;\n      }\n      if (bounds && lethalNear && !safeAt(x, y)) {\n        const gap = Math.min(x - bounds.x - p.r, bounds.x + bounds.w - x - p.r, y - bounds.y - p.r, bounds.y + bounds.h - y - p.r);\n        const nearExit = goal && goalDist(x, y) < 2;\n        const R = Math.min(CFG.edgeRange, bounds.h / 3);\n        if (!nearExit && gap < R) cost += CFG.edgeWeight * ((R - gap) / R) ** 2 * CFG.step;\n        if (!nearExit && laneY !== null && bounds.h > 4) cost += CFG.laneWeight * (Math.abs(y - laneY) / (bounds.h / 2)) ** 2 * CFG.step;\n      }\n    }\n    cost += blocked * CFG.step * 12;\n    if (action === 0) cost += (K.idlePenalty + (noProgress ? CFG.noProgressPenalty : 0)) * steps * CFG.step;\n    if (noProgress && ux < -0.1) cost += CFG.noProgressPenalty * 0.45 * steps * CFG.step;\n    return { x, y, cost, clearance, blocked, arrived };\n  }\n\n  const costs = [], first = [];\n  let bestA = 0, bestCost = Infinity;\n  for (let a = 0; a < DIRS.length; a++) {\n    const l1 = leg(p.x, p.y, a, n1, 0); first[a] = l1;\n    let inner = Infinity;\n    const d0 = goal ? goalDist(p.x, p.y) : 0;\n    if (l1.cost >= CFG.collisionCost) inner = CFG.collisionCost;\n    else if (l1.arrived) inner = goal ? -K.goalWeight * d0 : 0;\n    else for (let b = 0; b < DIRS.length; b++) {\n      const l2 = leg(l1.x, l1.y, b, n2, n1);\n      const progressCost = goal ? K.goalWeight * ((l2.arrived ? 0 : goalDist(l2.x, l2.y)) - d0) : 0;\n      inner = Math.min(inner, l2.cost + progressCost + turnCost(a, b));\n    }\n    costs[a] = l1.cost + inner + turnCost(M.prevAction, a);\n    if (now < M.stuckUntil && a === M.prevAction) costs[a] += 4;\n    if (costs[a] < bestCost) { bestCost = costs[a]; bestA = a; }\n  }\n\n  const old = first[M.prevAction];\n  const emergency = old.clearance < dynHardMargin || old.cost >= CFG.collisionCost || old.blocked > n1 / 2;\n  const gain = costs[M.prevAction] - bestCost;\n  if (M.prevAction !== 0 && bestA !== M.prevAction && !emergency && now >= M.stuckUntil &&\n      (now - M.lastTurnAt < CFG.holdMs || gain < CFG.turnThreshold)) bestA = M.prevAction;\n\n  if (goal && !emergency && (M.prevAction === 0 || now - M.lastTurnAt >= CFG.holdMs)) {\n    let tx, ty;\n    if (gR) [tx, ty] = closestOnRect(p.x, p.y, gR); else { tx = goal.x; ty = goal.y; }\n    const vx = tx - p.x, vy = ty - p.y, vl = Math.hypot(vx, vy);\n    if (vl > 0.05) {\n      let direct = 0, bestDot = -2;\n      for (let a = 1; a < DIRS.length; a++) {\n        const d = (DIRS[a][0] * vx + DIRS[a][1] * vy) / vl;\n        if (d > bestDot) { bestDot = d; direct = a; }\n      }\n      const f = first[direct];\n      const free = f.blocked === 0 && f.clearance > dynSoftRange * 0.75 && costs[direct] < CFG.collisionCost * 0.5;\n      if (free && bestA !== direct && costs[direct] - bestCost < CFG.directTolerance) bestA = direct;\n    }\n  }\n\n  if (bestA === 0) { if (!M.idleSince) M.idleSince = now; } else M.idleSince = 0;\n  if ((bestA === 0 || noProgress) && goal && M.idleSince && now - M.idleSince > CFG.maxIdleMs) {\n    let alt = 0, altCost = Infinity;\n    for (let a = 1; a < DIRS.length; a++) {\n      const bonus = noProgress && DIRS[a][0] > 0 ? -2.2 : 0;\n      const c = costs[a] + bonus;\n      if (first[a].clearance > dynHardMargin * 1.45 && costs[a] < CFG.collisionCost * 0.5 && c < altCost) { alt = a; altCost = c; }\n    }\n    if (alt) bestA = alt;\n  }\n  return { action: bestA, dir: DIRS[bestA], cost: costs[bestA], costs, emergency, clearance: first[bestA].clearance };\n}\n\nreturn { OVERRIDES, plan };\n";
  const BRAIN_FORBIDDEN = /\b(game|window|document|globalThis|self|top|parent|fetch|XMLHttpRequest|eval|Function|import|require|localStorage|sessionStorage|indexedDB|WebSocket|Worker|setTimeout|setInterval|deathCounter|inMenu|process|constructor|prototype|__proto__)\b/;
  const stripComments = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  function applyOverrides(over) {
    for (const k of Object.keys(TRAINING_LIMITS)) CFG[k] = BASE_LIMITED[k];
    const applied = {};
    for (const [k, v] of Object.entries(over || {})) {
      const lim = TRAINING_LIMITS[k];
      if (!lim || typeof v !== 'number' || !Number.isFinite(v)) continue;
      CFG[k] = clamp(v, lim[0], lim[1]); applied[k] = CFG[k];
    }
    return applied;
  }

  const Brain = {
    version: -1, source: '', impl: null, lastError: '', overrides: {},
    compile(code) {
      const bad = stripComments(code).match(BRAIN_FORBIDDEN);
      if (bad) throw new Error('token proibido no brain: ' + bad[0]);
      const out = new Function('lib', code)({ CFG, M, DIRS, clamp, tri, inRect, sweptDistance, closestOnRect });
      if (!out || typeof out.plan !== 'function') throw new Error('brain nao retornou plan()');
      return out;
    },
    install(code, version, source) {
      const out = this.compile(code);
      const savedCfg = { ...CFG }, savedM = { ...M };
      try {
        applyOverrides(out.OVERRIDES);
        const probe = out.plan({
          p: { x: 0, y: 0, r: 0.47, v: 5 }, enemies: [{ x: 2, y: 0.2, r: 0.5, vx: -7, vy: 0, hasV: true }],
          goal: { x: 40, y: 0 }, bounds: null, enemyBounds: null, forbidden: [], safe: [], wallProbe: () => false,
        }, performance.now());
        if (!probe || !(probe.action >= 0 && probe.action < DIRS.length) || !Array.isArray(probe.costs)) throw new Error('plan() devolveu formato invalido');
      } catch (e) { Object.assign(CFG, savedCfg); Object.assign(M, savedM); throw e; }
      Object.assign(M, savedM);
      this.impl = out; this.version = version; this.source = source; this.lastError = '';
      this.overrides = applyOverrides(out.OVERRIDES);
      console.info('[Evades AI] cerebro v' + version + ' instalado (' + source + ')');
    },
    plan(s, now) { return this.impl.plan(s, now); },
    async poll() {
      try {
        const r = await fetch(location.origin + '/api/brain?have=' + this.version, { cache: 'no-store' });
        if (!r.ok) return;
        const j = await r.json();
        if (!j || typeof j.code !== 'string' || j.version === this.version) return;
        try { this.install(j.code, j.version, 'servidor'); }
        catch (e) {
          this.lastError = String(e && e.message || e);
          fetch(location.origin + '/api/brain-error', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ version: j.version, error: this.lastError }) }).catch(() => {});
          this.version = j.version; // nao tenta de novo a mesma versao quebrada
        }
      } catch (_) { /* servidor fora do ar: segue com o cerebro atual */ }
    },
    startPolling() { this.poll(); setInterval(() => this.poll(), 3000); },
  };
  try { Brain.install(FALLBACK_BRAIN, 0, 'embutido'); }
  catch (e) { console.error('[Evades AI] cerebro embutido invalido', e); }

  function plan(state, now = performance.now()) { return Brain.plan(state, now); }

  /* Modulo de VISAO editavel (vision.js): recebe so pixels, devolve inimigos e paredes. */
  const FALLBACK_VISION = "/* =====================================================================\n *  VISAO DA IA JOGADORA (editavel pela IA EXAMINADORA)\n *\n *  Recebe SO os pixels da tela (RGBA) e devolve onde estao os inimigos e\n *  as paredes. Carregado pelo userscript via new Function('lib', codigo).\n *  REGRAS (o validador rejeita a mudanca se quebrar qualquer uma):\n *   1. Usar so `lib` e os argumentos (pixels). Proibido: game, window,\n *      document, fetch, eval, Function, localStorage, WebSocket, setTimeout,\n *      setInterval, import, require, deathCounter, inMenu.\n *   2. O arquivo precisa terminar com: return { VCFG, detect, wallProbeFactory };\n *   3. detect(f, ppt) -> [{ cx, cy, r }] em pixels do quadro f.\n *      f = { data: Uint8ClampedArray RGBA, w, h }; ppt = pixels por tile.\n *   4. wallProbeFactory(f, ppt, cx, cy) -> (tx, ty) => true se o corpo do\n *      jogador (raio 0.47 tile) em (tx, ty) tiles do centro bate em parede.\n *   5. Precisa rodar em poucos ms (o teste mede o tempo).\n *\n *  Cores do Evades (sandbox Ravel):\n *   chao branco ~(248,248,248), linhas da grade ~(224..232), zona segura\n *   cinza ~(192,192,192), FORA DA AREA/parede ~(48..56) cinza escuro,\n *   faixa de saida amarela, auras claras (rosa/azul) com luma > 190.\n *   Inimigos: cinza ~(144) com borda escura, preto ~(0..32), azul escuro\n *   ~(0,56,96), roxo, laranja, verde, azul claro, vermelho...\n * ===================================================================== */\n'use strict';\nconst { SQ } = lib;\n\n/* Valores que a examinadora pode ajustar. */\nconst VCFG = {\n  floorLuma: 170,        // cinza claro sem cor acima disso = chao/grade/zona segura\n  floorChroma: 20,\n  auraLuma: 190,         // muito claro e pouco saturado = aura/chao colorido (nao e inimigo)\n  auraChroma: 90,\n  outsideLo: 38,         // faixa de luma da cor \"fora da area\" (parede)\n  outsideHi: 64,\n  outsideChroma: 12,\n  erode: 0,              // 1 = remove linhas finas de 1px antes de agrupar\n  minTiles: 0.14,        // raio minimo de inimigo (tiles)\n  maxTiles: 4.5,         // raio maximo de inimigo (tiles)\n  maxFillAspect: 1.35,   // componente cheio e comprido = faixa/retangulo, nao inimigo\n  stripFill: 0.85,       // ...com preenchimento acima disso (2 bolas encostadas ~0.78)\n  rectFill: 0.9,         // componente que preenche > 90% da caixa = retangulo\n  roundMin: 0.55,        // fracao minima do anel em volta que nao e inimigo (circulo isolado ~1, faixa ~0.3)\n  peakMerge: 0.9,        // pico dentro de 90% do raio de um circulo ja aceito = mesmo inimigo\n  wallMargin: 0.12,\n  colorEdge: 40,         // v2: diferenca de cor (0-255) que separa dois objetos encostados\n  outline: 1,            // v2: pixels de contorno escuro somados ao raio\n  fitMinRays: 9,         // v2: pontas de borda real necessarias (de 24) para aceitar um circulo\n  fitMaxErr: 0.1,        // v2: erro maximo do ajuste de circulo (fracao do raio)\n  fitMinInside: 0.8,     // v2: fracao do miolo do circulo que precisa ser do mesmo inimigo\n  rescueMinTiles: 0.3,   // v2: o resgate so acrescenta inimigos com raio >= isso (tiles)\n  rescueBigTiles: 0.8,   // v2: abaixo disso o resgate exige circulo limpo (sem descartar pontas)\n  rescueScale: 2,        // v2: resgate roda em 1/2 da resolucao (1 = resolucao cheia, mais lento)\n};\n\nfunction isOutside(r, g, b) {\n  const hi = Math.max(r, g, b), lo = Math.min(r, g, b);\n  const l = 0.299 * r + 0.587 * g + 0.114 * b;\n  return hi - lo < VCFG.outsideChroma && l >= VCFG.outsideLo && l <= VCFG.outsideHi;\n}\n\nfunction isEnemyPixel(r, g, b) {\n  const hi = Math.max(r, g, b), lo = Math.min(r, g, b), chroma = hi - lo;\n  const l = 0.299 * r + 0.587 * g + 0.114 * b;\n  if (l >= VCFG.floorLuma && chroma < VCFG.floorChroma) return false;   // chao, grade, zona segura\n  if (l > VCFG.auraLuma && chroma <= VCFG.auraChroma) return false;     // auras claras\n  if (isOutside(r, g, b)) return false;                                  // fora da area / parede\n  return true;\n}\n\nlet BUF1 = null;\n/* 1) marca pixels \"de inimigo\"; 2) separa componentes e descarta retangulos (faixas, HUD);\n * 3) mapa de distancia ate a borda: cada pico vira um circulo (separa inimigos encostados). */\nfunction detectBase(f, ppt) {\n  const { data, w, h } = f, n = w * h;\n  if (!BUF1 || BUF1.n !== n) BUF1 = { n, raw: new Uint8Array(n), mask: new Uint8Array(n), comp: new Int32Array(n), dt: new Uint16Array(n), stack: new Int32Array(n) };\n  const { raw, mask, comp, dt, stack } = BUF1;\n  for (let p = 0, i = 0; p < n; p++, i += 4) raw[p] = isEnemyPixel(data[i], data[i + 1], data[i + 2]) ? 1 : 0;\n  if (VCFG.erode >= 1) {\n    mask.fill(0);\n    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {\n      const p = y * w + x;\n      if (raw[p] && raw[p - 1] && raw[p + 1] && raw[p - w] && raw[p + w]) mask[p] = 1;\n    }\n  } else mask.set(raw);\n  const grow = VCFG.erode >= 1 ? 1 : 0;\n  const rmin = VCFG.minTiles * ppt, rmax = VCFG.maxTiles * ppt;\n  // componentes: descarta retangulos cheios e coisas pequenas demais\n  comp.fill(0);\n  let id = 0;\n  for (let s = 0; s < n; s++) {\n    if (!mask[s] || comp[s]) continue;\n    id++;\n    let sp = 0, cnt = 0, minx = w, maxx = 0, miny = h, maxy = 0;\n    stack[sp++] = s; comp[s] = id;\n    const members = [];\n    while (sp) {\n      const c = stack[--sp], cx = c % w, cy = (c / w) | 0; cnt++; members.push(c);\n      if (cx < minx) minx = cx; if (cx > maxx) maxx = cx;\n      if (cy < miny) miny = cy; if (cy > maxy) maxy = cy;\n      if (cx > 0 && mask[c - 1] && !comp[c - 1]) { comp[c - 1] = id; stack[sp++] = c - 1; }\n      if (cx < w - 1 && mask[c + 1] && !comp[c + 1]) { comp[c + 1] = id; stack[sp++] = c + 1; }\n      if (cy > 0 && mask[c - w] && !comp[c - w]) { comp[c - w] = id; stack[sp++] = c - w; }\n      if (cy < h - 1 && mask[c + w] && !comp[c + w]) { comp[c + w] = id; stack[sp++] = c + w; }\n    }\n    const bw = maxx - minx + 1, bh = maxy - miny + 1;\n    const fill = cnt / (bw * bh), aspect = Math.max(bw, bh) / Math.min(bw, bh);\n    const rect = (fill > VCFG.stripFill && aspect > VCFG.maxFillAspect) || fill > VCFG.rectFill;\n    const tiny = bw < 2 * rmin * 0.7 || bh < 2 * rmin * 0.7;\n    if (rect || tiny) for (const c of members) mask[c] = 0;\n  }\n  // mapa de distancia (chanfro 3-4) ate o pixel mais proximo fora da mascara\n  for (let p = 0; p < n; p++) dt[p] = mask[p] ? 60000 : 0;\n  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {\n    const p = y * w + x; if (!dt[p]) continue;\n    let v = dt[p];\n    if (x === 0 || y === 0) v = 3;\n    else {\n      v = Math.min(v, dt[p - 1] + 3, dt[p - w] + 3, dt[p - w - 1] + 4);\n      if (x < w - 1) v = Math.min(v, dt[p - w + 1] + 4);\n    }\n    dt[p] = v;\n  }\n  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {\n    const p = y * w + x; if (!dt[p]) continue;\n    let v = dt[p];\n    if (x === w - 1 || y === h - 1) v = Math.min(v, 3);\n    else {\n      v = Math.min(v, dt[p + 1] + 3, dt[p + w] + 3, dt[p + w + 1] + 4);\n      if (x > 0) v = Math.min(v, dt[p + w - 1] + 4);\n    }\n    dt[p] = v;\n  }\n  // picos locais -> circulos (maior primeiro; pico dentro de um circulo aceito e ignorado)\n  const minD = Math.max(3, Math.round(rmin * 3)), peaks = [];\n  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {\n    const p = y * w + x, v = dt[p];\n    if (v < minD) continue;\n    if (v < dt[p - 1] || v < dt[p + 1] || v < dt[p - w] || v < dt[p + w] ||\n        v < dt[p - w - 1] || v < dt[p - w + 1] || v < dt[p + w - 1] || v < dt[p + w + 1]) continue;\n    peaks.push(p);\n  }\n  peaks.sort((a, b) => dt[b] - dt[a]);\n  const out = [];\n  for (const p of peaks) {\n    const r = dt[p] / 3 + 0.5 + grow;\n    if (r > rmax) continue;\n    const cx = p % w, cy = (p / w) | 0;\n    let inside = false;\n    for (const o of out) { const dx = o.cx - cx, dy = o.cy - cy; if (dx * dx + dy * dy < (o.r * VCFG.peakMerge) ** 2) { inside = true; break; } }\n    if (inside) continue;\n    // redondo? um anel logo fora do circulo deve ser quase todo \"nao inimigo\"\n    // (faixas e bordas continuam dos dois lados e sao descartadas aqui)\n    let freeN = 0;\n    for (let k = 0; k < 24; k++) {\n      const a = k * Math.PI / 12, x = Math.round(cx + Math.cos(a) * (r + 2)), y = Math.round(cy + Math.sin(a) * (r + 2));\n      if (x < 0 || y < 0 || x >= w || y >= h || !mask[y * w + x]) freeN++;\n    }\n    if (freeN / 24 < VCFG.roundMin) continue;\n    out.push({ cx, cy, r });\n    if (out.length > 120) break;\n  }\n  return out;\n}\n\n\n/* v2: circulo que melhor passa por m pontos (minimos quadrados algebrico). */\nfunction fitCircle(xs, ys, m, px, py) {\n  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0;\n  for (let i = 0; i < m; i++) {\n    const x = xs[i] - px, y = ys[i] - py, z = x * x + y * y;\n    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z; sz += z;\n  }\n  const A = [[sxx, sxy, sx, -sxz], [sxy, syy, sy, -syz], [sx, sy, m, -sz]];\n  for (let c = 0; c < 3; c++) {\n    let piv = c; for (let r2 = c + 1; r2 < 3; r2++) if (Math.abs(A[r2][c]) > Math.abs(A[piv][c])) piv = r2;\n    if (Math.abs(A[piv][c]) < 1e-9) return null;\n    const t = A[c]; A[c] = A[piv]; A[piv] = t;\n    for (let r2 = 0; r2 < 3; r2++) if (r2 !== c) { const f2 = A[r2][c] / A[c][c]; for (let k = c; k < 4; k++) A[r2][k] -= f2 * A[c][k]; }\n  }\n  const D = A[0][3] / A[0][0], E = A[1][3] / A[1][1], F = A[2][3] / A[2][2];\n  const ocx = -D / 2, ocy = -E / 2, rr = ocx * ocx + ocy * ocy - F;\n  if (!(rr > 0)) return null;\n  const r = Math.sqrt(rr), cx = px + ocx, cy = py + ocy;\n  let err = 0;\n  for (let i = 0; i < m; i++) { const e = Math.hypot(xs[i] - cx, ys[i] - cy) - r; err += e * e; }\n  return { cx, cy, r, err: Math.sqrt(err / m) / Math.max(r, 1) };\n}\n\nlet BUF = null;\n/* v2 (atualizacao v5.5): separa por COR, nao so por \"e inimigo ou nao\".\n * Antes, um inimigo gigante encostado na HUD, em outro inimigo de outra cor ou na\n * borda da tela virava uma mancha so e era descartado: a Jogadora nao via o gigante.\n * 1) marca pixels \"de inimigo\"; 2) agrupa vizinhos so se a cor for parecida\n *    (gigante cinza != HUD escura != faixa amarela) e descarta retangulos;\n * 3) mapa de distancia ate a borda do grupo: cada pico vira um circulo;\n * 4) confirma o circulo olhando um anel logo fora dele (cor diferente = borda real). */\nfunction cdist(d, a, b) {\n  return Math.max(Math.abs(d[a] - d[b]), Math.abs(d[a + 1] - d[b + 1]), Math.abs(d[a + 2] - d[b + 2]));\n}\nfunction detectRescue(f, ppt, base) {\n  const { data, w, h } = f, n = w * h;\n  if (!BUF || BUF.n !== n) BUF = { n, raw: new Uint8Array(n), mask: new Uint8Array(n), comp: new Int32Array(n), dt: new Uint16Array(n), stack: new Int32Array(n), occ: new Uint8Array(n) };\n  const { raw, mask, comp, dt, stack, occ } = BUF;\n  for (let p = 0, i = 0; p < n; p++, i += 4) raw[p] = isEnemyPixel(data[i], data[i + 1], data[i + 2]) ? 1 : 0;\n  if (VCFG.erode >= 1) {\n    mask.fill(0);\n    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {\n      const p = y * w + x;\n      if (raw[p] && raw[p - 1] && raw[p + 1] && raw[p - w] && raw[p + w]) mask[p] = 1;\n    }\n  } else mask.set(raw);\n  occ.fill(0);\n  const grow = VCFG.erode >= 1 ? 1 : 0;\n  const rmin = VCFG.minTiles * ppt, rmax = VCFG.maxTiles * ppt, E = VCFG.colorEdge;\n  // grupos de cor parecida: descarta retangulos (HUD, faixas, celulas da faixa amarela) e coisas pequenas\n  comp.fill(0);\n  let id = 0;\n  const members = [];\n  for (let s = 0; s < n; s++) {\n    if (!mask[s] || comp[s]) continue;\n    id++;\n    let sp = 0, cnt = 0, minx = w, maxx = 0, miny = h, maxy = 0;\n    stack[sp++] = s; comp[s] = id; members.length = 0;\n    while (sp) {\n      const c = stack[--sp], cx = c % w, cy = (c / w) | 0, ci = c * 4; cnt++; members.push(c);\n      if (cx < minx) minx = cx; if (cx > maxx) maxx = cx;\n      if (cy < miny) miny = cy; if (cy > maxy) maxy = cy;\n      if (cx > 0 && mask[c - 1] && !comp[c - 1] && cdist(data, ci, ci - 4) <= E) { comp[c - 1] = id; stack[sp++] = c - 1; }\n      if (cx < w - 1 && mask[c + 1] && !comp[c + 1] && cdist(data, ci, ci + 4) <= E) { comp[c + 1] = id; stack[sp++] = c + 1; }\n      if (cy > 0 && mask[c - w] && !comp[c - w] && cdist(data, ci, ci - 4 * w) <= E) { comp[c - w] = id; stack[sp++] = c - w; }\n      if (cy < h - 1 && mask[c + w] && !comp[c + w] && cdist(data, ci, ci + 4 * w) <= E) { comp[c + w] = id; stack[sp++] = c + w; }\n    }\n    const bw = maxx - minx + 1, bh = maxy - miny + 1;\n    const fill = cnt / (bw * bh), aspect = Math.max(bw, bh) / Math.min(bw, bh);\n    const rect = (fill > VCFG.stripFill && aspect > VCFG.maxFillAspect) || (fill > VCFG.rectFill && bw * bh > 16);\n    const tiny = bw < 2 * rmin * 0.7 || bh < 2 * rmin * 0.7;\n    if (rect || tiny) for (const c of members) { mask[c] = 0; if (rect && bw * bh > 4 * rmin * rmin) occ[c] = 1; }\n  }\n  // mapa de distancia (chanfro 3-4): zero fora da mascara E na fronteira entre grupos de cores diferentes.\n  // A borda da tela NAO zera: inimigo cortado pela borda continua com o raio certo.\n  for (let p = 0; p < n; p++) {\n    if (occ[p]) { dt[p] = 60000; continue; }      // HUD/faixa na frente: tapa o inimigo, nao e a borda dele\n    if (!mask[p]) { dt[p] = 0; continue; }\n    const x = p % w, y = (p / w) | 0, c = comp[p];\n    const cut = (x > 0 && mask[p - 1] && comp[p - 1] !== c) || (x < w - 1 && mask[p + 1] && comp[p + 1] !== c) ||\n                (y > 0 && mask[p - w] && comp[p - w] !== c) || (y < h - 1 && mask[p + w] && comp[p + w] !== c);\n    dt[p] = cut ? 0 : 60000;\n  }\n  const BIG = 60000;\n  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {\n    const p = y * w + x; if (!dt[p]) continue;\n    let v = dt[p];\n    const L = x > 0 ? dt[p - 1] : BIG, U = y > 0 ? dt[p - w] : BIG;\n    const UL = x > 0 && y > 0 ? dt[p - w - 1] : BIG, UR = x < w - 1 && y > 0 ? dt[p - w + 1] : BIG;\n    v = Math.min(v, L + 3, U + 3, UL + 4, UR + 4);\n    dt[p] = v;\n  }\n  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {\n    const p = y * w + x; if (!dt[p]) continue;\n    let v = dt[p];\n    const R = x < w - 1 ? dt[p + 1] : BIG, D = y < h - 1 ? dt[p + w] : BIG;\n    const DR = x < w - 1 && y < h - 1 ? dt[p + w + 1] : BIG, DL = x > 0 && y < h - 1 ? dt[p + w - 1] : BIG;\n    v = Math.min(v, R + 3, D + 3, DR + 4, DL + 4);\n    dt[p] = v;\n  }\n  // picos locais -> circulos (maior primeiro; pico dentro de um circulo aceito e ignorado)\n  const minD = Math.max(3, Math.round(rmin * 3)), peaks = [];\n  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {\n    const p = y * w + x, v = dt[p];\n    if (v < minD || v >= BIG || !mask[p]) continue;\n    if (v < dt[p - 1] || v < dt[p + 1] || v < dt[p - w] || v < dt[p + w] ||\n        v < dt[p - w - 1] || v < dt[p - w + 1] || v < dt[p + w - 1] || v < dt[p + w + 1]) continue;\n    peaks.push(p);\n  }\n  peaks.sort((a, b) => dt[b] - dt[a]);\n  const out = [];\n  const R0 = 24, maxStep = Math.ceil(rmax * 1.1) + 4;\n  const xs = new Float64Array(R0), ys = new Float64Array(R0);\n  for (const p of peaks) {\n    const px = p % w, py = (p / w) | 0, id0 = comp[p];\n    let inside = false;\n    for (const o of out) { const dx = o.cx - px, dy = o.cy - py; if (dx * dx + dy * dy < (o.r * VCFG.peakMerge) ** 2) { inside = true; break; } }\n    if (inside) continue;\n    { // ja visto pela v1 e do mesmo tamanho: nao gasta tempo\n      const rd = dt[p] / 3;\n      if (base.some(k => (k.cx - px) ** 2 + (k.cy - py) ** 2 < k.r * k.r && rd < k.r * 1.2)) continue;\n    }\n    // 2o caminho (novo): inimigo tapado (HUD, borda da tela, parede) ou encostado em outro de outra cor.\n    // raios saindo do pico ate sair do grupo de cor. Ponta em chao/contorno/outra cor = borda real;\n    // ponta na borda da tela, na parede/HUD escura ou em faixa removida = tapado (nao usa).\n    let m = 0, occN = 0;\n    for (let k = 0; k < R0; k++) {\n      const ca = Math.cos(k * Math.PI / 12), sa = Math.sin(k * Math.PI / 12);\n      let d = 1, x = px, y = py, q = p;\n      for (; d <= maxStep; d++) {\n        x = Math.round(px + ca * d); y = Math.round(py + sa * d);\n        if (x < 0 || y < 0 || x >= w || y >= h) break;\n        q = y * w + x;\n        if (!mask[q] || comp[q] !== id0) break;\n      }\n      if (d > maxStep || x < 0 || y < 0 || x >= w || y >= h || occ[q]) { occN++; continue; }\n      const qi = q * 4;\n      if (!raw[q] && isOutside(data[qi], data[qi + 1], data[qi + 2])) {\n        // cinza escuro fino com chao logo depois = contorno do inimigo (borda real); grosso = parede/HUD (tapado)\n        let thin = false;\n        for (let e = 1; e <= 4; e++) {\n          const x2 = Math.round(px + ca * (d + e)), y2 = Math.round(py + sa * (d + e));\n          if (x2 < 0 || y2 < 0 || x2 >= w || y2 >= h) break;\n          const j = (y2 * w + x2) * 4;\n          if (!isOutside(data[j], data[j + 1], data[j + 2])) { thin = true; break; }\n        }\n        if (!thin) { occN++; continue; }\n      }\n      xs[m] = px + ca * (d - 0.5); ys[m] = py + sa * (d - 0.5); m++;\n    }\n    if (m < VCFG.fitMinRays) continue;\n    // circulo que melhor passa pelas pontas (ajuste algebrico) -> centro e raio mesmo com parte tapada.\n    // Pontas que pararam antes (outro inimigo por cima da borda) saem e o ajuste e refeito.\n    let fit = fitCircle(xs, ys, m, px, py);\n    const firstErr = fit ? fit.err : 1;\n    for (let round = 0; round < 3 && fit && fit.err > VCFG.fitMaxErr; round++) {\n      let k2 = 0;\n      for (let i = 0; i < m; i++) {\n        const e = Math.abs(Math.hypot(xs[i] - fit.cx, ys[i] - fit.cy) - fit.r) / fit.r;\n        if (e <= Math.max(VCFG.fitMaxErr, fit.err)) { xs[k2] = xs[i]; ys[k2] = ys[i]; k2++; }\n      }\n      if (k2 === m || k2 < VCFG.fitMinRays) break;\n      m = k2; fit = fitCircle(xs, ys, m, px, py);\n    }\n    if (!fit) continue;\n    const { cx, cy, err } = fit;\n    let r = fit.r;\n    const ocx = cx - px, ocy = cy - py;\n    if (err > VCFG.fitMaxErr) continue;                       // pontas nao formam circulo: faixa, texto, borda\n    if (Math.hypot(ocx, ocy) > r) continue;                   // pico fora do proprio circulo: ajuste ruim\n    // por dentro o circulo precisa ser do mesmo grupo de cor (ou tapado): anel de tinta, texto e cantos nao passam\n    let inN = 0, tot = 0;\n    for (let k = 0; k < 16; k++) for (const fr of [0.35, 0.7]) {\n      const x = Math.round(cx + Math.cos(k * Math.PI / 8) * r * fr), y = Math.round(cy + Math.sin(k * Math.PI / 8) * r * fr);\n      if (x < 0 || y < 0 || x >= w || y >= h) continue;\n      tot++; const q = y * w + x; if (comp[q] === id0 || occ[q]) inN++;\n    }\n    if (tot < 8 || inN / tot < VCFG.fitMinInside) continue;\n    r += grow + VCFG.outline;\n    if (r > rmax || r < Math.max(rmin, VCFG.rescueMinTiles * ppt)) continue;\n    // pequeno so entra se ja era redondo sem tirar pontas (quadradinho da faixa amarela nao passa)\n    if (r < VCFG.rescueBigTiles * ppt && firstErr > VCFG.fitMaxErr) continue;\n    out.push({ cx, cy, r });\n    if (out.length > 120) break;\n  }\n  // o mesmo inimigo pode gerar varios picos: fica so o maior circulo\n  out.sort((p, q) => q.r - p.r);\n  const res = [];\n  for (const o of out) {\n    if (res.some(k => Math.hypot(k.cx - o.cx, k.cy - o.cy) < k.r * VCFG.peakMerge)) continue;\n    res.push(o);\n  }\n  return res;\n}\n\n\n/* v2: junta os dois. Tudo que a v1 via continua igual; o resgate so ACRESCENTA\n * inimigos que a v1 perdia (gigante tapado pela HUD/borda, encostado em outra cor). */\nlet HALF = null;\nfunction detect(f, ppt) {\n  const base = detectBase(f, ppt);\n  // resgate em meia resolucao (4x mais rapido): serve para inimigos medios e grandes\n  const S = VCFG.rescueScale | 0 || 1;\n  let extra;\n  if (S > 1) {\n    const w2 = Math.floor(f.w / S), h2 = Math.floor(f.h / S);\n    if (!HALF || HALF.w !== w2 || HALF.h !== h2) HALF = { w: w2, h: h2, data: new Uint8ClampedArray(w2 * h2 * 4) };\n    const d = f.data, o = HALF.data;\n    for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {\n      const i = ((y * S) * f.w + x * S) * 4, j = (y * w2 + x) * 4;\n      o[j] = d[i]; o[j + 1] = d[i + 1]; o[j + 2] = d[i + 2]; o[j + 3] = 255;\n    }\n    const b2 = base.map(k => ({ cx: k.cx / S, cy: k.cy / S, r: k.r / S }));\n    extra = detectRescue(HALF, ppt / S, b2).map(k => ({ cx: k.cx * S + (S - 1) / 2, cy: k.cy * S + (S - 1) / 2, r: k.r * S }));\n  } else extra = detectRescue(f, ppt, base);\n  const out = base.slice();\n  for (const o of extra) {\n    let dup = false;\n    for (let i = 0; i < out.length; i++) {\n      const k = out[i], d = Math.hypot(k.cx - o.cx, k.cy - o.cy);\n      if (d < Math.max(k.r, o.r) * VCFG.peakMerge) {\n        // mesmo inimigo: se o resgate achou bem maior (a v1 so viu um pedaco), fica com o do resgate\n        if (o.r > k.r * 1.3 && d < o.r) out[i] = o;\n        dup = true; break;\n      }\n    }\n    if (!dup) out.push(o);\n  }\n  // inimigos pequenos por cima de um gigante continuam (sao inimigos de verdade, com contorno proprio)\n  return out;\n}\n\nfunction wallProbeFactory(f, ppt, cxs, cys) {\n  const { data, w, h } = f;\n  const bodyRadius = 0.47 + VCFG.wallMargin;\n  const perimeter = [[0, 0], [1, 0], [SQ, SQ], [0, 1], [-SQ, SQ], [-1, 0], [-SQ, -SQ], [0, -1], [SQ, -SQ]];\n  return (tx, ty) => {\n    for (const [ox, oy] of perimeter) {\n      const x = Math.round(cxs + (tx + ox * bodyRadius) * ppt);\n      const y = Math.round(cys + (ty + oy * bodyRadius) * ppt);\n      if (x < 3 || y < 3 || x >= w - 3 || y >= h - 3) return true;\n      const i = (y * w + x) * 4;\n      if (isOutside(data[i], data[i + 1], data[i + 2])) return true;\n    }\n    return false;\n  };\n}\n\nreturn { VCFG, detect, wallProbeFactory };\n";
  const VisionMod = {
    version: -1, source: '', impl: null, lastError: '',
    compile(code) {
      const bad = stripComments(code).match(BRAIN_FORBIDDEN);
      if (bad) throw new Error('token proibido na visao: ' + bad[0]);
      const out = new Function('lib', code)({ SQ, clamp });
      if (!out || typeof out.detect !== 'function' || typeof out.wallProbeFactory !== 'function') throw new Error('vision.js precisa devolver { VCFG, detect, wallProbeFactory }');
      return out;
    },
    install(code, version, source) {
      const out = this.compile(code);
      const w = 64, h = 48, data = new Uint8ClampedArray(w * h * 4).fill(248);
      for (let y = 18; y < 30; y++) for (let x = 26; x < 38; x++) { const i = (y * w + x) * 4; data[i] = 30; data[i + 1] = 30; data[i + 2] = 30; }
      const blobs = out.detect({ data, w, h }, 12);
      if (!Array.isArray(blobs)) throw new Error('detect() precisa devolver uma lista');
      const probe = out.wallProbeFactory({ data, w, h }, 12, w / 2, h / 2);
      if (typeof probe !== 'function') throw new Error('wallProbeFactory() precisa devolver uma funcao');
      probe(0, 0);
      this.impl = out; this.version = version; this.source = source; this.lastError = '';
      console.info('[Evades AI] visao v' + version + ' instalada (' + source + ')');
    },
    async poll() {
      try {
        const r = await fetch(location.origin + '/api/vision?have=' + this.version, { cache: 'no-store' });
        if (!r.ok) return;
        const j = await r.json();
        if (!j || typeof j.code !== 'string' || j.version === this.version) return;
        try { this.install(j.code, j.version, 'servidor'); }
        catch (e) {
          this.lastError = String(e && e.message || e);
          fetch(location.origin + '/api/brain-error', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ module: 'vision', version: j.version, error: this.lastError }) }).catch(() => {});
          this.version = j.version;
        }
      } catch (_) { /* servidor fora do ar: segue com a visao atual */ }
    },
    startPolling() { this.poll(); setInterval(() => this.poll(), 3000); },
  };
  try { VisionMod.install(FALLBACK_VISION, 0, 'embutido'); }
  catch (e) { console.error('[Evades AI] visao embutida invalida', e); }

  /* Adaptador SANDBOX (leitura de memoria) removido na v5: a Jogadora decide so por pixels. */

  /* ====================================================================
   *  ADAPTADOR 2: VISAO (pixels)
   * ==================================================================== */
  const Vision = {
    name: 'visao',
    canvas: null, off: null, octx: null,
    pxPerTile: 0, lastCal: 0,
    prev: [], lastCmd: [0, 0], speedOverride: 0, autoSpeed: 0,
    travelDistance: 0, heading: { x: 1, y: 0 },
    stalledSince: 0, lastHeadingChange: -Infinity,
    motion: { x: 0, y: 0, xValid: false, yValid: false },
    debugBoxes: [],
    available() { return !!this.findCanvas(); },
    findCanvas() {
      if (this.canvas && document.contains(this.canvas)) return this.canvas;
      let best = null, area = 0;
      for (const c of document.querySelectorAll('canvas')) {
        const a = c.width * c.height;
        if (a > area && c.width >= 400) { area = a; best = c; }
      }
      this.canvas = best; return best;
    },
    grab() {
      const c = this.findCanvas(); if (!c) return null;
      const R = CFG.visionRoi;
      const sx = Math.floor(c.width * R.x), sy = Math.floor(c.height * R.y);
      const sw = Math.floor(c.width * R.w), sh = Math.floor(c.height * R.h);
      if (!this.off) { this.off = document.createElement('canvas'); this.octx = this.off.getContext('2d', { willReadFrequently: true }); }
      const scale = Math.min(1, CFG.visionMaxWidth / sw);
      const width = Math.max(1, Math.round(sw * scale)), height = Math.max(1, Math.round(sh * scale));
      if (this.off.width !== width) this.off.width = width;
      if (this.off.height !== height) this.off.height = height;
      try {
        this.octx.drawImage(c, sx, sy, sw, sh, 0, 0, width, height);
        const img = this.octx.getImageData(0, 0, width, height);
        return {
          data: img.data, w: width, h: height, sx: sx * scale, sy: sy * scale,
          cw: c.width * scale, ch: c.height * scale, scale,
        };
      } catch (e) { return null; }
    },
    calibrate(f) {
      const { data, w, h } = f;
      const colMean = new Float32Array(w), rowMean = new Float32Array(h);
      for (let y = 0; y < h; y += 2) {
        for (let x = 0; x < w; x += 1) {
          const i = (y * w + x) * 4;
          const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          colMean[x] += l; rowMean[y] += l;
        }
      }
      const highpass = (arr) => {
        const n = arr.length, out = new Float32Array(n), W = 31, half = W >> 1;
        const pre = new Float64Array(n + 1);
        for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + arr[i];
        for (let i = 0; i < n; i++) {
          const lo = Math.max(0, i - half), hi = Math.min(n, i + half + 1);
          out[i] = arr[i] - (pre[hi] - pre[lo]) / (hi - lo);
        }
        return out;
      };
      const period = (raw) => {
        const arr = highpass(raw), n = arr.length;
        let r0 = 0; for (let i = 0; i < n; i++) r0 += arr[i] * arr[i];
        if (r0 < 1e-6) return 0;
        const MAXLAG = 110, r = new Float64Array(MAXLAG + 2);
        for (let lag = 6; lag <= MAXLAG + 1; lag++) {
          let sum = 0; for (let i = 0; i + lag < n; i++) sum += arr[i] * arr[i + lag];
          r[lag] = sum / r0;
        }
        const peaks = []; let top = 0;
        for (let lag = 10; lag <= MAXLAG; lag++) {
          if (r[lag] > r[lag - 1] && r[lag] >= r[lag + 1]) { peaks.push(lag); top = Math.max(top, r[lag]); }
        }
        if (!peaks.length || top < 0.05) return 0;
        for (const lag of peaks) if (r[lag] >= 0.6 * top) return lag;
        return 0;
      };
      const pc = period(colMean), pr = period(rowMean);
      let est = 0;
      if (pc && pr && Math.abs(pc - pr) <= 2) est = (pc + pr) / 2;
      else est = pc || pr;
      if (est >= 8 && est <= 100) {
        this.votes = this.votes || [];
        this.votes.push(est); if (this.votes.length > 5) this.votes.shift();
        const sorted = [...this.votes].sort((x, y) => x - y);
        const med = sorted[sorted.length >> 1];
        const agree = this.votes.filter(v => Math.abs(v - med) <= 2).length;
        if (agree >= 3 || !this.pxPerTile) this.pxPerTile = med;
      }
      this._gridColMean = colMean; this._gridRowMean = rowMean; this._gridHighpass = highpass;
    },
    estimateScroll(f, ppt, dt) {
      /* v8.3: so lista os deslocamentos possiveis da camera (picos da grade). A escolha fica para
       * chooseScroll, que usa as teclas apertadas e os objetos parados do quadro anterior.
       * A grade se repete a cada tile: s e s +- 1 tile parecem iguais olhando so a grade.
       * Antes a velocidade acima de 12,5 tiles/s era descartada e, com Speed 17 (~16 tiles/s),
       * o movimento quase nunca era medido (premio de avanco ficava zerado). */
      this.motion = { x: 0, y: 0, xValid: false, yValid: false };
      this._cand = null;
      if (!this._gridColMean || !this._prevColMean || dt <= 0.01 || dt > 0.3) {
        this._prevColMean = this._gridColMean; this._prevRowMean = this._gridRowMean;
        return;
      }
      const hp = this._gridHighpass;
      const picos = (cur, prev) => {
        if (!cur || !prev || cur.length !== prev.length) return [];
        const a = hp(cur), b = hp(prev);
        const n = a.length, maxShift = Math.min(Math.round(ppt * 1.6), Math.floor(n / 3));
        const corr = (shift) => {
          let s = 0, cnt = 0;
          for (let i = 0; i < n; i++) {
            const j = i + shift; if (j < 0 || j >= n) continue;
            s += a[i] * b[j]; cnt++;
          }
          return cnt < n * 0.5 ? null : s / cnt;
        };
        const sc = [];
        for (let shift = -maxShift - 1; shift <= maxShift + 1; shift++) sc.push(corr(shift));
        const out = [];
        for (let k = 1; k < sc.length - 1; k++) {
          const c = sc[k], l = sc[k - 1], r = sc[k + 1];
          if (c === null || !(c > 0) || (l !== null && l > c) || (r !== null && r >= c)) continue;
          let sh = k - maxShift - 1;
          if (l !== null && r !== null) {                   // fracao de pixel: o erro nao soma quadro a quadro
            const den = l - 2 * c + r;
            if (den < 0) sh += Math.max(-0.5, Math.min(0.5, 0.5 * (l - r) / den));
          }
          out.push({ s: sh, score: c });
        }
        out.sort((u, v) => v.score - u.score);
        const top = out.length ? out[0].score : 0;
        return out.filter(o => o.score >= top * 0.35).slice(0, 5);
      };
      this._cand = { px: picos(this._gridColMean, this._prevColMean), py: picos(this._gridRowMean, this._prevRowMean), dt, ppt };
      this._prevColMean = this._gridColMean; this._prevRowMean = this._gridRowMean;
    },
    chooseScroll(cur) {
      const C = this._cand, cmdAgora = this.lastCmd, cmdAntes = this._cmdAntes || this.lastCmd;
      this._cmdAntes = [this.lastCmd[0], this.lastCmd[1]];
      if (!C) return;
      const { dt, ppt } = C, vmax = CFG.visionMaxPlayerSpeed;
      const naFaixa = (sh, c) => {                           // cabe no que a tecla permite (0 ate vmax nessa direcao)
        const v = sh / ppt / dt;
        if (Math.abs(c) <= 0.3) return Math.abs(v) <= 0.45 * vmax ? 1 : 0;
        return (c > 0 ? v >= -0.25 * vmax && v <= vmax * Math.abs(c) * 1.25 + 1
                      : v <= 0.25 * vmax && v >= -vmax * Math.abs(c) * 1.25 - 1) ? 1 : 0;
      };
      const opX = C.px.length ? C.px : [null], opY = C.py.length ? C.py : [null];
      const prev = this.prev || [];
      let best = null;
      for (const ox of opX) for (const oy of opY) {
        const sx = ox ? ox.s : null, sy = oy ? oy.s : null;
        if (sx === null && sy === null) continue;
        const dx = (sx || 0) / ppt, dy = (sy || 0) / ppt;
        if (Math.hypot(dx, dy) / dt > vmax * 1.3) continue;
        let apoio = 0;                                       // objetos que ficaram exatamente onde estavam no mundo
        if (sx !== null && sy !== null) for (const c of cur) {
          for (const q of prev) {
            if (Math.abs(c.x - (q.x - dx)) < 0.12 && Math.abs(c.y - (q.y - dy)) < 0.12 && Math.abs(c.r - q.r) < 0.15) { apoio++; break; }
          }
        }
        const fx = sx === null ? 1 : Math.max(naFaixa(sx, cmdAgora[0]), naFaixa(sx, cmdAntes[0]));
        const fy = sy === null ? 1 : Math.max(naFaixa(sy, cmdAgora[1]), naFaixa(sy, cmdAntes[1]));
        const key = [apoio >= 2 ? apoio : 0, fx + fy, (ox ? ox.score : 0) + (oy ? oy.score : 0)];
        if (!best || key[0] > best.key[0] || (key[0] === best.key[0] && (key[1] > best.key[1] || (key[1] === best.key[1] && key[2] > best.key[2]))))
          best = { key, sx, sy };
      }
      if (!best || (best.key[0] === 0 && best.key[1] < 2)) return;  // sem apoio e fora do que a tecla permite: nao confia
      this.finishScroll(best.sx, best.sy, dt, ppt);
      this.scrollApoio = best.key[0];
    },
    finishScroll(sx, sy, dt, ppt) {
      const vx = sx !== null ? sx / dt / ppt : null, vy = sy !== null ? sy / dt / ppt : null;
      const speed = Math.hypot(vx || 0, vy || 0);
      this.motion = { x: vx || 0, y: vy || 0, xValid: sx !== null, yValid: sy !== null };
      const progress = Math.max(0, (vx || 0) * this.heading.x + (vy || 0) * this.heading.y);
      if (progress > 0.3) this.travelDistance += progress * dt;
      if (!(speed > 0.3)) return;
      const [cx, cy] = this.lastCmd;
      if (Math.hypot(cx, cy) < 0.3) return;
      this.speedSamples = this.speedSamples || [];
      this.speedSamples.push(speed); if (this.speedSamples.length > 8) this.speedSamples.shift();
      const s2 = [...this.speedSamples].sort((a, b) => a - b);
      this.autoSpeed = s2[s2.length >> 1];
    },
    detect(f, ppt) { return VisionMod.impl.detect(f, ppt); },
    wallProbeFactory(f, ppt, cxs, cys) { return VisionMod.impl.wallProbeFactory(f, ppt, cxs, cys); },
    /* Cores perto do jogador e se a visao as marcou como inimigo (vai para a Examinadora na morte). */
    sampleColors(f, ppt, pcx, pcy, now) {
      if (now - (this.colorAt || 0) < 100) return;
      this.colorAt = now;
      const R = 5 * ppt, hist = new Map(), { data, w, h } = f;
      const mark = new Uint8Array(w * h);
      for (const b of this.lastBlobs || []) {
        const r = b.r + 1;
        for (let y = Math.max(0, Math.floor(b.cy - r)); y <= Math.min(h - 1, Math.ceil(b.cy + r)); y++)
          for (let x = Math.max(0, Math.floor(b.cx - r)); x <= Math.min(w - 1, Math.ceil(b.cx + r)); x++)
            if ((x - b.cx) ** 2 + (y - b.cy) ** 2 <= r * r) mark[y * w + x] = 1;
      }
      for (let y = Math.max(0, Math.floor(pcy - R)); y < Math.min(h, pcy + R); y += 2)
        for (let x = Math.max(0, Math.floor(pcx - R)); x < Math.min(w, pcx + R); x += 2) {
          const d2 = (x - pcx) ** 2 + (y - pcy) ** 2;
          if (d2 > R * R || d2 < (0.6 * ppt) ** 2) continue;
          const i = (y * w + x) * 4, k = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
          const e = hist.get(k) || [0, 0]; e[mark[y * w + x]]++; hist.set(k, e);
        }
      const rows = [...hist.entries()].map(([k, [no, yes]]) => ({ rgb: [((k >> 8) & 15) * 16 + 8, ((k >> 4) & 15) * 16 + 8, (k & 15) * 16 + 8], n: no + yes, inimigo: Math.round(yes / (no + yes) * 100) / 100 }))
        .sort((a, b) => b.n - a.n).slice(0, 14);
      this.colorHist = this.colorHist || [];
      this.colorHist.push({ t: Math.round(now), rows }); if (this.colorHist.length > 6) this.colorHist.shift();
    },
    read() {
      const f = this.grab(); if (!f) return null;
      const now = performance.now();
      const calNow = !CFG.visionPxPerTile && (!this.pxPerTile || (this.votes || []).length < 4 || now - this.lastCal > 5000);
      if (calNow && now - this.lastCal > 250) { this.calibrate(f); this.lastCal = now; }
      const ppt = CFG.visionPxPerTile ? CFG.visionPxPerTile * f.scale : (this.pxPerTile || 32 * f.scale);
      if (!calNow) {
        const { data, w, h } = f;
        const colMean = new Float32Array(w), rowMean = new Float32Array(h);
        for (let y = 0; y < h; y += 3) for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          colMean[x] += l; rowMean[y] += l;
        }
        this._gridColMean = colMean; this._gridRowMean = rowMean;
      }
      const scrollDt = this.lastScrollT ? (now - this.lastScrollT) / 1000 : 0;
      this.estimateScroll(f, ppt, scrollDt); this.lastScrollT = now;
      const blobs = this.detect(f, ppt);
      this.lastBlobs = blobs;

      const pcx = f.cw / 2 - f.sx, pcy = f.ch / 2 - f.sy;
      const speed = this.speedOverride || this.autoSpeed || CFG.visionPlayerSpeed;

      const cur = [];
      for (const b of blobs) {
        const rx = (b.cx - pcx) / ppt, ry = (b.cy - pcy) / ppt, r = b.r / ppt;
        // v5.4: bolha centrada na propria Jogadora (corpo, aura, nome) nao e inimigo, de qualquer tamanho
        const dc = Math.hypot(rx, ry);
        if (r < 0.16 || dc < 0.6 || dc < 0.3 * r) continue;
        cur.push({ x: rx, y: ry, r: r + CFG.visionRadiusPadding });
      }
      this.chooseScroll(cur);
      const pvx = this.motion.xValid ? this.motion.x : this.lastCmd[0] * speed;
      const pvy = this.motion.yValid ? this.motion.y : this.lastCmd[1] * speed;

      try { this.sampleColors(f, ppt, pcx, pcy, now); } catch (_) {}
      trackTargets(cur, this.prev, this.prevT, now, pvx, pvy, this.motion.xValid && this.motion.yValid);
      this.prev = cur.map(copiaRastro); this.prevT = now;
      // v8.3: pellets (parados no mundo) saem da lista de inimigos; continuam rastreados
      const inimigos = cur.filter(c => !c.parado);
      this.parados = cur.length - inimigos.length;
      this.debugBoxes = blobs.map(b => ({ x: b.cx + f.sx, y: b.cy + f.sy, r: b.r, cw: f.cw, ch: f.ch }));

      return {
        p: { x: 0, y: 0, r: 0.47, v: speed },
        enemies: inimigos, parados: this.parados, bounds: null, enemyBounds: null, forbidden: [], safe: [],
        goal: { x: 40 * this.heading.x, y: 40 * this.heading.y },
        travelDistance: this.travelDistance,
        // v9.6: energia pela barra azul em cima dela (só pixels)
        energia: (typeof EvadesNeural !== 'undefined' && EvadesNeural && EvadesNeural.energyFromPixels) ? EvadesNeural.energyFromPixels(f, pcx, pcy, ppt) : null,
        wallProbe: this.wallProbeFactory(f, ppt, pcx, pcy),
        debug: {
          ppt: ppt.toFixed(1), blobs: blobs.length, parados: this.parados, visao: 'v' + VisionMod.version, cerebro: 'v' + Brain.version,
          v: speed.toFixed(1) + (this.speedOverride ? '(manual)' : this.autoSpeed ? '(auto)' : '(padrao)'),
          heading: this.heading.x.toFixed(2) + ',' + this.heading.y.toFixed(2),
        },
      };
    },

    readAttributes() {
      const f = this.grab(); if (!f) return null;
      const now = performance.now();
      if (now - upgradeAttrLastRead < CFG.visionAttrCooldownMs) return null;

      const R = CFG.visionAttrRoi;
      const sx = Math.floor(f.cw * R.x), sy = Math.floor(f.ch * R.y);
      const sw = Math.floor(f.cw * R.w), sh = Math.floor(f.ch * R.h);
      if (!this.attrOff) { this.attrOff = document.createElement('canvas'); this.attrOctx = this.attrOff.getContext('2d', { willReadFrequently: true }); }
      const scale = Math.min(1, CFG.visionMaxWidth / sw);
      const width = Math.max(1, Math.round(sw * scale)), height = Math.max(1, Math.round(sh * scale));
      if (this.attrOff.width !== width) this.attrOff.width = width;
      if (this.attrOff.height !== height) this.attrOff.height = height;

      try {
        const attrData = this._extractAttrROI(f, sx, sy, sw, sh, scale);
        if (!attrData) return null;

        const { data, w, h } = attrData;
        const colDark = new Uint32Array(w);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            const r = data[i], g = data[i + 1], b = data[i + 2];
            const l = 0.299 * r + 0.587 * g + 0.114 * b;
            if (l > 140) colDark[x]++;
          }
        }

        const blocks = [];
        let inBlock = false, blockStart = 0;
        for (let x = 0; x < w; x++) {
          if (colDark[x] > h * 0.25 && !inBlock) { inBlock = true; blockStart = x; }
          else if (colDark[x] <= h * 0.25 && inBlock) { inBlock = false; blocks.push([blockStart, x]); }
        }
        if (inBlock) blocks.push([blockStart, w]);

        const result = { speedLvl: 0, regenLvl: 0, points: 0, blocks: blocks.length };
        if (blocks.length >= 1) result.speedLvl = Math.min(blocks[0][1] - blocks[0][0], 99);
        if (blocks.length >= 2) result.regenLvl = Math.min(blocks[1][1] - blocks[1][0], 99);
        if (blocks.length >= 3) result.points = Math.min(blocks[2][1] - blocks[2][0], 99);

        upgradeAttr = result;
        upgradeAttrLastRead = now;
        return result;
      } catch (e) { return null; }
    },

    _extractAttrROI(f, sx, sy, sw, sh, scale) {
      const ow = Math.max(1, Math.round(sw * scale));
      const oh = Math.max(1, Math.round(sh * scale));
      const out = new Uint8ClampedArray(ow * oh * 4);
      const sxScaled = Math.round(sx * scale), syScaled = Math.round(sy * scale);
      const swScaled = Math.round(sw * scale), shScaled = Math.round(sh * scale);
      for (let dy = 0; dy < oh; dy++) {
        const sy2 = syScaled + Math.round(dy / oh * shScaled);
        if (sy2 < 0 || sy2 >= f.h) continue;
        for (let dx = 0; dx < ow; dx++) {
          const sx2 = sxScaled + Math.round(dx / ow * swScaled);
          if (sx2 < 0 || sx2 >= f.w) continue;
          const si = (sy2 * f.w + sx2) * 4;
          const di = (dy * ow + dx) * 4;
          out[di] = f.data[si]; out[di + 1] = f.data[si + 1];
          out[di + 2] = f.data[si + 2]; out[di + 3] = f.data[si + 3];
        }
      }
      return { data: out, w: ow, h: oh };
    },
  };

  /* ====================================================================
   *  ADAPTADOR 3: CAPTURA DE DESENHO (ctx.arc / drawImage)
   * ==================================================================== */
  const Capture = {
    name: 'captura',
    hooked: false, target: null, frameId: 0, lastSeenFrame: -1,
    live: new Map(),
    prev: [], lastCmd: [0, 0], prevT: 0, speedOverride: 0, debugBoxes: [],
    install() {
      if (this.hooked) return; this.hooked = true;
      const self = this;
      const proto = CanvasRenderingContext2D.prototype;
      const origArc = proto.arc;
      proto.arc = function (x, y, r) { try { self.onArc(this, x, y, r); } catch (_) {} return origArc.apply(this, arguments); };
      const origEllipse = proto.ellipse;
      if (origEllipse) proto.ellipse = function (x, y, rx, ry) { try { self.onArc(this, x, y, (rx + ry) / 2); } catch (_) {} return origEllipse.apply(this, arguments); };
      const origDrawImage = proto.drawImage;
      proto.drawImage = function () {
        try { self.onDrawImage(this, Array.prototype.slice.call(arguments, 1)); } catch (_) {}
        return origDrawImage.apply(this, arguments);
      };
      const tick = () => { this.frameId++; requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    },
    onArc(ctx, x, y, r) {
      const c = ctx.canvas;
      if (!c || c !== this.target) return;
      const maxR = Math.max(c.width, c.height) * 0.22;
      if (!(r > 0.75 && r < maxR)) return;
      this.push(ctx, x, y, r);
    },
    onDrawImage(ctx, args) {
      const c = ctx.canvas;
      if (!c || c !== this.target || args.length < 5) return;
      const dx = args[args.length - 4], dy = args[args.length - 3], dW = args[args.length - 2], dH = args[args.length - 1];
      if (!(dW > 1.8 && dH > 1.8)) return;
      if (Math.abs(dW - dH) > Math.max(dW, dH) * 0.25) return;
      this.push(ctx, dx + dW / 2, dy + dH / 2, Math.max(dW, dH) / 2);
    },
    push(ctx, x, y, r) {
      let t; try { t = ctx.getTransform(); } catch (_) { t = null; }
      const px = t ? t.a * x + t.c * y + t.e : x, py = t ? t.b * x + t.d * y + t.f : y;
      const pr = t ? r * Math.hypot(t.a, t.b) : r;
      const key = Math.round(px / 2.5) + ',' + Math.round(py / 2.5);
      const existing = this.live.get(key);
      if (!existing || existing.frame !== this.frameId) {
        this.live.set(key, { x: px, y: py, r: pr, frame: this.frameId });
      } else if (pr > existing.r) {
        existing.r = pr;
      }
      this.lastSeenFrame = this.frameId;
    },
    findCanvas() { return Vision.findCanvas(); },
    available() {
      this.target = this.findCanvas();
      if (!this.target) return false;
      this.install();
      return this.frameId - this.lastSeenFrame < 4 && this.live.size > 0;
    },
    read() {
      const f = Vision.grab(); if (!f) return null;
      const now = performance.now();
      const calNow = !CFG.visionPxPerTile && (!Vision.pxPerTile || (Vision.votes || []).length < 4 || now - Vision.lastCal > 5000);
      if (calNow && now - Vision.lastCal > 250) { Vision.calibrate(f); Vision.lastCal = now; }
      const ppt = CFG.visionPxPerTile ? CFG.visionPxPerTile * f.scale : (Vision.pxPerTile || 32 * f.scale);

      for (const [k, v] of this.live) if (this.frameId - v.frame > 2) this.live.delete(k);

      const pcxRaw = f.cw / (2 * f.scale), pcyRaw = f.ch / (2 * f.scale);
      const tilePx = ppt / f.scale;
      const rmin = CFG.visionMinTiles * tilePx, rmax = CFG.visionMaxTiles * tilePx;
      const cur = [];
      for (const v of this.live.values()) {
        const rx = (v.x - pcxRaw), ry = (v.y - pcyRaw);
        const dc = Math.hypot(rx, ry); // v5.4: ignora a propria Jogadora (com aura) de qualquer tamanho
        if (dc < 0.6 * tilePx || dc < 0.3 * v.r) continue;
        if (v.r < rmin || v.r > rmax) continue;
        cur.push({ x: rx / tilePx, y: ry / tilePx, r: v.r / tilePx });
      }

      const speed = this.speedOverride || Vision.autoSpeed || CFG.visionPlayerSpeed;
      const pvx = this.lastCmd[0] * speed, pvy = this.lastCmd[1] * speed;
      trackTargets(cur, this.prev, this.prevT, now, pvx, pvy);
      this.prev = cur.map(copiaRastro); this.prevT = now;
      const inimigos = cur.filter(c => !c.parado);   // v8.3: parado no mundo = pellet
      this.debugBoxes = cur.map(c => ({ x: pcxRaw * f.scale + c.x * ppt + f.sx, y: pcyRaw * f.scale + c.y * ppt + f.sy, r: c.r * ppt, cw: f.cw, ch: f.ch }));

      return {
        p: { x: 0, y: 0, r: 0.47, v: speed },
        enemies: inimigos, parados: cur.length - inimigos.length, bounds: null, enemyBounds: null, forbidden: [], safe: [],
        goal: { x: 40, y: 0 },
        wallProbe: Vision.wallProbeFactory(f, ppt, f.cw / 2 - f.sx, f.ch / 2 - f.sy),
        debug: { ppt: ppt.toFixed(1), alvos: this.live.size, blobs: cur.length },
      };
    },
  };

  /* ====================================================================
   *  LOOP PRINCIPAL + UI
   * ==================================================================== */
  let enabled = false, timer = null, adapter = null, showDebug = false;
  let lastInfo = '', lastUiAt = -Infinity, decisionMs = 0;

  function pickAdapter() {
    if (Vision.available()) return Vision;
    return null;
  }

  function tick() {
    if (!enabled) return;
    const begin = performance.now();
    try { step(); } catch (error) { console.warn('[Evades AI] pausa por erro', error); setEnabled(false); }
    decisionMs = performance.now() - begin;
    const interval = (adapter === Vision || adapter === Capture) ? CFG.visionTickMs : CFG.tickMs;
    if (enabled) timer = setTimeout(tick, Math.max(8, interval - decisionMs));
  }
  /* V7-2: VOCE como professora (tecla Q) e voltar para a Area 1 do Central Core (tecla Home) */
  const Teach = { on: false, keys: new Set(), idleSince: 0 };
  const TEACH_KEY = 'q', AREA1_KEY = 'Home';
  const TEACH_CODES = { KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down', KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right' };
  let teachBtn = null, area1Btn = null;
  window.addEventListener('keydown', e => { if (!e.isTrusted) return; const d = TEACH_CODES[e.code]; if (d) Teach.keys.add(d); }, true);
  window.addEventListener('keyup', e => { if (!e.isTrusted) return; const d = TEACH_CODES[e.code]; if (d) Teach.keys.delete(d); }, true);
  window.addEventListener('blur', () => Teach.keys.clear());
  function humanAction() {
    const k = Teach.keys;
    const dx = (k.has('right') ? 1 : 0) - (k.has('left') ? 1 : 0), dy = (k.has('down') ? 1 : 0) - (k.has('up') ? 1 : 0);
    if (!dx && !dy) return 0;
    let best = 0, bd = -2;
    for (let a = 1; a < DIRS.length; a++) { const d = DIRS[a][0] * dx + DIRS[a][1] * dy; if (d > bd) { bd = d; best = a; } }
    return best;
  }
  function renderTeach() {
    if (teachBtn) { teachBtn.textContent = Teach.on ? '🎮 VOCÊ' : '🎮 Q'; teachBtn.style.background = Teach.on ? '#d97706' : '#444'; }
  }
  function setTeach(on) {
    Teach.on = !!on; Teach.keys.clear(); Teach.idleSince = 0;
    if (window.EvadesNeural && window.EvadesNeural.setHuman) window.EvadesNeural.setHuman(Teach.on);
    try { Observer.lastDeathAt = performance.now(); Stall.reset(); userStopped = false; } catch (_) {}
    if (Teach.on) {
      if (Pause.active) Pause.active = false;
      if (!enabled) setEnabled(true); else { releaseAll(); resetMotion(); }
      if (IS_PROF) { try { window.focus(); const cv = gameCanvas(); if (cv) { if (!cv.hasAttribute('tabindex')) cv.tabIndex = -1; cv.focus({ preventScroll: true }); } } catch (_) {} }
    } else resetMotion();
    renderTeach();
    setStatus(Teach.on ? (IS_PROF ? 'VOCE joga: WASD/setas. As redes estao paradas aprendendo com voce' : 'VOCE e a professora: jogue com WASD/setas (Q devolve para a IA)') : 'a IA voltou a jogar');
    console.info('[Evades AI] modo professora: ' + (Teach.on ? 'VOCE joga' : 'IA joga'));
  }
  function goArea1(why) {
    try {
      const pl = game.players[0];
      let w = game.worlds.findIndex(W => W && W.name === 'Central Core'); if (w < 0) w = 0;
      const W = game.worlds[w], A = W.areas[0];
      pl.world = w; pl.area = 0; A.load();
      const z = (A.zones || []).find(z => z.type === 1);
      if (z) pl.pos = new Vector(W.pos.x + A.pos.x + z.pos.x + z.size.x / 2, W.pos.y + A.pos.y + z.pos.y + z.size.y / 2);
      else pl.resetPosition();
      pl.dyingPos = new Vector(pl.pos.x, pl.pos.y); pl.onTele = false;
      try { tilesCanvas = undefined; } catch (_) {}
    } catch (e) { setStatus('nao consegui voltar para a Area 1: ' + (e && e.message)); return false; }
    if (window.EvadesNeural && window.EvadesNeural.discardLife) window.EvadesNeural.discardLife();
    try { Observer.lastDeathAt = performance.now(); Stall.reset(); } catch (_) {}
    resetMotion();
    try { PopView.maxArea = 0; PopView.area = 0; } catch (_) {}
    setStatus('voltou para a Area 1 do Central Core (' + (why || 'tecla') + ')');
    console.info('[Evades AI] voltou para a Area 1 do Central Core');
    return true;
  }
  function teachStep(s, now) {
    const a = humanAction();
    if (a === 0) { if (!Teach.idleSince) Teach.idleSince = now; } else Teach.idleSince = 0;
    const NE = window.EvadesNeural;
    if (NE && NE.observeHuman) NE.observeHuman(s, now, a, { prevAction: M.prevAction, motion: Vision.motion, heading: Vision.heading, afk: a === 0 && now - Teach.idleSince > 2500 });
    M.prevAction = a;
    Vision.lastCmd = [DIRS[a][0], DIRS[a][1]];
    if (now - lastUiAt >= 150) { setStatus((NE && NE.status ? NE.status() : 'VOCE joga') + (IS_PROF ? '' : ' | Q devolve para a IA')); lastUiAt = now; }
  }
  /* NEURAL-V7: a rede neural decide; o brain.js vira o PROFESSOR */
  function decideAI(s, now) {
    const NE = window.EvadesNeural;
    if (!NE) return plan(s, now);
    return NE.decide(s, now, plan, { prevAction: M.prevAction, collisionCost: CFG.collisionCost, motion: Vision.motion, heading: Vision.heading,
      area: PopView.area, world: PopView.world });   // v8.1: a rede ganha premio quando ATRAVESSA uma area
  }
  function step() {
    adapter = pickAdapter();
    if (!adapter) { setDirection(0, 0); setStatus('aguardando jogo...'); return; }
    let s = null;
    try { s = adapter.read(); } catch (e) { console.warn('[Evades AI] erro ao ler estado', e); }
    if (!s) { if (!Teach.on) releaseAll(); resetMotion(); setStatus(adapter.name + ': sem estado (menu?)'); return; }
    const now = performance.now();
    const key = s.key || adapter.name;
    if (key !== contextKey) { resetMotion(); contextKey = key; }

    /* ========================================================
     *  AUTO-UPGRADE SEQUENCIAL (leitura visual da barra inferior)
     *  Ordem: Speed(1) ate 17, depois Regen(3) ate 3, depois habilidades 4/5.
     *  Apenas quando houver pontos disponíveis e cooldown respeitado.
     * ======================================================== */
    if (adapter === Vision) Upgrader.tick(now);
    if (Teach.on) { teachStep(s, now); return; }   // V7-2: voce joga, a rede copia

    if (false) {
      if (!progressSample) progressSample = { x: s.p.x, y: s.p.y, t: now };
      if (now - progressSample.t >= 650) {
        if (M.prevAction !== 0 && Math.hypot(s.p.x - progressSample.x, s.p.y - progressSample.y) < 0.18) M.stuckUntil = now + 400;
        progressSample = { x: s.p.x, y: s.p.y, t: now };
      }
    }
    let res = decideAI(s, now);
    if (adapter === Vision) {
      const measured = Vision.motion.xValid || Vision.motion.yValid;
      const forwardSpeed = Vision.motion.x * Vision.heading.x + Vision.motion.y * Vision.heading.y;
      if (res.action === 0) {
        const fallbacks = [1, 2, 8, 3, 7, 4, 6, 5];
        let fallback = 0, fallbackCost = Infinity;
        for (const action of fallbacks) {
          const [ux, uy] = DIRS[action];
          if (s.wallProbe && s.wallProbe(ux * 1.15, uy * 1.15)) continue;
          if (res.costs[action] < fallbackCost) {
            fallback = action;
            fallbackCost = res.costs[action];
          }
        }
        if (fallback) {
          res.action = fallback;
          res.dir = DIRS[fallback];
        }
      }
      if (measured && Math.hypot(Vision.heading.x, Vision.heading.y) > 0.3 && forwardSpeed < 0.8) {
        if (!Vision.stalledSince) Vision.stalledSince = now;
        if (now - Vision.stalledSince > 850 && now - Vision.lastHeadingChange > 1200) {
          let alternative = -1, bestCost = Infinity;
          for (let a = 1; a < DIRS.length; a++) {
            if (a === M.prevAction || res.costs[a] >= CFG.collisionCost) continue;
            if (centralCoreTraining && DIRS[a][0] < -0.6 && res.costs[0] < CFG.collisionCost * 0.5) continue;
            if (DIRS[a][0] * Vision.heading.x + DIRS[a][1] * Vision.heading.y > 0.8) continue;
            if (res.costs[a] < bestCost) { alternative = a; bestCost = res.costs[a]; }
          }
          if (alternative >= 0) {
            Vision.heading = { x: DIRS[alternative][0], y: DIRS[alternative][1] };
            Vision.lastHeadingChange = now; Vision.stalledSince = 0;
            s.goal = { x: 40 * Vision.heading.x, y: 40 * Vision.heading.y };
            M.stalledSince = 0; M.lastGoalDist = Infinity; M.lastTurnAt = -Infinity;
            res = decideAI(s, now);
          } else Vision.lastHeadingChange = now;
        }
      } else if (measured && forwardSpeed > 1.0) Vision.stalledSince = 0;
    }
    if (adapter === Vision && centralCoreTraining) {
      // v5.6: rumo diagonal apontando para dentro da parede (ex.: direita+cima colada no teto) -> segue so na parte livre
      const hx = Vision.heading.x, hy = Vision.heading.y;
      if (s.wallProbe && Math.abs(hx) > 0.3 && Math.abs(hy) > 0.3) {
        const wy = s.wallProbe(0, Math.sign(hy) * 1.1), wx = s.wallProbe(Math.sign(hx) * 1.1, 0);
        if (wy !== wx) {
          Vision.heading = wy ? { x: Math.sign(hx), y: 0 } : { x: 0, y: Math.sign(hy) };
          s.goal = { x: 40 * Vision.heading.x, y: 40 * Vision.heading.y };
          M.stalledSince = 0; M.lastGoalDist = Infinity;
          res = decideAI(s, now);
        }
      }
      // v5.6: vigia de parada -> empurrao para outra direcao livre (prefere avancar)
      if (Stall.update(now) && Stall.run >= TRAINER.stallNudgeMs && now - Stall.nudgeAt > TRAINER.stallNudgeMs) {
        Stall.nudgeAt = now;
        let alt = -1, best = Infinity;
        for (let a = 1; a < DIRS.length; a++) {
          if (res.costs[a] >= CFG.collisionCost * 0.5) continue;
          if (s.wallProbe && s.wallProbe(DIRS[a][0] * 1.15, DIRS[a][1] * 1.15)) continue;
          if (DIRS[a][0] * Vision.heading.x + DIRS[a][1] * Vision.heading.y > 0.8) continue;
          const c = res.costs[a] - (DIRS[a][0] > 0.5 ? 3 : 0);
          if (c < best) { best = c; alt = a; }
        }
        if (alt > 0) {
          Vision.heading = { x: DIRS[alt][0], y: DIRS[alt][1] };
          Vision.lastHeadingChange = now;
          s.goal = { x: 40 * Vision.heading.x, y: 40 * Vision.heading.y };
          M.stalledSince = 0; M.lastGoalDist = Infinity; M.lastTurnAt = -Infinity;
          res = decideAI(s, now);
        }
      }
      if (Stall.run >= TRAINER.stallLimitMs) Observer.onStall(now);
    }
    if (res.action !== M.prevAction) {
      M.prevAction = res.action;
      M.lastTurnAt = now;
    }
    if (window.EvadesNeural) window.EvadesNeural.executed(M.prevAction);
    const [dx, dy] = DIRS[M.prevAction];
    setDirection(dx, dy);
    BlackBox.push(s, res, now);
    if (adapter === Vision) Vision.lastCmd = [dx, dy];
    else if (adapter === Capture) Capture.lastCmd = [dx, dy];
    lastInfo = (window.EvadesNeural ? window.EvadesNeural.status() + ' | ' : '') + adapter.name + ' | perfil: ' + trainingProfile + ' | inimigos: ' + s.enemies.length + (s.parados ? ' (+' + s.parados + ' parados ignorados)' : '') +
      (s.debug ? ' | ' + Object.entries(s.debug).map(([k, v]) => k + ':' + v).join(' ') : '');
    if (now - lastUiAt >= 100 && false && typesEl) {
      const t = Object.entries({}).sort((a, b) => b[1] - a[1]);
      typesEl.textContent = t.length ? t.map(([n, c]) => n + ' ×' + c).join(' · ') : '';
      typesEl.style.display = t.length ? 'block' : 'none';
    }
    if (now - lastUiAt >= 100) { setStatus(lastInfo + ' | CPU: ' + decisionMs.toFixed(1) + ' ms'); lastUiAt = now; }
    if (showDebug && (adapter === Vision || adapter === Capture)) drawDebug();
  }

  /* ====================================================================
   *  TREINO LOCAL: caixa-preta (pixels), observador (so deathCounter/inMenu),
   *  auto-reset e upgrades verificados por pixels da HUD.
   * ==================================================================== */
  const API = location.origin + '/api';
  const postJSON = (path, body) => fetch(API + path + '?w=' + encodeURIComponent(POP_SLOT), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const r2 = v => Math.round((Number(v) || 0) * 100) / 100;
  let userStopped = false;

  /* v5.6: PAUSA durante o exame e VIGIA DE PARADA.
     - Morreu: a Jogadora solta as teclas e espera a Examinadora terminar (o cerebro/visao novos ja entram na volta).
     - Ficou sem sair do lugar (presa na parede, escondida na zona segura ou indo e voltando): primeiro um empurrao
       para outra direcao; se continuar parada, conta como PUNICAO (vida perdida no placar) e vai para a Examinadora.
     O movimento e medido so por pixels (deslize da grade do chao), nada da memoria do jogo. */
  const TRAINER = { pauseOnDeath: true, pauseMaxMs: 900000, stallNudgeMs: 5000, stallLimitMs: 15000, stallMinMove: 1.5, stallWindowMs: 4000, revanches: 2 };
  const Stall = {
    pos: { x: 0, y: 0 }, hist: [], run: 0, lifeMs: 0, lastAt: 0, nudgeAt: 0, events: 0,
    reset() { this.pos = { x: 0, y: 0 }; this.hist = []; this.run = 0; this.lifeMs = 0; this.lastAt = 0; this.nudgeAt = 0; },
    update(now) {
      const dt = this.lastAt ? Math.min(250, now - this.lastAt) : 0; this.lastAt = now;
      const m = Vision.motion;
      if (!(m.xValid || m.yValid) || dt <= 0) return this.run > 0;
      this.pos.x += (m.xValid ? m.x : 0) * dt / 1000; this.pos.y += (m.yValid ? m.y : 0) * dt / 1000;
      this.hist.push({ t: now, x: this.pos.x, y: this.pos.y });
      while (this.hist.length > 2 && this.hist[1].t <= now - TRAINER.stallWindowMs) this.hist.shift();
      const o = this.hist[0];
      if (now - o.t < TRAINER.stallWindowMs * 0.9) return false;
      const stuck = Math.hypot(this.pos.x - o.x, this.pos.y - o.y) < TRAINER.stallMinMove;
      if (!stuck) { this.run = 0; return false; }
      const add = this.run ? dt : TRAINER.stallWindowMs;   // a janela inteira ja foi parada
      this.run += add; this.lifeMs += add;
      return true;
    },
  };
  const Pause = {
    active: false, id: null, since: 0, pollAt: 0, reason: '', maxMs: 0,
    start(id, reason, maxMs) {
      this.active = true; this.id = id; this.since = performance.now(); this.pollAt = this.since;
      this.reason = reason; this.maxMs = maxMs || TRAINER.pauseMaxMs;
      if (enabled) setEnabled(false); else releaseAll();
      setStatus('pausada: ' + reason);
    },
    async end(why) {
      if (!this.active) return;
      this.active = false;
      try { await Promise.all([Brain.poll(), VisionMod.poll()]); } catch (_) {}
      Observer.lastDeathAt = performance.now(); Stall.reset();
      console.info('[Evades AI] pausa encerrada: ' + why);
      if (!userStopped && !document.hidden) setEnabled(true);
    },
    tick(now) {
      if (!this.active) return false;
      if (enabled) setEnabled(false);
      setStatus('pausada ' + Math.round((now - this.since) / 1000) + 's: ' + this.reason + ' (F2 retoma)');
      if (now - this.since > this.maxMs) { this.end('tempo maximo da pausa'); return true; }
      if (now - this.pollAt > 1000) {
        this.pollAt = now;
        fetch(API + '/exam', { cache: 'no-store' }).then(r => r.json()).then(j => {
          if (j && !j.busy) this.end('examinadora terminou' + (j.last && j.last.ok ? ' (nova v' + j.last.versao + ')' : ''));
        }).catch(() => {});
      }
      return true;
    },
  };

  /* Ultimos ~4 s do que a Jogadora VIU e DECIDIU (tudo derivado de pixels). */
  const BlackBox = {
    frames: [], max: 170,
    push(s, res, now) {
      const near = s.enemies.map(e => ({
        x: r2(e.x), y: r2(e.y), r: r2(e.r), vx: r2(e.vx), vy: r2(e.vy),
        d: r2(Math.hypot(e.x - s.p.x, e.y - s.p.y) - e.r - s.p.r),
      })).sort((a, b) => a.d - b.d).slice(0, 8);
      const walls = s.wallProbe ? [1, 2, 3, 4, 5, 6, 7, 8].map(a => (s.wallProbe(DIRS[a][0], DIRS[a][1]) ? 1 : 0)) : [];
      this.frames.push({
        t: Math.round(now), v: r2(s.p.v), goal: s.goal ? [r2(s.goal.x / 40), r2(s.goal.y / 40)] : [0, 0],
        act: res.action, emg: res.emergency ? 1 : 0, clr: Number.isFinite(res.clearance) ? r2(res.clearance) : 99,
        costs: res.costs.map(c => Math.round(Math.min(c, 9999))), walls, near,
      });
      if (this.frames.length > this.max) this.frames.shift();
    },
    dump() { const f = this.frames; this.frames = []; return f; },
  };

  /* Clipe da morte: guarda um quadro da TELA (pixels do canvas, nada da memoria do jogo)
     a cada 0,3 s. Na morte, os ultimos ~2,5 s vao para o OLHEIRO (modelo de visao do Ollama).
     v5.5: com a aba do jogo escondida o navegador congela o canvas; quadros velhos nao vao (eram de outra cena). */
  const ClipRec = {
    every: 300, keep: 12, width: 448, frames: [], off: null, octx: null, last: 0,
    tick(now) {
      if (now - this.last < this.every || document.hidden) return;
      this.last = now;
      const c = Vision.findCanvas(); if (!c || !c.width) return;
      try {
        if (!this.off) { this.off = document.createElement('canvas'); this.octx = this.off.getContext('2d'); }
        const w = this.width, h = Math.max(1, Math.round(c.height * w / c.width));
        if (this.off.width !== w) this.off.width = w;
        if (this.off.height !== h) this.off.height = h;
        this.octx.drawImage(c, 0, 0, w, h);
        const img = this.off.toDataURL('image/jpeg', 0.72).split(',')[1];
        const act = (BlackBox.frames[BlackBox.frames.length - 1] || {}).act || 0;
        this.frames.push({ t: Math.round(now), act, img });
        if (this.frames.length > this.keep) this.frames.shift();
      } catch (_) { /* canvas indisponivel: segue sem clipe */ }
    },
    dump(now) {
      // descarta quadros do instante da morte (o Ravel teleporta o jogador) e manda os ~4 s antes
      const f = this.frames.filter(x => x.t <= now - 120 && x.t >= now - 6000).slice(-8)
        .map(x => ({ antesMs: Math.round(now - x.t), act: x.act, img: x.img }));
      this.frames = [];
      return f;
    },
  };
  setInterval(() => ClipRec.tick(performance.now()), 100);

  /* Upgrades: Speed -> Regen -> habilidades 1/2 alternadas. Nunca ativa habilidade.
     Confirma a compra comparando pixels da HUD antes/depois (sem ler memoria). */
  /* Upgrades: Speed -> Regen -> habilidades 1/2 alternadas. Nunca ativa habilidade.
     Confirma a compra comparando pixels da HUD antes/depois (sem ler memoria).
     Se uma etapa nao compra (ja no maximo ou sem pontos), tenta a seguinte; se a seguinte
     comprar, a anterior estava no maximo e e marcada como concluida. */
  const Upgrader = {
    bought: { speed: 0, regen: 0, ability: 0 }, done: { speed: false, regen: false }, nextAbility: '4', phase: 'idle', at: 0,
    sigA: null, sigB: null, key: null, kind: null, off: null, octx: null, skip: 0,
    reset() { this.bought = { speed: 0, regen: 0, ability: 0 }; this.done = { speed: false, regen: false }; this.nextAbility = '4'; this.phase = 'idle'; this.at = 0; this.skip = 0; },
    summary() { return { ...this.bought, speedMax: this.done.speed, regenMax: this.done.regen }; },
    stages() {
      const st = [];
      if (!this.done.speed && this.bought.speed < CFG.upgradeSpeedBuys) st.push(['1', 'speed']);
      if (!this.done.regen && this.bought.regen < CFG.upgradeRegenBuys) st.push(['3', 'regen']);
      st.push([this.nextAbility, 'ability']);
      return st;
    },
    sig() {
      const c = Vision.findCanvas(); if (!c) return null;
      if (!this.off) { this.off = document.createElement('canvas'); this.off.width = 160; this.off.height = 24; this.octx = this.off.getContext('2d', { willReadFrequently: true }); }
      const R = CFG.visionAttrRoi;
      this.octx.drawImage(c, c.width * R.x, c.height * R.y, c.width * R.w, c.height * R.h, 0, 0, 160, 24);
      const d = this.octx.getImageData(0, 0, 160, 24).data, out = new Uint8Array(160 * 24);
      for (let i = 0, j = 0; i < d.length; i += 4, j++) out[j] = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
      return out;
    },
    diff(a, b) { if (!a || !b) return 0; let n = 0; for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 40) n++; return n / a.length; },
    tick(now) {
      if (now < this.at) return;
      if (this.phase === 'idle') { this.sigA = this.sig(); this.phase = 'noise'; this.at = now + 200; return; }
      if (this.phase === 'noise') {
        this.sigB = this.sig(); this.noise = this.diff(this.sigA, this.sigB);
        const st = this.stages();
        if (this.skip >= st.length) this.skip = 0;
        [this.key, this.kind] = st[this.skip];
        const k = this.key;
        pressUpgrade(k); upgradeHeld.add(k);
        setTimeout(() => { releaseUpgrade(k); upgradeHeld.delete(k); }, 60);
        this.phase = 'verify'; this.at = now + 200; return;
      }
      if (this.phase === 'verify') {
        const changed = this.diff(this.sigB, this.sig());
        if (changed > Math.max(0.004, this.noise * 2.5)) {
          const st = this.stages();
          for (let i = 0; i < this.skip && i < st.length; i++) if (st[i][1] !== 'ability') this.done[st[i][1]] = true;
          this.bought[this.kind]++;
          if (this.kind === 'ability') this.nextAbility = this.nextAbility === '4' ? '5' : '4';
          this.skip = 0; this.phase = 'idle'; this.at = now + 250;
        } else if (this.skip + 1 < this.stages().length) {
          this.skip++; this.phase = 'idle'; this.at = now + 250;
        } else { this.skip = 0; this.phase = 'idle'; this.at = now + 2500; }
      }
    },
  };

  /* Observador de treino: UNICOS dados externos lidos sao deathCounter e inMenu. */
  /* V8: posicao para a vista "as 4 juntas" do /lab (SO para o dono ver; nenhuma rede recebe isso)
     e a area mais longe de cada vida (para a selecao da melhor Jogadora). */
  const PopView = {
    maxArea: 0, at: 0, area: 0, world: '',
    read() {
      try {
        const pl = game.players[0], W = game.worlds[pl.world], A = W.areas[pl.area], b = A.getBoundary();
        const fx = (pl.pos.x - W.pos.x - A.pos.x - b.x) / b.w, fy = (pl.pos.y - W.pos.y - A.pos.y - b.y) / b.h;
        return { area: pl.area | 0, world: W.name || '', fx: Math.max(0, Math.min(1, fx)), fy: Math.max(0, Math.min(1, fy)),
          aw: b.w, ah: b.h, dead: !!(pl.deathTimer > 0 || pl.dead || pl.isDowned) };
      } catch (_) { return null; }
    },
    statsAt: 0, statsFix: 0,
    /* v8.1: velocidade e regen sempre no maximo (iguais para todas as Jogadoras; ninguem gasta pontos) */
    maxStats(now) {
      if (now - this.statsAt < 1000) return;
      this.statsAt = now;
      try {
        if (typeof settings !== 'undefined' && settings) { settings.max_stats = true; settings.no_points = true; }
        const pl = game.players[0];
        if (pl && (pl.speed < pl.maxSpeed || pl.regen < pl.maxRegen || pl.maxEnergy < pl.maxUpgradableEnergy)) {
          pl.upgradeToMaxStats(); pl.points = 0; this.statsFix++;
        }
      } catch (_) {}
    },
    tick(now) {
      const r = this.read();
      if (r) { this.area = r.area; this.world = r.world; if (r.area > this.maxArea) this.maxArea = r.area; }
      this.maxStats(now);
      if (!POP_MODE || window.parent === window || now - this.at < 150) return;
      this.at = now;
      try {
        window.parent.postMessage({ tipo: 'evades-pos', w: POP_SLOT, ...(r || {}), maxArea: this.maxArea,
          aliveMs: Math.round(now - Observer.lastDeathAt), human: !!(typeof Teach !== 'undefined' && Teach.on),
          vida: (typeof Curr !== 'undefined') ? Curr.label() : '',
          enabled, paused: !!(typeof Pause !== 'undefined' && Pause.active),
          spd: (() => { try { const pl = game.players[0]; return [+pl.speed.toFixed(1), +pl.regen.toFixed(1)]; } catch (_) { return null; } })(),
          status: window.EvadesNeural && window.EvadesNeural.status ? window.EvadesNeural.status() : '' }, '*');
      } catch (_) {}
    },
    endLife() { const m = this.maxArea; this.maxArea = this.area; return m; },
  };
  if (POP_MODE) window.addEventListener('message', e => {   // comandos dos botoes do /lab
    const d = e.data;
    if (!d || d.tipo !== 'evades-cmd' || e.source !== window.parent) return;
    if (d.cmd === 'area1') { goArea1('botao do laboratorio'); PopView.maxArea = 0; PopView.area = 0; }
  });

  /* v8.2: DIDATICA PROVA + REVANCHE
     - a vida que comeca na Area 1 e uma PROVA (o placar so conta provas: todas fazem o mesmo teste);
     - depois de morrer ela ganha TRAINER.revanches vidas de TREINO no lugar onde morreu (o Ravel ja a
       coloca no comeco daquela area), para treinar justamente o trecho que a matou;
     - acabaram as revanches: volta para a Area 1 e faz uma prova nova.
     Antes ela renascia para sempre na area onde morreu e ficava presa morrendo em 2 s. */
  const Curr = {
    revanche: 0, provas: 0, treinos: 0,
    afterLife() {
      try {
        if (typeof Teach !== 'undefined' && Teach.on) { this.revanche = 0; return; }   // voce ensinando: voce decide onde jogar
        const lim = Number.isFinite(+TRAINER.revanches) ? +TRAINER.revanches : 2;
        if (lim < 0) return;                                // -1 = comportamento antigo (renasce onde morreu)
        let area = 0; try { area = game.players[0].area | 0; } catch (_) { area = PopView.area | 0; }
        if (area === 0) { this.revanche = 0; this.provas++; return; }     // ja esta na Area 1: a proxima vida e prova
        if (this.revanche < lim) { this.revanche++; this.treinos++; return; }   // revanche no trecho que a matou
        this.revanche = 0; this.provas++;
        goArea1('prova nova: voltou para a Area 1');
      } catch (e) { console.warn('[Evades AI] curriculo', e); }
    },
    label() { return this.revanche ? 'revanche ' + this.revanche + '/' + (TRAINER.revanches | 0) : 'prova'; },
  };

  /* v8.4: TELA DA PROFESSORA. Enquanto voce joga em /professora, todas as Jogadoras ficam paradas na
   * Area 1 (zona segura) e revisam as suas jogadas varias vezes por segundo. Quando voce termina, cada
   * uma comeca uma vida nova da Area 1 (o tempo parado nao conta como vida). */
  const ProfMode = {
    on: false, since: 0, trainAt: 0, uiAt: 0, revisoes: 0,
    set(on) {
      on = !!on;
      if (on === this.on) return;
      this.on = on;
      const NE = window.EvadesNeural;
      if (on) {
        this.since = performance.now(); this.revisoes = 0;
        if (Teach.on) setTeach(false);
        Pause.active = false;
        setEnabled(false);
        goArea1('tela da professora');
        if (NE && NE.discardLife) NE.discardLife();
        setStatus('PARADA: voce esta ensinando na tela da professora');
        console.info('[Evades AI] tela da professora aberta: esta Jogadora parou e vai aprender com voce');
      } else {
        if (NE && NE.discardLife) NE.discardLife();
        goArea1('fim do ensino');
        try { Observer.lastDeathAt = performance.now(); Stall.reset(); } catch (_) {}
        setStatus('voltou a jogar (aprendeu com ' + this.revisoes + ' revisoes das suas jogadas)');
        console.info('[Evades AI] fim do ensino: a Jogadora voltou a jogar');
      }
    },
    tick(now) {
      if (enabled) setEnabled(false);
      try { Observer.lastDeathAt = now; Stall.reset(); } catch (_) {}
      const NE = window.EvadesNeural;
      if (NE && NE.offlineTrain && now - this.trainAt > 250) { this.trainAt = now; if (NE.offlineTrain()) this.revisoes++; }
      if (now - this.uiAt > 1000) {
        this.uiAt = now;
        setStatus('PARADA: voce esta ensinando (tela da professora) | revisou suas jogadas ' + this.revisoes + 'x');
      }
    },
  };

  const Observer = {
    lastDeaths: null, lastDeathAt: performance.now(), menuSince: 0, beatAt: 0,
    telemetry() {
      let deaths = null, menu = null;
      try { menu = typeof inMenu !== 'undefined' ? !!inMenu : null; } catch (_) {}
      try { deaths = Number(game.players[0].deathCounter); } catch (_) {}
      return { deaths: Number.isFinite(deaths) ? deaths : null, menu };
    },
    start() {
      if (!centralCoreTraining) return;
      window.addEventListener('keydown', e => {
        if (!e.isTrusted) return;
        if (e.key === 'F9') userStopped = true; else if (e.key === CFG.hotkey) userStopped = enabled; // apos o toggle
      }, true);
      setInterval(() => this.check(), 50); // 50 ms: a caixa-preta corta perto do instante da morte
    },
    check() {
      const now = performance.now(), t = this.telemetry();
      if (t.menu) {
        if (!this.menuSince) this.menuSince = now;
        if (now - this.menuSince > 1500 && !userStopped) this.autoReset(now);
        return;
      }
      this.menuSince = 0;
      PopView.tick(now);
      // v8.4: a tela da professora esta aberta: esta Jogadora fica PARADA na Area 1 revisando as suas jogadas
      if (ProfMode.on && !IS_PROF) {
        ProfMode.tick(now);
        this.beat(now, true);
        if (t.deaths !== null) this.lastDeaths = t.deaths;     // morte parada nao conta
        return;
      }
      if (IS_PROF && !Teach.on && now - (this.teachTry || 0) > 1500) { this.teachTry = now; setTeach(true); }   // v8.4: na tela da professora quem joga e VOCE
      const paused = Pause.tick(now);
      if (!paused && !enabled && !userStopped && !document.hidden && now - (this.enableTry || 0) > 1000) { this.enableTry = now; setEnabled(true); }
      this.beat(now, paused);
      if (t.deaths === null) return;
      if (this.lastDeaths === null || t.deaths < this.lastDeaths) { this.lastDeaths = t.deaths; return; }
      if (t.deaths > this.lastDeaths) { const n = t.deaths - this.lastDeaths; this.lastDeaths = t.deaths; this.onDeath(n, now); }
    },
    beat(now, paused) {
      if (now - this.beatAt < 3000) return;      // v8.4: a cada 3 s (antes 5 s) para parar/voltar rapido com a professora
      this.beatAt = now;
      postJSON('/heartbeat', { brainVersion: Brain.version, visionVersion: VisionMod.version, aliveMs: Math.round(now - this.lastDeathAt), enabled,
        paused: !!paused, stillMs: Math.round(Stall.lifeMs), professora: ProfMode.on,
        spd: (() => { try { const pl = game.players[0]; return [+pl.speed.toFixed(1), +pl.regen.toFixed(1)]; } catch (_) { return null; } })() })
        .then(r => r && r.json()).then(j => {
          if (j && j.trainer) Object.assign(TRAINER, j.trainer);
          if (j && typeof j.professora === 'boolean' && !IS_PROF && POP_SLOT !== 'c') ProfMode.set(j.professora);
        }).catch(() => {});
    },
    afterReport(j, what) {
      if (j && j.pause && (TRAINER.pauseOnDeath || j.force)) Pause.start(j.id, (j.w ? 'destravando depois da ' + what : 'examinadora analisando ' + what + ' ' + j.id), (j.pause_max_s || 0) * 1000 || undefined);
    },
    onStall(now) {
      const stuckMs = Math.round(Stall.run), cfg = {};
      for (const k of Object.keys(TRAINING_LIMITS)) cfg[k] = CFG[k];
      Stall.events++;
      const body = {
        kind: 'parada', count: 0, stuckMs, neural: window.EvadesNeural ? window.EvadesNeural.onStall(now, { area: PopView.endLife() }) : null, stillMs: Math.round(Stall.lifeMs), aliveMs: Math.round(now - this.lastDeathAt),
        brainVersion: Brain.version, visionVersion: VisionMod.version, cfg, upgrades: Upgrader.summary(),
        heading: [r2(Vision.heading.x), r2(Vision.heading.y)], pxPerTile: r2(Vision.pxPerTile),
        frames: BlackBox.dump(), colors: [], clip: ClipRec.dump(now + 120),
      };
      this.lastDeathAt = now; Stall.reset();
      postJSON('/stall', body).then(r => r && r.json()).then(j => this.afterReport(j, 'a parada')).catch(() => {});
      Curr.afterLife();   // v8.2
    },
    onDeath(n, now) {
      const cfg = {}; for (const k of Object.keys(TRAINING_LIMITS)) cfg[k] = CFG[k];
      const stillMs = Math.round(Stall.lifeMs), paused = Pause.active;
      postJSON('/death', {
        count: n, neural: window.EvadesNeural ? window.EvadesNeural.onDeath(n, now, { area: PopView.endLife() }) : null, aliveMs: Math.round(now - this.lastDeathAt), brainVersion: Brain.version, cfg, stillMs, paused,
        heading: [r2(Vision.heading.x), r2(Vision.heading.y)], pxPerTile: r2(Vision.pxPerTile),
        upgrades: Upgrader.summary(), visionVersion: VisionMod.version,
        // o Ravel teleporta o jogador no mesmo instante da morte: descarta os ultimos 120 ms
        frames: BlackBox.dump().filter(f => f.t <= now - 120),
        colors: ((Vision.colorHist || []).filter(c => c.t <= now - 120).pop() || {}).rows || [],
        clip: ClipRec.dump(now),
      }).then(r => r && r.json()).then(j => this.afterReport(j, 'a morte')).catch(() => {});
      this.lastDeathAt = now;
      Stall.reset();
      resetMotion();
      Curr.afterLife();   // v8.2: revanche no lugar da morte ou prova nova da Area 1
    },
    autoReset(now) {
      const btn = document.getElementById('connect');
      if (!btn) return;
      this.menuSince = now + 4000; // evita clique repetido
      Upgrader.reset(); this.lastDeaths = null; this.lastDeathAt = performance.now();
      btn.click();
      postJSON('/event', { type: 'auto-reset' });
    },
  };

  function setEnabled(on) {
    if (on && Bridge.mode === 'windows' && (!Bridge.ready || !Bridge.armed)) {
      setStatus('Conecte Windows e pressione F8 no jogo antes de ligar IA.'); return;
    }
    if (on && !POP_MODE) {   // V8: com 4 Jogadoras, nenhuma rouba o foco (o teclado fica onde voce clicou)
      const cv = gameCanvas();
      window.focus();
      if (cv) { if (!cv.hasAttribute('tabindex')) cv.tabIndex = -1; cv.focus({ preventScroll: true }); }
    }
    if (on && !VK.open && !POP_MODE) { VK.open = true; saveVK(); renderVK(); if (typeof renderVKBtn === 'function') renderVKBtn(); }
    enabled = on;
    if (timer) { clearTimeout(timer); timer = null; }
    if (on) {
      releaseAll(); resetMotion(); contextKey = '';
      const chosen = pickAdapter();
      const ms = (chosen === Vision || chosen === Capture) ? CFG.visionTickMs : CFG.tickMs;
      timer = setTimeout(tick, ms);
    } else { releaseAll(); resetMotion(); }
    renderButton();
  }

  let btn, panel, statusEl, dbgCanvas, vkBtn, typesEl, bridgeEl, transportEl, vkFrame;
  function renderBridge() {
    if (bridgeEl && bridgeEl.textContent !== Bridge.reason) bridgeEl.textContent = Bridge.reason;
    if (transportEl) transportEl.value = Bridge.mode;
  }
  function mountIsolated(content, title, top) {
    const frame = document.createElement('iframe');
    frame.title = title;
    frame.style.cssText = 'position:fixed;border:0;background:transparent;z-index:2147483647;' +
      (top ? 'right:8px;top:8px;width:min(360px,98vw);height:60px' : 'left:12px;bottom:12px;width:190px;height:128px');
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    doc.body.style.cssText = 'margin:0;background:transparent;overflow:hidden';
    content.style.position = 'relative'; content.style.top = 'auto'; content.style.right = 'auto';
    content.style.left = 'auto'; content.style.bottom = 'auto';
    doc.body.appendChild(content);
    if (top) {
      const resize = () => { frame.style.height = Math.ceil(content.getBoundingClientRect().height + 6) + 'px'; };
      new ResizeObserver(resize).observe(content); resize();
      doc.addEventListener('pointerdown', e => {
        if (!e.composedPath().includes(btn) && !e.composedPath().includes(vkBtn) && !e.composedPath().includes(teachBtn) && !e.composedPath().includes(area1Btn)) setEnabled(false);
      }, true);
    }
    doc.defaultView.addEventListener('keydown', e => {
      if (e.key === 'F9') { e.preventDefault(); setEnabled(false); }
    });
    return frame;
  }
  function renderVKBtn() {
    if (!vkBtn) return;
    vkBtn.textContent = '⌨ ' + (VK.open ? 'ON' : 'OFF');
    vkBtn.style.background = VK.open ? '#2563eb' : '#444';
  }
  function setStatus(t) { if (POP_MODE) t = POP_TAG + ' | ' + t; if (statusEl && statusEl.textContent !== t) statusEl.textContent = t; }
  function renderButton() {
    if (!btn) return;
    btn.textContent = 'IA: ' + (enabled ? 'ON' : 'OFF');
    btn.style.background = enabled ? '#1fa34a' : '#b3261e';
  }
  function drawDebug() {
    if (!dbgCanvas) {
      dbgCanvas = document.createElement('canvas');
      dbgCanvas.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483646';
      document.body.appendChild(dbgCanvas);
    }
    const c = Vision.findCanvas(); if (!c) return;
    const r = c.getBoundingClientRect();
    dbgCanvas.width = innerWidth; dbgCanvas.height = innerHeight;
    const g = dbgCanvas.getContext('2d'); g.clearRect(0, 0, dbgCanvas.width, dbgCanvas.height);
    g.strokeStyle = '#ff00ff'; g.lineWidth = 2;
    const boxes = adapter === Capture ? Capture.debugBoxes : Vision.debugBoxes;
    for (const b of boxes) {
      const k = r.width / b.cw;
      g.beginPath(); g.arc(r.left + b.x * k, r.top + b.y * k, b.r * k, 0, Math.PI * 2); g.stroke();
    }
  }
  function buildUI() {
    panel = document.createElement('div');
    panel.style.cssText = 'position:fixed;right:10px;top:10px;z-index:2147483647;font:12px/1.3 system-ui,sans-serif;color:#fff;display:flex;flex-direction:column;gap:4px;align-items:flex-end;user-select:none';
    btn = document.createElement('button');
    btn.style.cssText = 'padding:8px 14px;font:bold 14px system-ui;color:#fff;border:0;border-radius:8px;cursor:pointer;box-shadow:0 2px 6px #0006';
    btn.addEventListener('click', (e) => { e.stopPropagation(); setEnabled(!enabled); btn.blur(); });
    btn.addEventListener('keydown', (e) => e.preventDefault());
    statusEl = document.createElement('div');
    statusEl.style.cssText = 'background:#000a;padding:3px 7px;border-radius:6px;max-width:320px;text-align:right';
    statusEl.textContent = 'pronta';

    const opts = document.createElement('div');
    opts.style.cssText = 'background:#202428;padding:8px;border-radius:6px;display:none;flex-direction:column;gap:6px;text-align:left;width:calc(100% - 18px);box-sizing:border-box;max-height:65vh;overflow:auto';
    const mk = (label, el) => { const l = document.createElement('label'); l.style.cssText = 'display:flex;gap:6px;align-items:center;justify-content:space-between;flex-wrap:wrap'; l.append(label, el); return l; };
    const sel = document.createElement('select');
    const visionOption = document.createElement('option');
    visionOption.value = 'vision';
    visionOption.textContent = 'Modo: visao (pixels)';
    sel.appendChild(visionOption);
    sel.disabled = true;
    const dbg = document.createElement('input'); dbg.type = 'checkbox';
    dbg.addEventListener('change', () => { showDebug = dbg.checked; if (!showDebug && dbgCanvas) dbgCanvas.getContext('2d').clearRect(0, 0, dbgCanvas.width, dbgCanvas.height); });
    const sp = document.createElement('input'); sp.type = 'number'; sp.step = '0.1'; sp.placeholder = 'auto'; sp.style.width = '60px';
    sp.title = 'Deixe em branco: a IA mede a velocidade sozinha pelo deslizamento do chao.';
    sp.addEventListener('change', () => { Vision.speedOverride = parseFloat(sp.value) || 0; Capture.speedOverride = parseFloat(sp.value) || 0; });
    const ppt = document.createElement('input'); ppt.type = 'number'; ppt.step = '1'; ppt.placeholder = 'auto'; ppt.style.width = '60px';
    ppt.addEventListener('change', () => { CFG.visionPxPerTile = parseFloat(ppt.value) || 0; Vision.pxPerTile = 0; });
    const lay = document.createElement('select');
    for (const [v, t] of [['wasd', 'WASD'], ['arrow', 'Setas'], ['both', 'WASD + setas']]) {
      const o = document.createElement('option'); o.value = v; o.textContent = t; if (v === VK.layout) o.selected = true; lay.appendChild(o);
    }
    lay.addEventListener('change', () => { for (const d of Object.keys(KEYMAP)) release(d); held.clear(); VK.layout = lay.value; saveVK(); renderVK(); });
    const ag = document.createElement('input'); ag.type = 'range'; ag.min = '0'; ag.max = '1'; ag.step = '0.05'; ag.value = CFG.aggression; ag.style.width = '90px';
    if (trainingProfile === 'baseline') {
      try { const v = parseFloat(localStorage.getItem('evadesAI.aggr')); if (v >= 0 && v <= 1) { CFG.aggression = v; ag.value = v; } } catch (_) {}
    }
    ag.addEventListener('input', () => { CFG.aggression = parseFloat(ag.value); try { localStorage.setItem('evadesAI.aggr', ag.value); } catch (_) {} });
    transportEl = document.createElement('select');
    for (const [value, label] of [['browser', 'Teclas do navegador'], ['windows', 'Teclas nativas do Windows']]) {
      const option = document.createElement('option'); option.value = value; option.textContent = label; transportEl.appendChild(option);
    }
    transportEl.addEventListener('change', () => {
      releaseAll(); setEnabled(false); Bridge.mode = transportEl.value; renderBridge();
    });
    const pairing = document.createElement('input'); pairing.type = 'password'; pairing.placeholder = 'Codigo da ponte';
    pairing.autocomplete = 'off'; pairing.style.width = '130px'; pairing.setAttribute('aria-label', 'Codigo de pareamento');
    const connectBtn = document.createElement('button'); connectBtn.textContent = 'Conectar Windows';
    connectBtn.addEventListener('click', () => { Bridge.connect(pairing.value); pairing.value = ''; });
    const disconnectBtn = document.createElement('button'); disconnectBtn.textContent = 'Desconectar';
    disconnectBtn.addEventListener('click', () => Bridge.disconnect());
    bridgeEl = document.createElement('div'); bridgeEl.textContent = Bridge.reason; bridgeEl.style.maxWidth = '330px';
    opts.append(mk('Saida de teclado', transportEl), mk('Pareamento local', pairing), connectBtn, disconnectBtn, bridgeEl, sel, mk('Agressividade (cauteloso -> rapido)', ag), mk('Teclas do teclado virtual', lay), mk('Mostrar deteccao (visao)', dbg), mk('Veloc. jogador (vazio = auto)', sp), mk('Pixels por tile', ppt));

    const gear = document.createElement('div');
    gear.textContent = '⚙'; gear.style.cssText = 'cursor:pointer;background:#000a;border-radius:6px;padding:1px 6px;font-size:14px';
    gear.addEventListener('click', () => { opts.style.display = opts.style.display === 'none' ? 'flex' : 'none'; });

    const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:4px;align-items:center';
    vkBtn = document.createElement('button');
    vkBtn.title = 'Teclado virtual (F4). Aberto = a IA joga por ele.';
    vkBtn.style.cssText = 'padding:8px 10px;font:bold 14px system-ui;color:#fff;border:0;border-radius:8px;cursor:pointer;box-shadow:0 2px 6px #0006';
    vkBtn.addEventListener('click', (e) => { e.stopPropagation(); setVKOpen(!VK.open); vkBtn.blur(); });
    vkBtn.addEventListener('keydown', (e) => e.preventDefault());
    teachBtn = document.createElement('button'); teachBtn.title = 'Q: VOCE joga e a rede copia (de novo: a IA volta)';
    area1Btn = document.createElement('button'); area1Btn.title = 'Home: volta para a Area 1 do Central Core'; area1Btn.textContent = '⟲ Área 1';
    for (const b of [teachBtn, area1Btn]) { b.style.cssText = 'padding:8px 10px;font:bold 14px system-ui;color:#fff;border:0;border-radius:8px;cursor:pointer;box-shadow:0 2px 6px #0006;background:#444'; b.addEventListener('keydown', (e) => e.preventDefault()); }
    teachBtn.addEventListener('click', (e) => { e.stopPropagation(); if (!LAB_JOGADORA && !IS_PROF) setTeach(!Teach.on); teachBtn.blur(); });
    if (LAB_JOGADORA || IS_PROF) teachBtn.style.display = 'none';   // v8.4: ensino so pela tela da professora
    area1Btn.addEventListener('click', (e) => { e.stopPropagation(); goArea1('botao'); area1Btn.blur(); });
    renderTeach();
    row.append(gear, area1Btn, teachBtn, vkBtn, btn);
    typesEl = document.createElement('div');
    typesEl.style.cssText = 'background:#000a;padding:3px 7px;border-radius:6px;max-width:320px;text-align:right;display:none;font-size:11px';
    typesEl.title = 'Tipos de inimigo identificados nesta area';
    panel.append(row, statusEl, typesEl, opts);
    mountIsolated(panel, 'Controles da IA', true);
    buildVK(); renderVKBtn();
    renderButton();
  }

  window.addEventListener('keydown', (e) => {
    if (e.isTrusted && !e.repeat && !e.ctrlKey && !e.altKey && (e.key || '').toLowerCase() === TEACH_KEY) {
      e.preventDefault();
      // v8.4: no /lab o Q antigo atrapalhava a Jogadora escolhida: agora o ensino e na tela da professora
      if (LAB_JOGADORA) { setStatus('para ensinar use o botao "Professora" no topo do /lab'); return; }
      if (IS_PROF) return;
      setTeach(!Teach.on); return;
    }
    if (IS_PROF && e.isTrusted && (e.key === CFG.hotkey || e.key === 'F9')) { e.preventDefault(); return; }   // v8.4: a professora nao desliga por tecla
    if (e.isTrusted && !e.repeat && e.key === AREA1_KEY) { e.preventDefault(); goArea1('tecla Home'); return; }
    if (e.isTrusted && e.key === CFG.hotkey && Teach.on) { e.preventDefault(); setTeach(false); return; }
    if (e.key === 'F9' && e.isTrusted) { e.preventDefault(); setEnabled(false); }
    else if (e.key === CFG.hotkey && e.isTrusted && Pause.active) { e.preventDefault(); Pause.end('F2 do usuario'); }
    else if (e.key === CFG.hotkey && e.isTrusted) { e.preventDefault(); setEnabled(!enabled); }
    else if (e.key === CFG.keyboardHotkey && e.isTrusted) { e.preventDefault(); setVKOpen(!VK.open); }
  }, true);

  // Manter o treino ativo ao alternar para outra aba ou ferramenta; F9 desliga explicitamente.
  window.addEventListener('pagehide', () => setEnabled(false));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) setEnabled(false);
    else if (centralCoreTraining) setTimeout(() => { if (!enabled && !Pause.active) setEnabled(true); }, 600);
  });
  document.addEventListener('focusin', e => {
    if (e.target?.matches?.('input,textarea,[contenteditable=true]')) setEnabled(false);
  });

  window.EvadesAI = {
    Teach, setTeach, goArea1, ProfMode, IS_PROF,
    CFG, plan, sweptDistance, resetMotion, Vision, setEnabled, get enabled() { return enabled; },
    Brain, VisionMod, BlackBox, Observer, Upgrader, M, Pause, Stall, TRAINER,
    tick, step, VK, setVKOpen, setDirection, Bridge,
    get decisionMs() { return decisionMs; },
  };

  if (document.body) buildUI(); else window.addEventListener('DOMContentLoaded', buildUI);
  Brain.startPolling();
  VisionMod.startPolling();
  Observer.start();
})();