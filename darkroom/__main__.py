from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import date
from pathlib import Path
from typing import List, Optional, Tuple

from PIL import Image

from . import create_app, film
from .library import ORIGINAL_EDGE, ImageTooLarge, Library, StorageFull, check_decodable
from .places import Gazetteer

DEFAULT_DATA = Path(os.environ.get("DARKROOM_DATA", "var"))


def main() -> None:
    parser = argparse.ArgumentParser(prog="darkroom")
    commands = parser.add_subparsers(dest="command", required=True)

    serve = commands.add_parser("serve", help="Run the frame and upload server")
    serve.add_argument("--host", default="0.0.0.0")
    serve.add_argument("--port", type=int, default=8000)
    serve.add_argument("--data", type=Path, default=DEFAULT_DATA)

    startup = commands.add_parser("startup", help="Load the starting photos and card from a startup.json")
    startup.add_argument("startup_file", type=Path)
    startup.add_argument("--data", type=Path, default=DEFAULT_DATA)
    startup.add_argument("--reset", action="store_true", help="Start from a new frame: delete every photo, setting and the card first")

    card = commands.add_parser("card", help="Re-arm or check the Christmas card")
    card.add_argument("action", choices=("on", "off", "status"), help="on: show it on the next loop of the frame")
    card.add_argument("--data", type=Path, default=DEFAULT_DATA)

    args = parser.parse_args()
    if args.command == "serve":
        run_server(args.host, args.port, args.data)
    elif args.command == "card":
        manage_card(args.action, args.data)
    else:
        load_startup(args.startup_file, args.data, args.reset)


def run_server(host: str, port: int, data: Path) -> None:
    app = create_app(data, public_port=port)
    try:
        from waitress import serve
    except ImportError:
        app.run(host=host, port=port)
        return
    print(f"Darkroom serving on http://{host}:{port}")
    serve(app, host=host, port=port, threads=4)


def manage_card(action: str, data: Path) -> None:
    library = Library(data, Gazetteer())
    if not library.snapshot()["card"]:
        sys.exit("No Christmas card is loaded. Add a \"card\" to startup.json and run `darkroom startup` first.")
    if action != "status":
        library.set_card_visible(action == "on")
    armed = library.snapshot()["show_card"]
    print("Christmas card is armed: it shows on the next loop of the frame." if armed else "Christmas card is off.")


def load_startup(startup_file: Path, data: Path, reset: bool) -> None:
    try:
        spec = json.loads(startup_file.read_text("utf-8"))
    except (OSError, ValueError) as error:
        sys.exit(f"Couldn't read {startup_file}: {error}")
    if not isinstance(spec, dict):
        sys.exit(f"{startup_file.name} should hold a JSON object with photos, home and card.")
    gazetteer = Gazetteer()
    # Check everything before touching the library, so a typo never leaves a half-wiped frame.
    photos, home, card, problems = _plan_startup(spec, startup_file.parent, gazetteer)
    if problems:
        sys.exit(f"Nothing was changed. Fix these in {startup_file.name} first:\n" + "\n".join(f"  - {p}" for p in problems))

    library = Library(data, gazetteer)
    if reset:
        library.reset()
    # The library may already be wiped, so a photo that fails still leaves home and the card set.
    skipped = []
    for photo in photos:
        try:
            record = library.add(
                photo["path"].read_bytes(),
                stock=photo["stock"],
                caption=photo["caption"],
                stamp=photo["stamp"],
                location=photo["location"],
                taken=photo["taken"],
            )
        except StorageFull:
            skipped.append(f"{photo['path'].name} and the rest: the memory card is full")
            break
        except Exception as error:
            skipped.append(f"{photo['path'].name}: {error}")
            continue
        place = record["location"]["name"] if record["location"] else "no location"
        print(f"  {photo['path'].name}: {film.STOCKS[record['stock']].name}, {place}")
    if home:
        library.update_settings(home=home)
        print(f"  Home set to {home['name']}.")
    if card:
        library.set_card(card)
        print("  Christmas card is armed: it shows the next time the frame plays.")
        print("  It's marked seen once shown, so after testing run `darkroom card on` before gifting.")
    if skipped:
        sys.exit("These photos were not loaded:\n" + "\n".join(f"  - {line}" for line in skipped))


