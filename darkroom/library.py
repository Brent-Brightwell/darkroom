from __future__ import annotations

import io
import json
import os
import secrets
import threading
from datetime import date, datetime
from pathlib import Path
from typing import Optional

from PIL import Image, ImageOps

from . import exif, film
from .places import Gazetteer

ORIGINAL_EDGE = 2400
UNCHANGED = object()


class PhotoNotFound(KeyError):
    pass


class Library:
    """Photos on disk plus a JSON index, shared by the web server and CLI commands."""

    def __init__(self, root: Path, gazetteer: Gazetteer):
        # Flask resolves relative media folders against the package directory, not the cwd.
        self.root = Path(root).resolve()
        self.originals = self.root / "originals"
        self.developed = self.root / "developed"
        self.thumbs = self.root / "thumbs"
        for folder in (self.originals, self.developed, self.thumbs):
            folder.mkdir(parents=True, exist_ok=True)
        self._index = self.root / "index.json"
        self._gazetteer = gazetteer
        self._lock = threading.RLock()
        self._loaded_mtime: Optional[float] = None
        self._state = {"photos": [], "card": None, "show_card": False}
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
        image = Image.open(io.BytesIO(data))
        taken = taken or exif.taken_date(image)
        coordinates = exif.gps_coordinates(image)
        original = ImageOps.exif_transpose(image).convert("RGB")
        original.thumbnail((ORIGINAL_EDGE, ORIGINAL_EDGE), Image.LANCZOS)

        photo_id = secrets.token_hex(6)
        original.save(self.originals / f"{photo_id}.jpg", quality=92)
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

    def update(self, photo_id: str, *, caption=UNCHANGED, stock=UNCHANGED, stamp=UNCHANGED, location=UNCHANGED) -> dict:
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
        with self._lock:
            self._reload_if_changed()
            self._find(photo_id)
            self._state["photos"] = [p for p in self._state["photos"] if p["id"] != photo_id]
            self._save()
        for folder in (self.originals, self.developed, self.thumbs):
            (folder / f"{photo_id}.jpg").unlink(missing_ok=True)

    def reset(self) -> None:
        for photo in self.snapshot()["photos"]:
            self.delete(photo["id"])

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
        developed.save(self.developed / f"{record['id']}.jpg", quality=88)
        film.thumbnail(developed).save(self.thumbs / f"{record['id']}.jpg", quality=80)

    # The startup CLI writes the index while the server is running, so re-read whenever it changed on disk.
    def _reload_if_changed(self) -> None:
        if not self._index.exists():
            return
        mtime = self._index.stat().st_mtime
        if mtime != self._loaded_mtime:
            self._state = json.loads(self._index.read_text("utf-8"))
            self._loaded_mtime = mtime

    def _save(self) -> None:
        temporary = self._index.with_suffix(".tmp")
        temporary.write_text(json.dumps(self._state, indent=2), "utf-8")
        os.replace(temporary, self._index)
        self._loaded_mtime = self._index.stat().st_mtime
