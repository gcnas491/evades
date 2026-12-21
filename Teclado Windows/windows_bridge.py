"""Ponte local WASD + teclas de upgrade (1-5). Executar apenas no Windows; não abre nem controla o osk.exe.
v9.8: só aceita o SEU servidor (origens.txt ao lado deste arquivo ou --origem http://endereco:porta).
Servidores públicos (evades.io, evades.online) ficam de fora."""
import asyncio
import ctypes
import hmac
import json
import secrets
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

AQUI = Path(__file__).resolve().parent
ORIGENS_TXT = AQUI / 'origens.txt'
TITULO_TXT = AQUI / 'titulo.txt'
PUBLICOS = ('evades.io', 'evades.online')
MOVE = {'w': 0x11, 'a': 0x1E, 's': 0x1F, 'd': 0x20}
UPGRADE = {'1': 0x02, '2': 0x03, '3': 0x04, '4': 0x05, '5': 0x06}   # Velocidade, Energia, Regen, habilidade 1, habilidade 2
KEYS = {**MOVE, **UPGRADE}
TIMEOUT = 0.35
TITULOS = ()


def origem(texto):
    texto = texto.strip()
    if not texto or texto.startswith('#'):
        return None
    if '://' not in texto:
        texto = 'http://' + texto
    u = urlsplit(texto)
    host = (u.hostname or '').lower()
    if u.scheme not in ('http', 'https') or not host:
        raise ValueError('endereço inválido: ' + texto)
    if any(host == p or host.endswith('.' + p) for p in PUBLICOS):
        raise ValueError(host + ' é servidor público: esta ponte é só para o seu servidor')
    return u.scheme + '://' + host + (':' + str(u.port) if u.port else '')


def carregar_origens(argv):
    lista = []
    for i, a in enumerate(argv):
        if a == '--origem' and i + 1 < len(argv):
            lista.append(argv[i + 1])
    if not lista and ORIGENS_TXT.exists():
        lista = ORIGENS_TXT.read_text(encoding='utf-8').splitlines()
    if not lista:
        print('Qual o endereço do seu servidor? (o mesmo da barra do navegador, ex.: http://localhost:8080)')
        lista = [input('> ')]
        ORIGENS_TXT.write_text(lista[0].strip() + '\n', encoding='utf-8')
        print('Guardado em', ORIGENS_TXT, '(edite esse arquivo para trocar).')
    out = set()
    for t in lista:
        o = origem(t)
        if o:
            out.add(o)
            if '//localhost' in o:
                out.add(o.replace('//localhost', '//127.0.0.1'))
    if not out:
        raise ValueError('nenhum endereço válido em origens.txt')
    return out


def carregar_titulos(argv):
    lista = [argv[i + 1] for i, a in enumerate(argv) if a == '--titulo' and i + 1 < len(argv)]
    if not lista and TITULO_TXT.exists():
        lista = [l.strip() for l in TITULO_TXT.read_text(encoding='utf-8').splitlines() if l.strip() and not l.startswith('#')]
    return tuple(t.lower() for t in lista)


