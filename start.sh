#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
chess_python="${CHESS_PYTHON:-python3}"
if ! "$chess_python" -c 'import sys; sys.exit(sys.version_info < (3, 10))'; then
  printf '%s\n' '需要 Python 3.10 或更新版本。' >&2
  exit 1
fi
if [[ ! -x .venv/bin/python ]]; then
  "$chess_python" -m venv .venv
fi
if ! cmp -s requirements.txt .venv/quiet-chess-requirements.txt; then
  .venv/bin/python -m pip install -r requirements.txt
  cp -- requirements.txt .venv/quiet-chess-requirements.txt
fi
chess_env=()
if [[ -f .env ]]; then chess_env=(--env-file .env); fi
printf '本机打开 http://127.0.0.1:%s\n' "${CHESS_PORT:-8765}"
exec .venv/bin/python -m uvicorn app:app --host "${CHESS_HOST:-127.0.0.1}" \
  --port "${CHESS_PORT:-8765}" --ws-max-size 4096 --no-access-log "${chess_env[@]}"
