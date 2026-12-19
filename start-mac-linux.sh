#!/usr/bin/env bash
set -e

if command -v git >/dev/null 2>&1 && [ -d ".git" ]; then
  echo "Checking GitHub for latest updates (git pull --ff-only)..."
  git pull --ff-only || echo "[WARN] Could not pull updates (offline or local edits); starting local copy..."
fi

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js 20+ is not installed. Install it from https://nodejs.org/"
  exit 1
fi

echo "Starting SkyBlock CoinDesk live server (12s cadence)..."
(sleep 4 && (open "http://127.0.0.1:3456" 2>/dev/null || xdg-open "http://127.0.0.1:3456" 2>/dev/null || true)) &
node server.js
