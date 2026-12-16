from __future__ import annotations

import io
import json
import logging
import os
import secrets
import shutil
import threading
from datetime import date, datetime
from pathlib import Path
from typing import Optional

from PIL import Image, ImageOps

from . import exif, film
from .places import Gazetteer

log = logging.getLogger(__name__)

ORIGINAL_EDGE = 1920
# Only JPEGs can decode at reduced size; anything else is decoded whole at up to 4 bytes a pixel, and
# HEIC needs a second decode buffer, next to Chromium in 1 GB. 25 MP still takes a 24 MP iPhone HEIC.
MAX_FULL_DECODE_PIXELS = 25_000_000
# Modes Pillow can resize directly, so a big decode is shrunk before convert() makes a second copy.
RESIZABLE_MODES = ("RGB", "RGBA", "L", "LA")
ORIGINAL_QUALITY = 85
DEVELOPED_QUALITY = 85
THUMB_QUALITY = 80
# A completely full SD card can corrupt index.json and crash the desktop, so keep a reserve.
RESERVED_FREE_BYTES = 1024**3
ESTIMATED_PHOTO_BYTES = 1_100_000
UNCHANGED = object()
SLIDESHOW_MODES = ("places", "shuffle")
DEFAULT_SETTINGS = {"mode": "places", "home": None, "passport_photo": None}
PASSPORT_SIZE = (600, 800)


class PhotoNotFound(KeyError):
    pass


class StorageFull(RuntimeError):
    pass


class ImageTooLarge(ValueError):
    pass


