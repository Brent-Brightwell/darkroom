from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import date
from pathlib import Path
from typing import Optional

from . import create_app, film
from .library import Library, StorageFull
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
    startup.add_argument("--reset", action="store_true", help="Delete every photo first")

    args = parser.parse_args()
    if args.command == "serve":
        run_server(args.host, args.port, args.data)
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


def load_startup(startup_file: Path, data: Path, reset: bool) -> None:
    spec = json.loads(startup_file.read_text("utf-8"))
    gazetteer = Gazetteer()
    library = Library(data, gazetteer)
    entries = spec.get("photos", [])

    unknown = [e["stock"] for e in entries if e.get("stock") and e["stock"] not in film.STOCKS]
    if unknown:
        sys.exit(f"Unknown stock(s) {unknown}. Choose from: {', '.join(film.STOCKS)}")
    missing = [e["file"] for e in entries if not (startup_file.parent / e["file"]).exists()]
    if missing:
        sys.exit(f"Missing photo file(s) next to {startup_file.name}: {missing}")

    if reset:
        library.reset()
    for entry in entries:
        try:
            record = library.add(
                (startup_file.parent / entry["file"]).read_bytes(),
                stock=entry.get("stock"),
                caption=entry.get("caption", ""),
                stamp=entry.get("stamp", True),
                location=_startup_location(entry, gazetteer),
                taken=date.fromisoformat(entry["date"]) if entry.get("date") else None,
            )
        except StorageFull:
            sys.exit(f"Memory card is full; stopped before {entry['file']}.")
        place = record["location"]["name"] if record["location"] else "no location"
        print(f"  {entry['file']}: {film.STOCKS[record['stock']].name}, {place}")
    if spec.get("home"):
        home = _startup_location({"file": "home", **_as_place(spec["home"])}, gazetteer)
        if home:
            library.update_settings(home={k: home[k] for k in ("name", "lat", "lon")})
            print(f"  Home set to {home['name']}.")
    if spec.get("card"):
        library.set_card(spec["card"])
        print("  Christmas card queued for the next time the frame starts.")


def _as_place(value) -> dict:
    return {"place": value} if isinstance(value, str) else value


def _startup_location(entry: dict, gazetteer: Gazetteer) -> Optional[dict]:
    if "lat" in entry and "lon" in entry:
        name = entry.get("place") or f"{entry['lat']:.3f}, {entry['lon']:.3f}"
        return {"name": name, "lat": float(entry["lat"]), "lon": float(entry["lon"]), "source": "manual"}
    if entry.get("place"):
        matches = gazetteer.search(entry["place"], limit=1)
        if matches:
            return matches[0].as_location("manual")
        print(f"  ! No city matched '{entry['place']}' for {entry['file']}; add lat/lon instead.")
    return None


if __name__ == "__main__":
    main()
