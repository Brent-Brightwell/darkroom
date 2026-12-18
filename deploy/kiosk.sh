#!/usr/bin/env bash
# Started by labwc at login: waits for the server, then keeps Chromium full-screen on the frame.
set -u

URL="${DARKROOM_FRAME_URL:-http://localhost/frame}"
ALIVE_URL="${URL%/frame}/api/frame/alive"
CHROMIUM="$(command -v chromium || command -v chromium-browser)"
# A crashed tab ("Aw, Snap!") leaves Chromium running, so watch the page's heartbeat instead.
QUIET_LIMIT_SECONDS=300
STARTUP_GRACE_SECONDS=180
CHECK_EVERY_SECONDS=20

# Started from both labwc's autostart and the desktop's, so only the first copy carries on.
exec 8>"${XDG_RUNTIME_DIR:-/tmp}/darkroom-kiosk.lock"
flock -n 8 || exit 0
if [ -z "$CHROMIUM" ]; then
  echo "darkroom kiosk: no chromium or chromium-browser installed" >&2
  exit 1
fi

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
    "$URL" &
  browser=$!
  launched=$SECONDS
  while kill -0 "$browser" 2>/dev/null; do
    sleep "$CHECK_EVERY_SECONDS"
    # Server down means no answer: that's for systemd to fix, not a reason to restart Chromium.
    quiet="$(curl -fs --max-time 5 "$ALIVE_URL" || echo 0)"
    [[ "$quiet" =~ ^[0-9]+$ ]] || quiet=0
    if (( SECONDS - launched > STARTUP_GRACE_SECONDS && quiet > QUIET_LIMIT_SECONDS )); then
      kill "$browser" 2>/dev/null
      sleep 10
      kill -9 "$browser" 2>/dev/null
    fi
  done
  wait "$browser" 2>/dev/null
  sleep 3
done
