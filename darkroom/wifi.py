"""The web side of deploy/darkroom-wifi: reads the state it writes and asks it, through sudo, to act."""

from __future__ import annotations

import os
import re
import shlex
import subprocess
import threading
from pathlib import Path
from typing import List, Optional

STATE_DIR = Path(os.environ.get("DARKROOM_WIFI_STATE", "/run/darkroom-wifi"))
HELPER = shlex.split(os.environ.get("DARKROOM_WIFI_HELPER", "sudo -n /usr/local/sbin/darkroom-wifi"))
SETUP_ADDRESS = "10.42.0.1"
SETUP_SSID = "Darkroom Setup"
MODES = ("online", "offline", "hotspot", "connecting")
# nmcli -g separates fields with ":" and escapes a ":" inside a value as "\:".
FIELD_SEPARATOR = re.compile(r"(?<!\\):")


def _read(name: str) -> str:
    try:
        return (STATE_DIR / name).read_text("utf-8").strip()
    except OSError:
        return ""


def mode() -> str:
    """"unmanaged" when the helper isn't running, as on a Mac: Wi-Fi is then not the frame's to change."""
    value = _read("mode")
    return value if value in MODES else "unmanaged"


def status() -> dict:
    current = mode()
    return {
        "mode": current,
        "ssid": _read("ssid") if current == "online" else None,
        "error": _read("error") or None,
        "networks": networks() if current == "hotspot" else [],
        "setup_ssid": SETUP_SSID,
    }


def networks() -> List[dict]:
    best = {}
    for line in _read("networks").splitlines():
        fields = [field.replace("\\:", ":").replace("\\\\", "\\") for field in FIELD_SEPARATOR.split(line)]
        if len(fields) != 3 or not fields[0] or fields[0] == SETUP_SSID:
            continue
        ssid, signal, security = fields
        strength = int(signal) if signal.isdigit() else 0
        if ssid not in best or strength > best[ssid]["signal"]:
            best[ssid] = {"ssid": ssid, "signal": strength, "secured": security not in ("", "--")}
    return sorted(best.values(), key=lambda network: -network["signal"])


def connect(ssid: str, password: str) -> None:
    """Returns at once: joining takes the hotspot down, so the phone can't wait for an answer."""
    _run("connect", f"{ssid}\n{password}\n")


def start_hotspot() -> None:
    _run("hotspot", "")


def _run(command: str, stdin: str) -> None:
    process = subprocess.Popen([*HELPER, command], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True)
    try:
        process.stdin.write(stdin)
        process.stdin.close()
    except (BrokenPipeError, OSError):
        pass
    threading.Thread(target=process.wait, daemon=True).start()


def captive_redirect(host: str, path: str) -> Optional[str]:
    """While the hotspot is up, every name resolves to the frame: send phones' captive checks to setup."""
    if mode() != "hotspot":
        return None
    name = host.split(":")[0].lower()
    if name in ("localhost", "127.0.0.1"):
        return None
    if name != SETUP_ADDRESS or path == "/":
        return f"http://{SETUP_ADDRESS}/setup"
    return None
