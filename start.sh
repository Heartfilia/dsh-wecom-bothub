#!/bin/bash
# 企微多模型客服工作台 · 启动脚本
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-3210}"
export PORT
URL="http://127.0.0.1:$PORT"
runtime_dir="${DATA_DIR:-data}"
mkdir -p "$runtime_dir"
pid_file="$runtime_dir/hub-$PORT.pid"

if lsof -nP -tiTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  if [ -f "$pid_file" ] && lsof -nP -a -p "$(<"$pid_file")" -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "工作台已在运行：$URL"
    open "$URL"
    exit 0
  fi
  echo "端口 $PORT 已被占用，请指定其他 PORT。" >&2
  exit 1
fi

if ! node -e 'require("node:sqlite")' >/dev/null 2>&1; then
  nvm_script="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
  if [ -s "$nvm_script" ]; then
    set +u
    source "$nvm_script" --no-use
    nvm use --silent 22 || true
    set -u
  fi
  if ! node -e 'require("node:sqlite")' >/dev/null 2>&1; then
    echo '请使用支持 node:sqlite 的 Node.js 22.13 或更高版本。' >&2
    exit 1
  fi
fi

if [ ! -d node_modules ]; then
  if [ -f package-lock.json ]; then
    npm ci --no-fund --no-audit
  else
    npm install --no-fund --no-audit
  fi
fi

if [ "${1:-}" != '--mock' ] && [ -f "$runtime_dir/hub.db" ] && lsof -t "$runtime_dir/hub.db" >/dev/null 2>&1; then
  echo '数据库已由其他工作台使用，请从已运行的 DSH 插件进入，或使用 --mock。' >&2
  exit 1
fi
nohup node server/index.mjs "$@" >> "$runtime_dir/hub.log" 2>&1 &
pid=$!
echo "$pid" > "$pid_file"
for _ in {1..40}; do
  kill -0 "$pid" 2>/dev/null || break
  if curl --max-time 1 -sf "$URL/" >/dev/null; then
    echo "工作台已启动：$URL"
    if [ "${HUB_NO_OPEN:-}" != 1 ]; then open "$URL"; fi
    exit 0
  fi
  sleep 0.25
done
echo "启动失败，请检查 $runtime_dir/hub.log" >&2
exit 1
