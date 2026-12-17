from __future__ import annotations

import socket
import subprocess
import time
from pathlib import Path
from typing import Optional

from flask import Flask, abort, jsonify, redirect, request, send_from_directory
from PIL import UnidentifiedImageError

from . import film, wifi
from .chapters import build_chapters, travel_stats
from .library import UNCHANGED, ImageTooLarge, Library, PhotoNotFound, StorageFull
from .places import Gazetteer

try:
    from pillow_heif import register_heif_opener

    register_heif_opener()
except ImportError:
    pass

MAX_UPLOAD_BYTES = 60 * 1024 * 1024
MEDIA_KINDS = ("developed", "thumbs", "passport")


def create_app(data_dir: Path, public_port: int = 80) -> Flask:
    app = Flask(__name__, static_folder="static", static_url_path="/static")
    app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD_BYTES
    gazetteer = Gazetteer()
    library = Library(data_dir, gazetteer)

    def public(record: dict) -> dict:
        stock = film.STOCKS[record["stock"]]
        version = record["version"]
        return {
            **record,
            "stock_name": stock.name,
            "instant": stock.instant,
            "original": stock.original,
            "image": f"/media/developed/{record['id']}.jpg?v={version}",
            "thumb": f"/media/thumbs/{record['id']}.jpg?v={version}",
        }

    @app.before_request
    def captive_portal():
        target = wifi.captive_redirect(request.host, request.path)
        return redirect(target, code=302) if target else None

    @app.get("/setup")
    def setup_page():
        return send_from_directory(app.static_folder, "setup.html")

    @app.get("/api/wifi")
    def wifi_status():
        return jsonify(wifi.status())

    @app.post("/api/wifi/connect")
    def wifi_connect():
        body = request.get_json(silent=True) or {}
        ssid = str(body.get("ssid") or "").strip()
        password = str(body.get("password") or "")
        if not ssid or len(ssid) > 32 or "\n" in ssid or "\n" in password or len(password) > 63:
            return jsonify(error="Check the network name and password."), 400
        if wifi.mode() == "unmanaged":
            return jsonify(error="This frame's Wi-Fi isn't managed by Darkroom."), 409
        wifi.connect(ssid, password)
        return "", 202

    @app.post("/api/wifi/hotspot")
    def wifi_hotspot():
        if wifi.mode() == "unmanaged":
            return jsonify(error="This frame's Wi-Fi isn't managed by Darkroom."), 409
        wifi.start_hotspot()
        return "", 202

    @app.get("/")
    def upload_page():
        return send_from_directory(app.static_folder, "upload.html")

    @app.get("/frame")
    def frame_page():
        return send_from_directory(app.static_folder, "frame.html")

    @app.get("/media/<kind>/<name>")
    def media(kind: str, name: str):
        if kind not in MEDIA_KINDS:
            abort(404)
        return send_from_directory(library.root / kind, name, max_age=86400)

    cache = {"revision": None, "state": None}

    @app.get("/api/state")
    def state():
        revision = library.revision()
        # The TV polls every few seconds; with thousands of photos, resending everything would swamp a Pi 3B.
        if request.args.get("revision") == revision:
            return jsonify(unchanged=True, revision=revision, address=_address(public_port))
        if cache["revision"] != revision:
            snapshot = library.snapshot()
            settings = snapshot["settings"]
            chapters = build_chapters(snapshot["photos"], gazetteer, settings["home"])
            cache["state"] = {
                "revision": revision,
                "photos": [public(p) for p in snapshot["photos"]],
                "chapters": chapters,
                "stats": travel_stats(snapshot["photos"], chapters),
                "settings": settings,
                "card": snapshot["card"],
                "show_card": snapshot["show_card"],
            }
            cache["revision"] = revision
        return jsonify(**cache["state"], address=_address(public_port))

    @app.patch("/api/settings")
    def settings():
        body = request.get_json(silent=True) or {}
        changes = {}
        if "mode" in body:
            changes["mode"] = body["mode"]
        if "home" in body:
            home = _manual_location(body["home"])
            changes["home"] = {k: home[k] for k in ("name", "lat", "lon")} if home else None
        return jsonify(library.update_settings(**changes))

    @app.post("/api/passport-photo")
    def passport_photo():
        upload_file = request.files.get("photo")
        if upload_file is None:
            return jsonify(error="No photo in the upload."), 400
        try:
            return jsonify(library.set_passport_photo(upload_file.read()))
        except UnidentifiedImageError:
            return jsonify(error="That file isn't a photo Darkroom can read."), 415

    @app.delete("/api/passport-photo")
    def clear_passport_photo():
        return jsonify(library.clear_passport_photo())

    @app.get("/api/storage")
    def storage():
        return jsonify(library.storage())

    @app.get("/api/stocks")
    def stocks():
        return jsonify([{"key": s.key, "name": s.name, "original": s.original} for s in film.STOCKS.values()])

    @app.get("/api/places")
    def places():
        query = request.args.get("q", "")
        return jsonify([{**p.as_location("manual"), "detail": p.detail} for p in gazetteer.search(query)])

    @app.post("/api/photos")
    def upload():
        upload_file = request.files.get("photo")
        if upload_file is None:
            return jsonify(error="No photo in the upload."), 400
        try:
            record = library.add(
                upload_file.read(),
                stock=request.form.get("stock") or None,
                caption=request.form.get("caption", ""),
                stamp=request.form.get("stamp", "1") == "1",
            )
        except UnidentifiedImageError:
            return jsonify(error="That file isn't a photo Darkroom can read."), 415
        return jsonify(public(record)), 201

    @app.patch("/api/photos/<photo_id>")
    def edit(photo_id: str):
        body = request.get_json(silent=True) or {}
        changes = {key: body[key] for key in ("caption", "stock", "stamp") if key in body}
        if "location" in body:
            changes["location"] = _manual_location(body["location"])
        return jsonify(public(library.update(photo_id, **changes)))

    @app.delete("/api/photos/<photo_id>")
    def remove(photo_id: str):
        library.delete(photo_id)
        return "", 204

    heartbeat = {"at": time.monotonic()}

    @app.post("/api/frame/alive")
    def frame_alive():
        heartbeat["at"] = time.monotonic()
        return "", 204

    # Plain seconds, so deploy/kiosk.sh can read it without a JSON parser. Counts from server start
    # until the first heartbeat, so a restarted server doesn't look like a dead frame.
    @app.get("/api/frame/alive")
    def frame_quiet_seconds():
        return str(int(time.monotonic() - heartbeat["at"])), 200, {"Content-Type": "text/plain"}

    @app.post("/api/card/show")
    def show_card():
        library.set_card_visible(True)
        return "", 204

    @app.post("/api/card/seen")
    def card_seen():
        library.set_card_visible(False)
        return "", 204

    @app.errorhandler(PhotoNotFound)
    def missing_photo(_error):
        return jsonify(error="That photo is no longer on the frame."), 404

    @app.errorhandler(StorageFull)
    def storage_full(_error):
        return jsonify(error="The frame's memory card is full. Delete some photos to make room."), 507

    @app.errorhandler(ImageTooLarge)
    def image_too_large(_error):
        return jsonify(error="That photo has too many pixels for the frame. Try a smaller copy, or a JPEG."), 413

    @app.errorhandler(413)
    def too_large(_error):
        return jsonify(error="That photo is too large (60 MB max)."), 413

    return app


