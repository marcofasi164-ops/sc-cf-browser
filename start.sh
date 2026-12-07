#!/bin/bash
# Start script for Render/Railway
# Starts Xvfb in background, then the Node server

echo "[start.sh] Starting Xvfb..."
Xvfb :99 -screen 0 1280x720x24 -ac -nolisten tcp &
XVFB_PID=$!
sleep 2

# Check Xvfb is running
if ! kill -0 $XVFB_PID 2>/dev/null; then
  echo "[start.sh] ERROR: Xvfb failed to start"
else
  echo "[start.sh] Xvfb started (PID $XVFB_PID), DISPLAY=:99"
fi

# Check chrome is available — try multiple paths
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

echo "[start.sh] Starting Node server..."
exec node server.mjs
