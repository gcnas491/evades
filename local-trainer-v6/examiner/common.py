"""Caminhos, configuracao e limites compartilhados pela IA EXAMINADORA."""
import json, os, threading, time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLAYER_DIR = ROOT / "player"
BRAIN_PATH = PLAYER_DIR / "brain.js"
BACKUP_DIR = ROOT / "backups"
DATA_DIR = ROOT / "data"
DEATHS_DIR = DATA_DIR / "deaths"
SCEN_DIR = DATA_DIR / "scenarios"
CLIPS_DIR = DATA_DIR / "clips"
CHANGELOG = ROOT / "changelog.jsonl"
EVENTS = DATA_DIR / "events.jsonl"
TOOLS_DIR = ROOT / "tools"

# Limites seguros: identicos aos do userscript (TRAINING_LIMITS).
TRAINING_LIMITS = {
    "hardMargin": (0.20, 0.70), "softRange": (1.5, 3.5), "softWeight": (2, 8), "goalWeight": (7, 16),
    "edgeWeight": (2, 6), "edgeRange": (1.2, 2.5), "reversePenalty": (0.5, 2.5), "switchPenalty": (0.3, 1.2),
    "aggression": (0.20, 0.85), "t1": (0.18, 0.35), "t2": (0.5, 1.1), "visionRadiusPadding": (0.10, 0.35),
    "fastEnemyPad": (0.0, 0.40), "wallRepelWeight": (0.0, 6.0), "wallRepelRange": (0.3, 1.5),
}

_lock = threading.Lock()

def load_config():
    cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
    cands = [cfg.get("ravel_dir", "../ravel-sandbox/ravel-main"), "../ravel-sandbox/ravel-main", "ravel-sandbox/ravel-main"]
    paths = [(ROOT / c).resolve() for c in cands]
    cfg["ravel_path"] = next((p for p in paths if (p / "index.html").exists()), paths[0])
    return cfg

def ensure_dirs():
    for d in (BACKUP_DIR, DEATHS_DIR, SCEN_DIR, CLIPS_DIR):
        d.mkdir(parents=True, exist_ok=True)

def now_iso():
    return time.strftime("%Y-%m-%dT%H:%M:%S")

def append_jsonl(path: Path, obj):
    with _lock:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(obj, ensure_ascii=False) + "\n")

def read_jsonl(path: Path, last=None):
    if not path.exists():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    return rows[-last:] if last else rows

def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)
    # v5.5: os testes (python -m unittest) nao sujam o historico real do painel
    import sys as _sys
    dest = (DATA_DIR / "events_testes.jsonl") if "unittest" in _sys.modules else EVENTS
    append_jsonl(dest, {"at": now_iso(), "msg": msg})
