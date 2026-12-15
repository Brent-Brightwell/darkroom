"""Build darkroom/data/places.tsv from GeoNames cities15000.txt, countryInfo.txt and admin1CodesASCII.txt.

Columns: name, country, lat, lon, region (state or province), ISO country code, other spellings
joined by "|" (e.g. "Cologne" for Köln), and the region's letter code where GeoNames has one
(US states like "TX"), sorted by population.
"""

from __future__ import annotations

import argparse
import re
from pathlib import Path

DEFAULT_OUT = Path(__file__).resolve().parent.parent / "darkroom" / "data" / "places.tsv"

# Column positions in the GeoNames "geoname" table dump.
NAME, ASCII_NAME, ALTERNATE_NAMES, LATITUDE, LONGITUDE, COUNTRY_CODE, ADMIN1, POPULATION = 1, 2, 3, 4, 5, 8, 10, 14

# Keep spellings that read like a place name in Latin script; drops airport codes and loose transliterations.
READABLE_ALIAS = re.compile(r"^[A-Z][a-z][A-Za-z .'\-]+$")


def country_names(path: Path) -> dict:
    names = {}
    for line in path.read_text("utf-8").splitlines():
        if line and not line.startswith("#"):
            fields = line.split("\t")
            names[fields[0]] = fields[4]
    return names


def region_names(path: Path) -> dict:
    names = {}
    for line in path.read_text("utf-8").splitlines():
        code, name = line.split("\t")[:2]
        names[code] = name
    return names


def aliases(fields: list) -> str:
    name = fields[NAME]
    spellings = {a for a in fields[ALTERNATE_NAMES].split(",") if READABLE_ALIAS.match(a)}
    spellings.add(fields[ASCII_NAME])
    spellings.discard(name)
    return "|".join(sorted(spellings))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cities", type=Path, help="cities15000.txt")
    parser.add_argument("countries", type=Path, help="countryInfo.txt")
    parser.add_argument("regions", type=Path, help="admin1CodesASCII.txt")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()

    countries = country_names(args.countries)
    regions = region_names(args.regions)
    rows = []
    for line in args.cities.read_text("utf-8").splitlines():
        fields = line.split("\t")
        code = fields[COUNTRY_CODE]
        rows.append(
            (
                int(fields[POPULATION] or 0),
                fields[NAME],
                countries.get(code, code),
                float(fields[LATITUDE]),
                float(fields[LONGITUDE]),
                regions.get(f"{code}.{fields[ADMIN1]}", ""),
                code,
                aliases(fields),
                fields[ADMIN1] if fields[ADMIN1].isalpha() else "",
            )
        )
    rows.sort(key=lambda row: -row[0])

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(
        "".join(
            f"{name}\t{country}\t{lat:.4f}\t{lon:.4f}\t{region}\t{code}\t{spellings}\t{region_code}\n"
            for _, name, country, lat, lon, region, code, spellings, region_code in rows
        ),
        "utf-8",
    )
    print(f"Wrote {len(rows)} places to {args.out}")


if __name__ == "__main__":
    main()
