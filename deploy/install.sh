#!/usr/bin/env bash
# Run on the Pi, as the desktop user, from inside the copied repo: ./deploy/install.sh
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="${DARKROOM_DATA:-$HOME/darkroom-data}"
RUN_USER="$(id -un)"

echo "==> Python environment"
sudo apt-get update
sudo apt-get install -y curl avahi-utils iw
# Trixie's Pi OS image no longer ships a browser; older images name the package chromium-browser.
sudo apt-get install -y chromium || sudo apt-get install -y chromium-browser
if ! command -v uv >/dev/null && [ ! -x "$HOME/.local/bin/uv" ]; then
  curl -LsSf https://astral.sh/uv/install.sh | sh
fi
UV="$(command -v uv || echo "$HOME/.local/bin/uv")"
(cd "$REPO_DIR" && "$UV" sync --frozen --no-dev)
mkdir -p "$DATA_DIR"

echo "==> Server service"
sed -e "s|@USER@|$RUN_USER|g" -e "s|@REPO@|$REPO_DIR|g" -e "s|@DATA@|$DATA_DIR|g" \
  "$REPO_DIR/deploy/darkroom.service" | sudo tee /etc/systemd/system/darkroom.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now darkroom.service

echo "==> Desktop: autologin, labwc, no screen blanking"
sudo raspi-config nonint do_boot_behaviour B4
sudo raspi-config nonint do_wayland W3 || true
sudo raspi-config nonint do_blanking 1
if [ "$(hostname)" != "darkroom" ]; then
  sudo raspi-config nonint do_hostname darkroom
fi

echo "==> Keep Wi-Fi awake"
# The Pi's Wi-Fi power saving lets the frame drop off the network or answer slowly after sitting idle.
# Takes effect from the next reboot, so an install over Wi-Fi doesn't cut its own connection.
sudo mkdir -p /etc/NetworkManager/conf.d
printf '[connection]\nwifi.powersave = 2\n' | sudo tee /etc/NetworkManager/conf.d/darkroom-wifi.conf >/dev/null

echo "==> Wi-Fi setup hotspot"
# With no known network in reach, the frame puts up an open "Darkroom Setup" Wi-Fi so the owner can
# pick theirs from a phone. The helper runs as root, so it's copied out of the user-writable repo.
sudo install -o root -g root -m 0755 "$REPO_DIR/deploy/darkroom-wifi" /usr/local/sbin/darkroom-wifi
echo "$RUN_USER ALL=(root) NOPASSWD: /usr/local/sbin/darkroom-wifi" | sudo tee /etc/sudoers.d/darkroom-wifi >/dev/null
sudo chmod 0440 /etc/sudoers.d/darkroom-wifi
sudo visudo -cf /etc/sudoers.d/darkroom-wifi >/dev/null
# Every name resolves to the frame on the hotspot, so phones open the setup page by themselves.
sudo mkdir -p /etc/NetworkManager/dnsmasq-shared.d
echo "address=/#/10.42.0.1" | sudo tee /etc/NetworkManager/dnsmasq-shared.d/darkroom-setup.conf >/dev/null
sudo cp "$REPO_DIR/deploy/darkroom-wifi.service" /etc/systemd/system/darkroom-wifi.service
sudo systemctl daemon-reload
sudo systemctl enable --now darkroom-wifi.service

echo "==> Keep the SD card free for photos"
sudo mkdir -p /etc/systemd/journald.conf.d
# Persistent and capped, so the logs from a failed Wi-Fi join survive the power cycle that fixes it.
printf '[Journal]\nStorage=persistent\nSystemMaxUse=50M\n' | sudo tee /etc/systemd/journald.conf.d/darkroom.conf >/dev/null
sudo systemctl restart systemd-journald
sudo apt-get clean

echo "==> Kiosk autostart"
chmod +x "$REPO_DIR/deploy/kiosk.sh"
mkdir -p "$HOME/.config/labwc"
AUTOSTART="$HOME/.config/labwc/autostart"
touch "$AUTOSTART"
if ! grep -q "deploy/kiosk.sh" "$AUTOSTART"; then
  echo "$REPO_DIR/deploy/kiosk.sh &" >> "$AUTOSTART"
fi
# Pi OS's desktop session doesn't always read labwc's own autostart, but it always runs these.
mkdir -p "$HOME/.config/autostart"
cat >"$HOME/.config/autostart/darkroom-kiosk.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Darkroom frame
Exec=$REPO_DIR/deploy/kiosk.sh
X-GNOME-Autostart-enabled=true
DESKTOP

# TODO: Add DARKROOM_SETUP=gift|blank so one install covers both kinds of frame.
#   gift:  run `darkroom startup startup/startup.json --reset --data $DATA_DIR` here and arm the card,
#          failing the install if startup/startup.json is missing, so the frame boots with the photos.
#   blank: skip startup.json and the card, and start with an empty library and home unset, so the owner
#          fills it from their phone. Should not need anything in startup/.
#   Default to blank, so a frame is never gifted with someone else's photos by mistake. Replace the
#   echo lines below with a line that says which setup was used, and document DARKROOM_SETUP in README.md.
echo
echo "Done. Load your photos with:"
echo "  $REPO_DIR/.venv/bin/python -m darkroom startup $REPO_DIR/startup/startup.json --reset --data $DATA_DIR"
echo "Then reboot: sudo reboot"
echo "Showing the card on a test run marks it seen. Re-arm it right before gifting with:"
echo "  $REPO_DIR/.venv/bin/python -m darkroom card on --data $DATA_DIR"
