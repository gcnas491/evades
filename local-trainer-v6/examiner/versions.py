"""Versionamento dos arquivos editaveis da IA JOGADORA (brain.js e vision.js).
Cada mudanca: backup da versao atual, grava a nova, registra no changelog.
Rollback nunca apaga nada: vira uma versao nova com o conteudo antigo."""
import re, subprocess, time
from pathlib import Path
from common import PLAYER_DIR, BACKUP_DIR, CHANGELOG, ROOT, append_jsonl, read_jsonl, now_iso, log


class Module:
    def __init__(self, name, path, tag):
        self.name, self.path, self.tag = name, Path(path), tag
        self.ver_re = re.compile(rf"^// @{tag}-version (\d+)", re.M)

    def read(self):
        return self.path.read_text(encoding="utf-8")

    def version_of(self, code):
        m = self.ver_re.search(code)
        return int(m.group(1)) if m else 0

    def current_version(self):
        return self.version_of(self.read())

    def set_version(self, code, v):
        if self.ver_re.search(code):
            return self.ver_re.sub(f"// @{self.tag}-version {v}", code, count=1)
        return f"// @{self.tag}-version {v}\n" + code

    def backups(self):
        return sorted(BACKUP_DIR.glob(f"{self.name}_v*_*.js"))

    def backup_path(self, v):
        found = sorted(BACKUP_DIR.glob(f"{self.name}_v{v:04d}_*.js"))
        return found[-1] if found else None

    def backup_current(self, tag=""):
        code = self.read()
        v = self.version_of(code)
        existing = self.backup_path(v)
        if existing and existing.read_text(encoding="utf-8") == code:
            return existing
        p = BACKUP_DIR / f"{self.name}_v{v:04d}_{time.strftime('%Y%m%d-%H%M%S')}{tag}.js"
        p.write_text(code, encoding="utf-8")
        return p

    def next_version(self):
        nums = [self.current_version()]
        for p in self.backups():
            m = re.match(rf"{self.name}_v(\d+)_", p.name)
            if m:
                nums.append(int(m.group(1)))
        return max(nums) + 1

    def promote(self, new_code, info):
        old_v = self.current_version()
        bak = self.backup_current()
        v = self.next_version()
        code = self.set_version(new_code, v)
        self.path.write_text(code, encoding="utf-8")
        (BACKUP_DIR / f"{self.name}_v{v:04d}_{time.strftime('%Y%m%d-%H%M%S')}.js").write_text(code, encoding="utf-8")
        append_jsonl(CHANGELOG, {"at": now_iso(), "type": "promote", "module": self.name, "from": old_v, "to": v,
                                 "backup_of_previous": bak.name, **info})
        _git_commit(f"{self.name} v{v}: {info.get('motivo', '')[:60]}")
        log(f"{self.name} v{old_v} -> v{v} ({info.get('source')}): {info.get('motivo', '')}")
        return v

    def rollback(self, to_version, reason):
        src = self.backup_path(to_version)
        if not src:
            raise FileNotFoundError(f"backup {self.name} v{to_version} nao encontrado em {BACKUP_DIR}")
        old_v = self.current_version()
        self.backup_current()
        v = self.next_version()
        code = self.set_version(src.read_text(encoding="utf-8"), v)
        self.path.write_text(code, encoding="utf-8")
        (BACKUP_DIR / f"{self.name}_v{v:04d}_{time.strftime('%Y%m%d-%H%M%S')}_rollback.js").write_text(code, encoding="utf-8")
        append_jsonl(CHANGELOG, {"at": now_iso(), "type": "rollback", "module": self.name, "from": old_v, "to": v,
                                 "restored": to_version, "motivo": reason})
        _git_commit(f"{self.name} v{v}: rollback para v{to_version}")
        log(f"ROLLBACK {self.name} v{old_v} -> v{v} (conteudo da v{to_version}): {reason}")
        return v


BRAIN = Module("brain", PLAYER_DIR / "brain.js", "brain")
VISION = Module("vision", PLAYER_DIR / "vision.js", "vision")
MODULES = {"brain": BRAIN, "vision": VISION}


def _git_commit(message):
    """Opcional (config.json: "git_commit": true)."""
    from common import load_config
    if not load_config().get("git_commit", False):
        return
    try:
        subprocess.run(["git", "add", "player", "backups", "changelog.jsonl"], cwd=ROOT, check=False, capture_output=True, timeout=20)
        subprocess.run(["git", "commit", "-m", message], cwd=ROOT, check=False, capture_output=True, timeout=20)
    except Exception:
        pass


def history(last=20):
    return read_jsonl(CHANGELOG, last=last)

def ai_key():
    """Identifica a combinacao atual (para comparar tempos de sobrevivencia)."""
    return f"b{BRAIN.current_version()}-v{VISION.current_version()}"

# compatibilidade com o codigo antigo (brain)
read_brain = BRAIN.read
version_of = BRAIN.version_of
current_version = BRAIN.current_version
promote = BRAIN.promote
rollback = BRAIN.rollback