class Library:
    """Photos on disk plus a JSON index, shared by the web server and CLI commands."""

    def __init__(self, root: Path, gazetteer: Gazetteer):
        # Flask resolves relative media folders against the package directory, not the cwd.
        self.root = Path(root).resolve()
        self.originals = self.root / "originals"
        self.developed = self.root / "developed"
        self.thumbs = self.root / "thumbs"
        self.passport = self.root / "passport"
        for folder in (self.originals, self.developed, self.thumbs, self.passport):
            folder.mkdir(parents=True, exist_ok=True)
        self._index = self.root / "index.json"
        self._backup = self.root / "index.json.bak"
        self._gazetteer = gazetteer
        self._lock = threading.RLock()
        # A Pi 3B has 1 GB shared with Chromium: develop one photo at a time, and keep edits to a
        # photo from interleaving (each reads, develops for seconds, then writes back).
        self._work_lock = threading.RLock()
        self._loaded_signature: Optional[tuple] = None
        self._state = _empty_state()
        self._reload_if_changed()

    def snapshot(self) -> dict:
        with self._lock:
            self._reload_if_changed()
            return json.loads(json.dumps(self._state))

    def add(
        self,
        data: bytes,
        *,
        stock: Optional[str] = None,
        caption: str = "",
        stamp: bool = True,
        location: Optional[dict] = None,
        taken: Optional[date] = None,
    ) -> dict:
        if self.free_bytes() < RESERVED_FREE_BYTES:
            raise StorageFull()
        with self._work_lock:
            return self._add(data, stock=stock, caption=caption, stamp=stamp, location=location, taken=taken)

    def _add(self, data: bytes, *, stock, caption, stamp, location, taken) -> dict:
        image = open_image(data)
        taken = taken or exif.taken_date(image)
        coordinates = exif.gps_coordinates(image)
        original = _load_downscaled(image)

        photo_id = secrets.token_hex(6)
        _save_jpeg(original, self.originals / f"{photo_id}.jpg", ORIGINAL_QUALITY)
        record = {
            "id": photo_id,
            "stock": stock if stock in film.STOCKS else film.random_stock_key(),
            "caption": caption.strip(),
            "stamp": stamp,
            "taken": taken.isoformat() if taken else None,
            "location": location or (self._gps_location(*coordinates) if coordinates else None),
            "added": datetime.now().isoformat(timespec="seconds"),
            "version": 0,
        }
        self._develop(record, original)
        with self._lock:
            self._reload_if_changed()
            self._state["photos"].append(record)
            self._save()
        return dict(record)

    def update(self, photo_id: str, **changes) -> dict:
        with self._work_lock:
            return self._update(photo_id, **changes)

    def _update(self, photo_id: str, *, caption=UNCHANGED, stock=UNCHANGED, stamp=UNCHANGED, location=UNCHANGED) -> dict:
        with self._lock:
            self._reload_if_changed()
            record = dict(self._find(photo_id))

        needs_develop = False
        if caption is not UNCHANGED and caption.strip() != record["caption"]:
            record["caption"] = caption.strip()
            needs_develop = film.STOCKS[record["stock"]].instant
        if stock is not UNCHANGED and stock in film.STOCKS and stock != record["stock"]:
            record["stock"] = stock
            needs_develop = True
        if stamp is not UNCHANGED and bool(stamp) != record["stamp"]:
            record["stamp"] = bool(stamp)
            needs_develop = True
        if location is not UNCHANGED:
            record["location"] = location

        if needs_develop:
            record["version"] += 1
            self._develop(record)

        with self._lock:
            self._reload_if_changed()
            self._find(photo_id).update(record)
            self._save()
        return dict(record)

    def delete(self, photo_id: str) -> None:
        with self._work_lock, self._lock:
            self._reload_if_changed()
            self._find(photo_id)
            self._state["photos"] = [p for p in self._state["photos"] if p["id"] != photo_id]
            self._save()
        for folder in (self.originals, self.developed, self.thumbs):
            (folder / f"{photo_id}.jpg").unlink(missing_ok=True)

    def reset(self) -> None:
        """Back to a new frame: no photos, default settings, no passport photo and no card."""
        with self._work_lock, self._lock:
            self._reload_if_changed()
            self._state = {**_empty_state(), "revision": self._state["revision"]}
            self._save()
        for folder in (self.originals, self.developed, self.thumbs, self.passport):
            for file in folder.glob("*.jpg*"):
                file.unlink(missing_ok=True)

    def free_bytes(self) -> int:
        return shutil.disk_usage(self.root).free

    def storage(self) -> dict:
        photo_count = len(self.snapshot()["photos"])
        used = sum(
            file.stat().st_size
            for folder in (self.originals, self.developed, self.thumbs)
            for file in folder.glob("*.jpg")
        )
        average = used / photo_count if photo_count else ESTIMATED_PHOTO_BYTES
        free = self.free_bytes()
        return {
            "photos": photo_count,
            "used_bytes": used,
            "free_bytes": free,
            "room_for": max(0, int((free - RESERVED_FREE_BYTES) / average)),
            "full": free < RESERVED_FREE_BYTES,
        }

    def revision(self) -> str:
        """Changes whenever photos, settings or the card change, so clients can skip unchanged polls."""
        with self._lock:
            self._reload_if_changed()
            return str(self._state["revision"])

    def update_settings(self, *, mode=UNCHANGED, home=UNCHANGED) -> dict:
        with self._lock:
            self._reload_if_changed()
            settings = self._state["settings"]
            if mode is not UNCHANGED and mode in SLIDESHOW_MODES:
                settings["mode"] = mode
            if home is not UNCHANGED:
                settings["home"] = home
            self._save()
            return dict(settings)

    def set_passport_photo(self, data: bytes) -> dict:
        """Crops to the 3:4 passport slot; the version changes so phones fetch the new file."""
        if self.free_bytes() < RESERVED_FREE_BYTES:
            raise StorageFull()
        with self._work_lock:
            image = _load_downscaled(open_image(data))
            _save_jpeg(ImageOps.fit(image, PASSPORT_SIZE, Image.LANCZOS), self.passport / "photo.jpg", ORIGINAL_QUALITY)
        return self._set_passport_version(secrets.token_hex(4))

    def clear_passport_photo(self) -> dict:
        (self.passport / "photo.jpg").unlink(missing_ok=True)
        return self._set_passport_version(None)

    def _set_passport_version(self, version: Optional[str]) -> dict:
        with self._lock:
            self._reload_if_changed()
            settings = self._state["settings"]
            settings["passport_photo"] = version
            self._save()
            return dict(settings)

    def set_card(self, card: dict) -> None:
        with self._lock:
            self._reload_if_changed()
            self._state["card"] = card
            self._state["show_card"] = True
            self._save()

    def set_card_visible(self, visible: bool) -> None:
        with self._lock:
            self._reload_if_changed()
            self._state["show_card"] = visible and self._state["card"] is not None
            self._save()

    def _find(self, photo_id: str) -> dict:
        for photo in self._state["photos"]:
            if photo["id"] == photo_id:
                return photo
        raise PhotoNotFound(photo_id)

    def _gps_location(self, lat: float, lon: float) -> dict:
        place = self._gazetteer.nearest(lat, lon)
        name = place.label if place else f"{lat:.3f}, {lon:.3f}"
        return {"name": name, "lat": lat, "lon": lon, "source": "gps"}

    def _develop(self, record: dict, original: Optional[Image.Image] = None) -> None:
        if original is None:
            original = Image.open(self.originals / f"{record['id']}.jpg")
        taken = date.fromisoformat(record["taken"]) if record["taken"] else None
        developed = film.develop(
            original,
            film.STOCKS[record["stock"]],
            taken=taken,
            stamp=record["stamp"],
            caption=record["caption"],
        )
        _save_jpeg(developed, self.developed / f"{record['id']}.jpg", DEVELOPED_QUALITY)
        _save_jpeg(film.thumbnail(developed), self.thumbs / f"{record['id']}.jpg", THUMB_QUALITY)

    # The startup CLI writes the index while the server is running, so re-read whenever it changed on disk.
    # Every save replaces the file, so a new inode marks a change even within one mtime tick.
    def _reload_if_changed(self) -> None:
        signature = _signature(self._index)
        if signature is None or signature == self._loaded_signature:
            return
        state = _read_state(self._index)
        if state is None:
            log.warning("index.json is unreadable; falling back to index.json.bak")
            state = _read_state(self._backup)
        if state is not None:
            self._state = state
        elif self._loaded_signature is None:
            log.error("index.json and its backup are both unreadable; starting with an empty library")
            shutil.copyfile(self._index, self.root / f"index.json.unreadable-{datetime.now():%Y%m%d-%H%M%S}")
        self._loaded_signature = signature

    # Most people will turn the frame off at the wall, so a save has to survive a power cut at any moment.
    def _save(self) -> None:
        self._state["revision"] += 1
        text = json.dumps(self._state, indent=2)
        _write_atomically(self._index, text)
        _write_atomically(self._backup, text)
        self._loaded_signature = _signature(self._index)


