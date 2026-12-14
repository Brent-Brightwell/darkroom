#!/usr/bin/env bash
# Started by labwc at login: waits for the server, then keeps Chromium full-screen on the frame.
set -u

URL="${DARKROOM_FRAME_URL:-http://localhost/frame}"
CHROMIUM="$(command -v chromium || command -v chromium-browser)"

until curl -fs -o /dev/null "$URL"; do sleep 2; done

while true; do
  "$CHROMIUM" \
    --kiosk \
    --noerrdialogs \
    --disable-infobars \
    --disable-session-crashed-bubble \
    --no-first-run \
    --incognito \
    --password-store=basic \
    --check-for-update-interval=31536000 \
    "$URL"
  sleep 3
done
