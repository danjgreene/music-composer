#!/usr/bin/env bash
# Music Composer - one-command launcher.
#   ./start.sh         build (first time) and run at http://localhost:8000
#   ./start.sh setup   install + build only
#   ./start.sh dev     hot-reloading dev mode (UI at http://localhost:5173)
set -euo pipefail
cd "$(dirname "$0")"

PY=${PYTHON:-python3}
if [ ! -x backend/.venv/bin/python ]; then
  echo "▸ Setting up the Python engine (first run only)…"
  "$PY" -m venv backend/.venv
  backend/.venv/bin/pip install -q --upgrade pip
  backend/.venv/bin/pip install -q -r backend/requirements.txt
fi
if [ ! -d frontend/node_modules ]; then
  echo "▸ Installing the web app (first run only)…"
  (cd frontend && npm install --no-audit --no-fund)
fi

if command -v claude >/dev/null 2>&1; then
  echo "▸ Claude Code found - 'Ask Claude' will use your Anthropic login."
else
  echo "▸ Claude Code not found - everything works except 'Ask Claude'. See README to enable it."
fi

if [ "${1:-}" = "setup" ]; then
  (cd frontend && npx vite build --logLevel warn)
  echo "▸ Setup complete."
  exit 0
fi

if [ "${1:-}" = "dev" ]; then
  (cd backend && .venv/bin/uvicorn app:app --port 8000 --reload) &
  trap 'kill $!' EXIT
  cd frontend && npm run dev
else
  echo "▸ Building the web app…"
  (cd frontend && npx vite build --logLevel warn)
  URL=http://localhost:8000
  echo "▸ Music Composer is running at $URL  (Ctrl+C to quit)"
  ( sleep 2; (command -v open >/dev/null && open "$URL") || (command -v xdg-open >/dev/null && xdg-open "$URL") || true ) >/dev/null 2>&1 &
  cd backend && exec .venv/bin/uvicorn app:app --host 127.0.0.1 --port 8000
fi
