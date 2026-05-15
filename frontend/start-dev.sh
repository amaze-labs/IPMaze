#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ node is not installed. Install Node.js 22.12+ (or 20.19+) from https://nodejs.org" >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "❌ npm is not installed." >&2
  exit 1
fi

# Probe backend (non-fatal — frontend can still start)
backend_status=$(curl -s -o /dev/null -w "%{http_code}" --max-time 2 http://localhost:8000/health || echo "000")
if [ "$backend_status" = "200" ]; then
  echo "✅ Backend reachable on http://localhost:8000"
else
  echo "⚠️  Backend not reachable on http://localhost:8000 (status: $backend_status)"
  echo "   Frontend will start but API calls will fail until the backend is up."
  echo "   Run the backend in another terminal:"
  echo "     cd ../backend && uv run fastapi dev main.py"
fi

# Install deps on first run.
if [ ! -d "node_modules" ]; then
  echo "📦 First-time setup: installing dependencies (this can take a minute)…"
  npm install
fi

echo "🚀 Starting Vite on http://localhost:5173"
exec npm run dev
