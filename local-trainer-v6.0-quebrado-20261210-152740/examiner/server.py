"""Servidor Loopback do Laboratorio v6.0."""
import json, mimetypes, os, queue, threading, time, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
CFG = json.loads((ROOT / 'config.json').read_text(encoding='utf-8'))
LOCK = threading.RLock()
JOBS = queue.Queue(maxsize=16)
STATE = {'events': [], 'busy': False}

def dirs():
    for p in ['data/demonstrations', 'data/scenarios', 'models']:
        (ROOT / p).mkdir(parents=True, exist_ok=True)

def log_event(kind, message):
    with LOCK:
        row = {'id': uuid.uuid4().hex, 'time': time.time(), 'kind': kind, 'message': str(message)[:5000]}
        STATE['events'] = (STATE['events'] + [row])[-100:]
        with (ROOT / 'data/events.jsonl').open('a', encoding='utf-8') as f:
            f.write(json.dumps(row, ensure_ascii=False) + '\n')

def examine_worker():
    while True:
        item = JOBS.get()
        STATE['busy'] = True
        try:
            if not CFG.get('examiner_enabled', True): continue
            prompt = {'tarefa': item['kind'], 'pergunta': item.get('message')}
            req = Request(CFG['ollama_url'], data=json.dumps({
                'model': CFG['model'], 'stream': False,
                'messages': [
                    {'role': 'system', 'content': 'Voce e a examinadora do Evades IA v6.0. Auxilie o usuario na analise das mortes e recomendacoes de treino.'},
                    {'role': 'user', 'content': json.dumps(prompt, ensure_ascii=False)}
                ]
            }).encode(), headers={'Content-Type': 'application/json'})
            with urlopen(req, timeout=CFG.get('examiner_timeout_s', 180)) as res:
                data = json.loads(res.read(1000000))
            log_event('examinadora', data.get('message', {}).get('content', ''))
        except Exception as err:
            log_event('erro', f'Ollama indisponivel: {err}')
        finally:
            STATE['busy'] = False
            JOBS.task_done()

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path).path
        if path == '/api/status':
            policy_file = ROOT / 'models' / 'active.json'
            v = json.loads(policy_file.read_text()).get('version') if policy_file.exists() else None
            demos = [json.loads(p.read_text()) for p in (ROOT / 'data/demonstrations').glob('*.json')]
            self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers()
            self.wfile.write(json.dumps({
                'policy': v, 'busy': STATE['busy'], 'events': STATE['events'],
                'demonstrations': [{'id': d['id'], 'samples': len(d.get('samples', [])), 'approved': d.get('approved', False)} for d in demos]
            }).encode())
            return

        if path == '/player/neural.js':
            p = ROOT / 'player' / 'neural.js'
            self.send_response(200); self.send_header('Content-Type', 'application/javascript'); self.end_headers()
            self.wfile.write(p.read_bytes())
            return

        if path.startswith('/jogo/'):
            base = (ROOT / CFG['ravel_dir']).resolve()
            f = (base / path[6:]).resolve()
            if f.is_file() and f.is_relative_to(base):
                self.send_response(200)
                self.send_header('Content-Type', mimetypes.guess_type(str(f))[0] or 'application/octet-stream')
                self.end_headers()
                self.wfile.write(f.read_bytes())
                return

        p = (ROOT / 'examiner' / path.lstrip('/')).resolve()
        if path == '/' or path == '/painel' or not p.exists():
            p = ROOT / 'examiner' / 'painel.html'
        ct = 'text/html' if p.suffix == '.html' else 'text/css' if p.suffix == '.css' else 'application/javascript'
        self.send_response(200); self.send_header('Content-Type', ct); self.end_headers()
        self.wfile.write(p.read_bytes())

    def do_POST(self):
        length = int(self.headers.get('Content-Length', 0))
        data = json.loads(self.rfile.read(length)) if length else {}
        if self.path == '/api/chat':
            JOBS.put({'kind': 'chat', 'message': data.get('msg', '')})
            log_event('voce', data.get('msg', ''))
            self.send_response(200); self.end_headers(); self.wfile.write(b'{"ok":true}')
            return
        self.send_response(404); self.end_headers()

def main():
    dirs()
    threading.Thread(target=examine_worker, daemon=True).start()
    srv = ThreadingHTTPServer(('127.0.0.1', CFG['port']), Handler)
    print(f">> Servidor v6.0 ativo em http://127.0.0.1:{CFG['port']}/painel")
    srv.serve_forever()

if __name__ == '__main__':
    main()