def _manual_location(value) -> Optional[dict]:
    if not value:
        return None
    try:
        lat, lon = float(value["lat"]), float(value["lon"])
    except (KeyError, TypeError, ValueError):
        abort(400)
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        abort(400)
    return {"name": str(value.get("name") or f"{lat:.3f}, {lon:.3f}"), "lat": lat, "lon": lon, "source": "manual"}


MDNS_NAME_TTL_SECONDS = 300
_mdns_cache = {"ip": None, "name": None, "at": 0.0}


def _address(port: int) -> dict:
    ip = _lan_ip()
    suffix = "" if port == 80 else f":{port}"
    return {"url": f"http://{_mdns_name(ip)}{suffix}", "ip": ip, "port": port, "wifi": wifi.mode(), "setup_ssid": wifi.SETUP_SSID}


# Avahi renames the frame to darkroom-2.local when another device already has the name, so ask it
# which name it published rather than trusting the hostname. Cached: the TV polls every few seconds.
def _mdns_name(ip: Optional[str]) -> str:
    fallback = f"{socket.gethostname().split('.')[0].lower()}.local"
    if not ip:
        return fallback
    now = time.monotonic()
    if _mdns_cache["ip"] != ip or now - _mdns_cache["at"] > MDNS_NAME_TTL_SECONDS:
        _mdns_cache.update(ip=ip, name=_avahi_name(ip), at=now)
    return _mdns_cache["name"] or fallback


def _avahi_name(ip: str) -> Optional[str]:
    try:
        result = subprocess.run(["avahi-resolve-address", ip], capture_output=True, text=True, timeout=3)
    except (OSError, subprocess.TimeoutExpired):
        return None
    parts = result.stdout.split()
    return parts[1].lower() if result.returncode == 0 and len(parts) == 2 and parts[1].endswith(".local") else None


def _lan_ip() -> Optional[str]:
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        # connect() on UDP only picks a route; no packet is sent.
        probe.connect(("10.255.255.255", 1))
        ip = probe.getsockname()[0]
        return None if ip.startswith(("127.", "0.")) else ip
    except OSError:
        return None
    finally:
        probe.close()
