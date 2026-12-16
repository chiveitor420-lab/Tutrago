#!/usr/bin/env bash
# TuTrago POS - abre la caja en Chrome a pantalla completa imprimiendo sin diálogo.
URL="${1:-https://tutrago-pos.vercel.app}"
CHROME="$(command -v google-chrome || command -v google-chrome-stable || command -v chromium || command -v chromium-browser)"
if [ -z "$CHROME" ]; then echo "No se encontró Chrome/Chromium"; exit 1; fi
exec "$CHROME" --user-data-dir="$HOME/.tutrago-pos" --kiosk-printing --start-fullscreen --app="$URL" --no-first-run