class WindowsKeyboard:
    def __init__(self):
        if sys.platform != 'win32':
            raise RuntimeError('Esta ponte só envia teclas no Windows.')
        from ctypes import wintypes
        self.user32 = ctypes.WinDLL('user32', use_last_error=True)
        ULONG_PTR = ctypes.c_size_t
        class KEYBDINPUT(ctypes.Structure):
            _fields_ = [('wVk', wintypes.WORD), ('wScan', wintypes.WORD),
                        ('dwFlags', wintypes.DWORD), ('time', wintypes.DWORD),
                        ('dwExtraInfo', ULONG_PTR)]
        class MOUSEINPUT(ctypes.Structure):
            _fields_ = [('dx', wintypes.LONG), ('dy', wintypes.LONG),
                        ('mouseData', wintypes.DWORD), ('dwFlags', wintypes.DWORD),
                        ('time', wintypes.DWORD), ('dwExtraInfo', ULONG_PTR)]
        class HARDWAREINPUT(ctypes.Structure):
            _fields_ = [('uMsg', wintypes.DWORD), ('wParamL', wintypes.WORD), ('wParamH', wintypes.WORD)]
        class UNION(ctypes.Union):
            _fields_ = [('ki', KEYBDINPUT), ('mi', MOUSEINPUT), ('hi', HARDWAREINPUT)]
        class INPUT(ctypes.Structure):
            _anonymous_ = ('u',)
            _fields_ = [('type', wintypes.DWORD), ('u', UNION)]
        self.INPUT, self.KEYBDINPUT = INPUT, KEYBDINPUT
        self.user32.SendInput.argtypes = (wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int)
        self.user32.SendInput.restype = wintypes.UINT
        self.user32.GetForegroundWindow.restype = wintypes.HWND
        self.user32.GetWindowTextW.argtypes = (wintypes.HWND, wintypes.LPWSTR, ctypes.c_int)
        self.user32.GetClassNameW.argtypes = (wintypes.HWND, wintypes.LPWSTR, ctypes.c_int)
        self.held = set()

    def foreground(self):
        hwnd = self.user32.GetForegroundWindow()
        title, cls = ctypes.create_unicode_buffer(512), ctypes.create_unicode_buffer(128)
        self.user32.GetWindowTextW(hwnd, title, 512)
        self.user32.GetClassNameW(hwnd, cls, 128)
        browser = cls.value in {'Chrome_WidgetWin_1', 'MozillaWindowClass'}
        game = not TITULOS or any(t in title.value.lower() for t in TITULOS)   # titulo.txt (opcional) restringe a janela
        return hwnd if browser and game else None

    def hotkey(self, key):
        return bool(self.user32.GetAsyncKeyState(key) & 0x8000)

    def set_keys(self, wanted):
        changes = [(k, True) for k in self.held - wanted] + [(k, False) for k in wanted - self.held]
        if not changes:
            return
        inputs = (self.INPUT * len(changes))()
        for i, (key, up) in enumerate(changes):
            inputs[i].type = 1  # INPUT_KEYBOARD
            inputs[i].ki = self.KEYBDINPUT(0, KEYS[key], 0x0008 | (0x0002 if up else 0), 0, 0)
        self.held |= wanted
        if self.user32.SendInput(len(inputs), inputs, ctypes.sizeof(self.INPUT)) != len(inputs):
            raise RuntimeError('Windows recusou as teclas. Não execute o navegador como administrador.')
        self.held = set(wanted)


@dataclass
class Controller:
    keyboard: object
    clock: object = time.monotonic
    armed_window: object = None
    last_state: float = 0.0
    seq: int = -1
    authenticated: bool = False
    reason: str = 'Conecte o script; depois pressione F8 no jogo.'
    f8_was_down: bool = False
    f9_was_down: bool = False
    held: set = field(default_factory=set)

    def stop(self, reason='Parado; F8 para autorizar novamente.'):
        self.armed_window = None
        self.held.clear()
        self.reason = reason
        self.keyboard.set_keys(set())

    def check(self):
        f8, f9 = self.keyboard.hotkey(0x77), self.keyboard.hotkey(0x78)
        if f9:
            self.stop('Parada de emergência F9.')
        elif f8 and not self.f8_was_down and self.authenticated:
            window = self.keyboard.foreground()
            if window:
                self.armed_window = window
                self.last_state = self.clock()
                self.reason = 'Windows autorizado; ative IA com F2.'
        self.f8_was_down, self.f9_was_down = f8, f9
        if self.armed_window is not None:
            if self.keyboard.foreground() != self.armed_window:
                self.stop('Janela mudou; teclas liberadas.')
            elif self.clock() - self.last_state > TIMEOUT:
                self.stop('Sem sinal do script; teclas liberadas.')

    def state(self, message):
        if not self.authenticated:
            raise ValueError('Conexão não autenticada.')
        keys, seq = message.get('keys'), message.get('seq')
        if type(seq) is not int or seq <= self.seq or seq > 2**53:
            raise ValueError('Sequência inválida.')
        if not isinstance(keys, list) or len(keys) > 3 or any(type(k) is not str or k not in KEYS for k in keys):
            raise ValueError('Somente WASD e 1-5.')
        if sum(k in MOVE for k in keys) > 2 or sum(k in UPGRADE for k in keys) > 1:
            raise ValueError('No máximo duas direções e uma tecla de upgrade.')
        wanted = set(keys)
        if len(wanted) != len(keys) or {'w', 's'} <= wanted or {'a', 'd'} <= wanted:
            raise ValueError('Direções conflitantes.')
        self.seq, self.last_state = seq, self.clock()
        self.check()
        if self.armed_window is not None:
            self.keyboard.set_keys(wanted)
            self.held = wanted
        return {'type': 'status', 'armed': self.armed_window is not None, 'reason': self.reason}


