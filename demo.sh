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
    if [ -n "$found" ]; then export CAMOUFOX_EXECUTABLE="$found"; break; fi
  done
fi
if [ -z "${CAMOUFOX_EXECUTABLE:-}" ]; then
  echo "(No Camoufox found in the usual places: the server will use the one npm install fetched.)"
fi

exec node demos/gate-demo.mjs
