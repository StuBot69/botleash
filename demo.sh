#!/usr/bin/env bash
# One command: ./demo.sh
# Starts a private copy of the browser with the gate on, a pretend shop, and an "agent" that tries to pay.
# You answer the pop-ups. Nothing leaves this machine; the card is a published test number.
set -euo pipefail
cd "$(dirname "$0")"

command -v node >/dev/null || { echo "Needs Node.js 20 or newer: https://nodejs.org"; exit 1; }
[ -d node_modules ] || { echo "Installing packages (first run only) ..."; npm install --no-audit --no-fund; }

if [ -z "${CAMOUFOX_EXECUTABLE:-}" ]; then
  for base in "$HOME/Library/Caches/camoufox" "$HOME/.cache/camoufox"; do
    found="$(ls -d "$base"/browsers/official/*/Camoufox.app/Contents/MacOS/camoufox "$base"/browsers/official/*/camoufox 2>/dev/null | head -1 || true)"
    [ -n "$found" ] && { export CAMOUFOX_EXECUTABLE="$found"; break; }
  done
fi
[ -n "${CAMOUFOX_EXECUTABLE:-}" ] && [ -x "$CAMOUFOX_EXECUTABLE" ] || {
  echo "Can't find the Camoufox browser. Run: npx camoufox-js fetch"
  echo "or set CAMOUFOX_EXECUTABLE to its path."
  exit 1
}

exec node demos/gate-demo.mjs
