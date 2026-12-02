#!/usr/bin/env bash
# Music Composer - one-command launcher.
#   ./start.sh         build (first time) and run at http://localhost:8000
#   ./start.sh setup   install + build only
#   ./start.sh dev     hot-reloading dev mode (UI at http://localhost:5173)
set -euo pipefail
cd "$(dirname "$0")"

# Always run the latest version: fetch updates first (never blocks startup if offline).
if [ -d .git ] && [ "${1:-}" != "dev" ] && [ "${NO_UPDATE:-}" = "" ]; then
  echo "▸ Checking for updates…"
  # npm install can rewrite the lockfile, which would make 'git pull' refuse - discard that.
  git checkout -- frontend/package-lock.json 2>/dev/null || true
  BEFORE=$(git rev-parse HEAD)
  if git pull --ff-only -q 2>/dev/null; then
    [ "$BEFORE" != "$(git rev-parse HEAD)" ] && echo "▸ Updated to $(git log -1 --format='%h - %s')"
  else
    echo "▸ (Couldn't update automatically - starting the version you have.)"
  fi
  # pick up new Python/JS dependencies if the update added any
  if [ -x backend/.venv/bin/python ]; then backend/.venv/bin/pip install -q -r backend/requirements.txt; fi
  if [ -d frontend/node_modules ]; then (cd frontend && npm install --no-audit --no-fund --silent); fi
fi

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
  # stop an older copy of the app that may still be holding the port
  (command -v fuser >/dev/null && fuser -k 8000/tcp >/dev/null 2>&1) || pkill -f "uvicorn app:app" 2>/dev/null || true
  URL=http://localhost:8000
  echo "▸ Music Composer is running at $URL  (Ctrl+C to quit)"
  ( sleep 2; (command -v open >/dev/null && open "$URL") || (command -v xdg-open >/dev/null && xdg-open "$URL") || true ) >/dev/null 2>&1 &
  cd backend && exec .venv/bin/uvicorn app:app --host 127.0.0.1 --port 8000
fi
