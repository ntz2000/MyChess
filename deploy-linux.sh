#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
if [[ "$EUID" -ne 0 ]]; then
  printf '%s\n' '请运行 sudo bash deploy-linux.sh。' >&2
  exit 1
fi
if ! command -v systemctl >/dev/null || [[ ! -d /run/systemd/system ]]; then
  printf '%s\n' '本机没有启用 systemd，可使用 start.sh 启动。' >&2
  exit 1
fi
chess_python="${CHESS_PYTHON:-python3}"
if ! "$chess_python" -c 'import sys; sys.exit(sys.version_info < (3, 10))'; then
  printf '%s\n' '请先安装 Python 3.10 或更新版本，以及对应的 venv 组件。' >&2
  exit 1
fi
chess_app=/opt/quiet-chess
chess_unit=/etc/systemd/system/quiet-chess.service
install -d -m 755 "$chess_app"
if [[ ! -x "$chess_app/.venv/bin/python" ]]; then
  "$chess_python" -m venv "$chess_app/.venv"
fi
if ! cmp -s requirements.txt "$chess_app/.venv/quiet-chess-requirements.txt"; then
  "$chess_app/.venv/bin/python" -m pip install -r requirements.txt
  install -m 644 requirements.txt "$chess_app/.venv/quiet-chess-requirements.txt"
fi
install -m 644 app.py requirements.txt "$chess_app/"
cp -R -- static ops "$chess_app/"
install -m 644 ops/quiet-chess.service "$chess_unit"
if [[ ! -e /etc/quiet-chess.env ]]; then
  install -m 600 ops/service.env.example /etc/quiet-chess.env
fi
systemctl daemon-reload
systemctl enable quiet-chess.service
systemctl restart quiet-chess.service
systemctl --no-pager status quiet-chess.service
printf '默认访问地址 http://服务器公网IP:8888\n'
