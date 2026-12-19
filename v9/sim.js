'use strict';
/* v9 — conversa com um mundo do simulador (evades-trainer servir): linhas JSON + pixels crus. */
const { spawn } = require('child_process');
class Sim {
  constructor(exe, args = []) {
    this.p = spawn(exe, ['servir', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.buf = Buffer.alloc(0); this.fila = []; this.erro = '';
    this.p.stdout.on('data', d => { this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d; this._ler(); });
    this.p.stderr.on('data', d => { this.erro = (this.erro + d).slice(-4000); });
    this.p.on('exit', c => { for (const f of this.fila.splice(0)) f.rej(new Error('simulador saiu (' + c + '): ' + this.erro)); this.morto = true; });
  }
  _ler() {
    while (this.fila.length) {
      const f = this.fila[0];
      if (!f.h) {
        const nl = this.buf.indexOf(10); if (nl < 0) return;
        f.h = JSON.parse(this.buf.subarray(0, nl).toString('utf8')); this.buf = this.buf.subarray(nl + 1);
      }
      const n = f.h.bytes | 0;
      if (this.buf.length < n) return;
      if (n) { f.h.px = Buffer.from(this.buf.subarray(0, n)); }
      this.buf = this.buf.subarray(n);
      this.fila.shift(); f.res(f.h);
    }
  }
  /* devolve o cabeçalho (+ px). Com prof:true, h.plano é outra promessa: o plano da Professora chega
   * depois do quadro, então a visão da Jogadora roda enquanto ela pensa. */
  cmd(o) {
    if (this.morto) return Promise.reject(new Error('simulador parado: ' + this.erro));
    const h = new Promise((res, rej) => this.fila.push({ res, rej, h: null }));
    let plano = null;
    if (o.prof) plano = new Promise((res, rej) => this.fila.push({ res: v => res(v.prof), rej, h: null }));
    this.p.stdin.write(JSON.stringify(o) + '\n');
    return h.then(v => { v.plano = plano; return v; });
  }
  fechar() { try { this.p.stdin.write('{"c":"sair"}\n'); this.p.stdin.end(); } catch (_) {} }
}
module.exports = { Sim };
