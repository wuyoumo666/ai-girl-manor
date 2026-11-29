#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

echo "=================================================="
echo "  《AI 娘庄园 · 推理对决》一键启动"
echo "=================================================="

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js！请先前往 https://nodejs.org/ 安装 Node.js 18+ (LTS)。"
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "[1/3] 首次运行，正在安装依赖 (npm install)..."
  npm install
fi

if [ ! -f "dist/index.html" ]; then
  echo "[2/3] 首次运行，正在构建前端页面 (npm run build)..."
  npm run build
fi

echo "[3/3] 启动服务并打开 http://localhost:3001 （按 Ctrl+C 停止）..."
(
  sleep 2
  if command -v open >/dev/null 2>&1; then
    open "http://localhost:3001"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "http://localhost:3001"
  fi
) &

exec node server/index.js
