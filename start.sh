#!/bin/bash
# Start script — headless=new mode, no Xvfb needed

# Check chrome is available
echo "[start.sh] Looking for Chrome..."
for p in /usr/bin/google-chrome-stable /usr/bin/google-chrome /usr/bin/chromium /usr/bin/chromium-browser; do
  if [ -x "$p" ]; then
    echo "[start.sh] Found chrome at: $p ($($p --version 2>&1))"
    export CHROME_PATH=$p
    break
  fi
done

if [ -z "$CHROME_PATH" ]; then
  echo "[start.sh] WARNING: No chrome binary found!"
fi

echo "[start.sh] Starting Node server (headless=new, no Xvfb)..."
exec node server.mjs
