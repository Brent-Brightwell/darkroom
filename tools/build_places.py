"""Build darkroom/data/places.tsv from GeoNames cities15000.txt and countryInfo.txt."""

from __future__ import annotations

import argparse
from pathlib import Path

DEFAULT_OUT = Path(__file__).resolve().parent.parent / "darkroom" / "data" / "places.tsv"

# Column positions in the GeoNames "geoname" table dump.
NAME, LATITUDE, LONGITUDE, COUNTRY_CODE, POPULATION = 1, 4, 5, 8, 14


def country_names(path: Path) -> dict:
    names = {}
    for line in path.read_text("utf-8").splitlines():
        if line and not line.startswith("#"):
            fields = line.split("\t")
            names[fields[0]] = fields[4]
    return names


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cities", type=Path, help="cities15000.txt")
    parser.add_argument("countries", type=Path, help="countryInfo.txt")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()

    countries = country_names(args.countries)
    rows = []
    for line in args.cities.read_text("utf-8").splitlines():
        fields = line.split("\t")
        rows.append(
            (
                int(fields[POPULATION] or 0),
                fields[NAME],
                countries.get(fields[COUNTRY_CODE], fields[COUNTRY_CODE]),
                float(fields[LATITUDE]),
                float(fields[LONGITUDE]),
            )
        )
    rows.sort(key=lambda row: -row[0])

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(
        "".join(f"{name}\t{country}\t{lat:.4f}\t{lon:.4f}\n" for _, name, country, lat, lon in rows),
        "utf-8",
    )
    print(f"Wrote {len(rows)} places to {args.out}")


if __name__ == "__main__":
    main()