def _plan_startup(spec: dict, folder: Path, gazetteer: Gazetteer) -> Tuple[List[dict], Optional[dict], Optional[dict], List[str]]:
    problems: List[str] = []
    entries = spec.get("photos", [])
    if not isinstance(entries, list):
        return [], None, None, ['"photos" should be a list.']

    photos = []
    for number, entry in enumerate(entries, start=1):
        label = f"photo {number}"
        if not isinstance(entry, dict) or not isinstance(entry.get("file"), str):
            problems.append(f'{label}: needs a "file" name.')
            continue
        label = entry["file"]
        path = folder / entry["file"]
        if not path.is_file():
            problems.append(f"{label}: file not found next to the startup file.")
        else:
            try:
                # verify() doesn't decode JPEG data, so a file cut short in copying would pass it.
                with Image.open(path) as image:
                    check_decodable(image)
                    image.draft("RGB", (ORIGINAL_EDGE, ORIGINAL_EDGE))
                    image.load()
            except (ImageTooLarge, Image.DecompressionBombError):
                problems.append(f"{label}: too many pixels for the Pi to develop; export a smaller copy or a JPEG.")
            except Exception:
                problems.append(f"{label}: not an image Darkroom can read.")
        stock = entry.get("stock") or None
        if stock is not None and stock not in film.STOCKS:
            problems.append(f'{label}: unknown stock "{stock}". Choose from: {", ".join(film.STOCKS)}.')
        taken = None
        if entry.get("date"):
            try:
                taken = date.fromisoformat(str(entry["date"]))
            except ValueError:
                problems.append(f'{label}: date "{entry["date"]}" should look like 2024-07-14.')
        location, problem = _startup_location(entry, gazetteer)
        if problem:
            problems.append(f"{label}: {problem}")
        photos.append(
            {
                "path": path,
                "stock": stock,
                "caption": str(entry.get("caption") or ""),
                "stamp": bool(entry.get("stamp", True)),
                "location": location,
                "taken": taken,
            }
        )

    home = None
    if spec.get("home"):
        location, problem = _startup_location(_as_place(spec["home"]), gazetteer)
        if problem:
            problems.append(f"home: {problem}")
        elif location:
            home = {key: location[key] for key in ("name", "lat", "lon")}

    card = spec.get("card") or None
    if card is not None and not (isinstance(card, dict) and all(isinstance(v, str) for v in card.values())):
        problems.append('card: should be {"title": "...", "message": "...", "from": "..."} with text values.')
        card = None
    return photos, home, card, problems


def _as_place(value) -> dict:
    return {"place": value} if isinstance(value, str) else value if isinstance(value, dict) else {}


def _startup_location(entry: dict, gazetteer: Gazetteer) -> Tuple[Optional[dict], Optional[str]]:
    if "lat" in entry or "lon" in entry:
        try:
            lat, lon = float(entry["lat"]), float(entry["lon"])
        except (KeyError, TypeError, ValueError):
            return None, "lat and lon must both be numbers."
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            return None, "lat must be between -90 and 90, lon between -180 and 180."
        nearest = gazetteer.nearest(lat, lon)
        name = str(entry.get("place") or (nearest.label if nearest else f"{lat:.3f}, {lon:.3f}"))
        return {"name": name, "lat": lat, "lon": lon, "source": "manual"}, None
    if entry.get("place"):
        matches = gazetteer.search(str(entry["place"]), limit=1)
        if matches:
            return matches[0].as_location("manual"), None
        return None, f'no city matched "{entry["place"]}"; try just the city name, or add lat and lon.'
    return None, None


if __name__ == "__main__":
    main()
