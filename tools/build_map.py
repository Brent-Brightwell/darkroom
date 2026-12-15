"""Generate darkroom/static/world.svg from Natural Earth's 1:110m countries GeoJSON."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

# Must match MAP_BOUNDS in darkroom/static/frame.js.
WEST, EAST, NORTH, SOUTH = -180, 180, 84, -58
UNITS_PER_DEGREE = 10
DEFAULT_OUT = Path(__file__).resolve().parent.parent / "darkroom" / "static" / "world.svg"


def project(lon: float, lat: float) -> tuple:
    return (lon - WEST) * UNITS_PER_DEGREE, (NORTH - lat) * UNITS_PER_DEGREE


def ring_path(ring) -> str:
    points = (project(lon, lat) for lon, lat, *_ in ring)
    return "M" + "L".join(f"{x:.1f},{y:.1f}" for x, y in points) + "Z"


def polygons(geometry: dict) -> list:
    if geometry["type"] == "Polygon":
        return [geometry["coordinates"]]
    if geometry["type"] == "MultiPolygon":
        return geometry["coordinates"]
    return []


def graticule(width: float, height: float) -> str:
    lines = []
    for lon in range(WEST + 30, EAST, 30):
        x, _ = project(lon, 0)
        lines.append(f"M{x:.0f},0V{height:.0f}")
    for lat in range(-40, NORTH, 20):
        _, y = project(0, lat)
        lines.append(f"M0,{y:.0f}H{width:.0f}")
    return "".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("countries_geojson", type=Path)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()

    features = json.loads(args.countries_geojson.read_text("utf-8"))["features"]
    land = "".join(
        ring_path(ring)
        for feature in features
        if feature["properties"].get("ADMIN") != "Antarctica"
        for polygon in polygons(feature["geometry"])
        for ring in polygon
    )
    width, height = (EAST - WEST) * UNITS_PER_DEGREE, (NORTH - SOUTH) * UNITS_PER_DEGREE
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" preserveAspectRatio="none">'
        f'<path d="{graticule(width, height)}" fill="none" stroke="#9a9a8c" stroke-width="1.5" '
        f'stroke-dasharray="6 8" opacity=".6"/>'
        f'<path d="{land}" fill="none" stroke="#e7ebe7" stroke-width="9" stroke-linejoin="round"/>'
        f'<path d="{land}" fill="#f3e8cd" stroke="#151723" stroke-width="1.2" stroke-linejoin="round"/>'
        "</svg>"
    )
    args.out.write_text(svg, "utf-8")
    print(f"Wrote {args.out} ({len(svg) / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