class BridgeServer:
    def __init__(self, keyboard, token):
        self.controller = Controller(keyboard)
        self.token = token
        self.client = None

    async def handler(self, socket):
        if self.client is not None:
            await socket.close(1008, 'Já existe uma conexão.')
            return
        self.client = socket
        c = self.controller
        try:
            raw = await asyncio.wait_for(socket.recv(), timeout=3)
            message = json.loads(raw)
            token = message.get('token') if isinstance(message, dict) else None
            if message.get('type') != 'auth' or not isinstance(token, str) or not hmac.compare_digest(token, self.token):
                await socket.close(1008, 'Pareamento inválido.')
                return
            c.authenticated, c.seq = True, -1
            c.stop('Conectado. Pressione F8 com o jogo em primeiro plano.')
            await socket.send(json.dumps({'type': 'ready'}))
            async for raw in socket:
                message = json.loads(raw)
                if not isinstance(message, dict) or message.get('type') != 'state':
                    raise ValueError('Mensagem inválida.')
                await socket.send(json.dumps(c.state(message)))
        except (ValueError, TypeError, AttributeError, asyncio.TimeoutError):
            c.stop('Mensagem inválida; teclas liberadas.')
            await socket.close(1008, 'Mensagem recusada.')
        except Exception:
            print('Conexão encerrada ou falha de teclado; autorizacao desativada.')
        finally:
            try:
                c.stop('Desconectado; teclas liberadas.')
            finally:
                c.authenticated = False
                self.client = None

    async def watchdog(self):
        while True:
            try:
                self.controller.check()
            except Exception:
                self.controller.armed_window = None
                self.controller.reason = 'Falha no envio de teclas; reinicie a ponte.'
                try:
                    self.controller.keyboard.set_keys(set())
                except Exception:
                    pass
            await asyncio.sleep(0.025)


async def main():
    global TITULOS
    from websockets.asyncio.server import serve
    origens = carregar_origens(sys.argv[1:])
    TITULOS = carregar_titulos(sys.argv[1:])
    keyboard = WindowsKeyboard()
    token = secrets.token_urlsafe(24)
    bridge = BridgeServer(keyboard, token)
    print('EVADES — Ponte Windows (somente neste computador)')
    print('Código temporário de pareamento:', token)
    print('Cole o código nas configurações do Userscript e clique Conectar Windows.')
    print('No jogo: F8 autoriza, F2 liga IA, F9 para imediatamente. Ctrl+C encerra.')
    print('Não abra a porta 8765 no roteador. Não execute como administrador.')
    print('Aceita só:', ', '.join(sorted(origens)))
    if TITULOS:
        print('Só na janela com título contendo:', ', '.join(TITULOS))
    try:
        async with serve(bridge.handler, '127.0.0.1', 8765, origins=list(origens),
                         max_size=512, max_queue=4, compression=None):
            await bridge.watchdog()
    finally:
        bridge.controller.stop('Encerrado.')


if __name__ == '__main__':
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print('Encerrado; teclas liberadas.')
    except (RuntimeError, OSError, ImportError, ValueError) as error:
        print('Não foi possível iniciar:', error)
        sys.exit(1)
