"""Versionamento do brain.js: backup a cada mudanca, changelog e rollback."""
import re, shutil, subprocess, time
from pathlib import Path
from common import BRAIN_PATH, BACKUP_DIR, CHANGELOG, ROOT, append_jsonl, read_jsonl, now_iso, log

VER_RE = re.compile(r"^// @brain-version (\d+)", re.M)

def read_brain():
    return BRAIN_PATH.read_text(encoding="utf-8")

def version_of(code: str) -> int:
    m = VER_RE.search(code)
    return int(m.group(1)) if m else 0

def current_version() -> int:
    return version_of(read_brain())

def set_version(code: str, v: int) -> str:
    if VER_RE.search(code):
        return VER_RE.sub(f"// @brain-version {v}", code, count=1)
    return f"// @brain-version {v}\n" + code

def backup_path(v: int) -> Path:
    found = sorted(BACKUP_DIR.glob(f"brain_v{v:04d}_*.js"))
    return found[-1] if found else None

def backup_current(tag="") -> Path:
    code = read_brain()
    v = version_of(code)
    existing = backup_path(v)
    if existing and existing.read_text(encoding="utf-8") == code:
        return existing
    p = BACKUP_DIR / f"brain_v{v:04d}_{time.strftime('%Y%m%d-%H%M%S')}{tag}.js"
    p.write_text(code, encoding="utf-8")
    return p

def next_version() -> int:
    nums = [current_version()]
    for p in BACKUP_DIR.glob("brain_v*_*.js"):
        m = re.match(r"brain_v(\d+)_", p.name)
        if m:
            nums.append(int(m.group(1)))
    return max(nums) + 1

def _git_commit(message: str):
    """Opcional (config.json: "git_commit": true). Desligado por padrao para nao misturar com outros commits."""
    from common import load_config
    if not load_config().get("git_commit", False):
        return
    try:
        subprocess.run(["git", "add", "player/brain.js", "backups", "changelog.jsonl"], cwd=ROOT, check=False,
                       capture_output=True, timeout=20)
        subprocess.run(["git", "commit", "-m", message], cwd=ROOT, check=False, capture_output=True, timeout=20)
    except Exception:
        pass

def promote(new_code: str, info: dict) -> int:
    """Salva backup da versao atual, grava a nova e registra no changelog."""
    old_v = current_version()
    bak = backup_current()
    v = next_version()
    code = set_version(new_code, v)
    BRAIN_PATH.write_text(code, encoding="utf-8")
    (BACKUP_DIR / f"brain_v{v:04d}_{time.strftime('%Y%m%d-%H%M%S')}.js").write_text(code, encoding="utf-8")
    entry = {"at": now_iso(), "type": "promote", "from": old_v, "to": v, "backup_of_previous": bak.name, **info}
    append_jsonl(CHANGELOG, entry)
    _git_commit(f"brain v{v}: {info.get('motivo', '')[:60]}")
    log(f"cerebro v{old_v} -> v{v} ({info.get('source')}): {info.get('motivo', '')}")
    return v

def rollback(to_version: int, reason: str) -> int:
    src = backup_path(to_version)
    if not src:
        raise FileNotFoundError(f"backup da versao {to_version} nao encontrado em {BACKUP_DIR}")
    old_v = current_version()
    backup_current()
    v = next_version()  # rollback vira uma versao nova (historico nunca e apagado)
    code = set_version(src.read_text(encoding="utf-8"), v)
    BRAIN_PATH.write_text(code, encoding="utf-8")
    (BACKUP_DIR / f"brain_v{v:04d}_{time.strftime('%Y%m%d-%H%M%S')}_rollback.js").write_text(code, encoding="utf-8")
    append_jsonl(CHANGELOG, {"at": now_iso(), "type": "rollback", "from": old_v, "to": v, "restored": to_version, "motivo": reason})
    _git_commit(f"brain v{v}: rollback para v{to_version}")
    log(f"ROLLBACK v{old_v} -> v{v} (conteudo da v{to_version}): {reason}")
    return v

def history(last=20):
    return read_jsonl(CHANGELOG, last=last)
