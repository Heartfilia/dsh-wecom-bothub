#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-3210}"
pid_file="${DATA_DIR:-data}/hub-$PORT.pid"
if [ -f "$pid_file" ] && read -r pid < "$pid_file" && [[ "$pid" =~ ^[0-9]+$ ]] &&
  lsof -nP -a -p "$pid" -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 &&
  ps -p "$pid" -o command= | grep -q 'node server/index.mjs'; then
  kill "$pid"
  rm -f "$pid_file"
  echo "工作台已停止"
else
  echo "此目录未启动独立工作台"
fi