def _empty_state() -> dict:
    return {"photos": [], "card": None, "show_card": False, "settings": dict(DEFAULT_SETTINGS), "revision": 0}


def _read_state(path: Path) -> Optional[dict]:
    try:
        state = json.loads(path.read_text("utf-8"))
    except (OSError, UnicodeDecodeError, ValueError):
        return None
    if not isinstance(state, dict) or not isinstance(state.get("photos", []), list):
        return None
    defaults = _empty_state()
    settings = state.get("settings")
    state["settings"] = {**defaults["settings"], **(settings if isinstance(settings, dict) else {})}
    for key in ("photos", "card", "show_card", "revision"):
        state.setdefault(key, defaults[key])
    if not isinstance(state["revision"], int):
        state["revision"] = 0
    return state


def _signature(path: Path) -> Optional[tuple]:
    try:
        stat = path.stat()
    except FileNotFoundError:
        return None
    return (stat.st_ino, stat.st_mtime_ns, stat.st_size)


def _write_atomically(path: Path, text: str) -> None:
    _replace_durably(path, lambda file: file.write(text.encode("utf-8")))


# The index is fsynced right after, so an image left half-written by a power cut would be listed but broken.
def _save_jpeg(image: Image.Image, path: Path, quality: int) -> None:
    _replace_durably(path, lambda file: image.save(file, "JPEG", quality=quality))


def _replace_durably(path: Path, write) -> None:
    temporary = path.with_name(path.name + ".tmp")
    with open(temporary, "wb") as file:
        write(file)
        file.flush()
        os.fsync(file.fileno())
    os.replace(temporary, path)
    directory = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def open_image(data: bytes) -> Image.Image:
    """Opens without decoding; refuses images too big to decode on a Pi 3B."""
    try:
        image = Image.open(io.BytesIO(data))
    except Image.DecompressionBombError as error:
        raise ImageTooLarge() from error
    check_decodable(image)
    return image


def check_decodable(image: Image.Image) -> None:
    if image.format != "JPEG" and image.width * image.height > MAX_FULL_DECODE_PIXELS:
        raise ImageTooLarge()


def _load_downscaled(image: Image.Image) -> Image.Image:
    """Decodes at most a little over ORIGINAL_EDGE: a 48 MP JPEG decoded in full needs ~150 MB per copy."""
    longest = max(image.size)
    if longest > ORIGINAL_EDGE:
        scale = ORIGINAL_EDGE / longest
        # JPEG only: decode straight at 1/2, 1/4 or 1/8 size, never below the target. Other formats ignore it.
        image.draft("RGB", (round(image.width * scale), round(image.height * scale)))
    orientation = image.getexif().get(0x0112, 1)
    if image.mode in RESIZABLE_MODES:
        image.thumbnail((ORIGINAL_EDGE, ORIGINAL_EDGE), Image.LANCZOS)
    image = image.convert("RGB")
    image.thumbnail((ORIGINAL_EDGE, ORIGINAL_EDGE), Image.LANCZOS)
    image.getexif()[0x0112] = orientation
    return ImageOps.exif_transpose(image)
