#!/usr/bin/env bash
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Instale o Node.js LTS"; exit 1; }
echo "Jogo:   http://127.0.0.1:8766/jogo/index.html?train=1"
echo "Painel: http://127.0.0.1:8766/painel"
exec python3 examiner/server.py
