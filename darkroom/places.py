from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Set

import numpy as np

DEFAULT_PATH = Path(__file__).parent / "data" / "places.tsv"
EARTH_RADIUS_KM = 6371.0
NEAREST_MAX_KM = 150.0
METRO_RADIUS_KM = 15.0
COORDINATES = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$")

# What people type after the comma that isn't the start of the GeoNames country name.
COUNTRY_ALIASES = {
    "usa": "US", "america": "US", "united states of america": "US",
    "uk": "GB", "britain": "GB", "great britain": "GB", "england": "GB", "scotland": "GB", "wales": "GB",
    "northern ireland": "GB", "uae": "AE", "emirates": "AE", "holland": "NL", "the netherlands": "NL",
    "czech republic": "CZ", "korea": "KR", "ivory coast": "CI", "burma": "MM", "macedonia": "MK",
    "turkiye": "TR", "the bahamas": "BS", "the gambia": "GM", "vatican": "VA",
}
# GeoNames uses numeric codes for these, and leaves some US codes blank, so "Calgary, AB",
# "Perth, WA" or "Phoenix, AZ" needs a lookup.
REGION_ABBREVIATIONS = {
    "US": {
        "al": "Alabama", "ak": "Alaska", "az": "Arizona", "ar": "Arkansas", "ca": "California",
        "co": "Colorado", "ct": "Connecticut", "de": "Delaware", "dc": "District of Columbia", "fl": "Florida",
        "ga": "Georgia", "hi": "Hawaii", "id": "Idaho", "il": "Illinois", "in": "Indiana", "ia": "Iowa",
        "ks": "Kansas", "ky": "Kentucky", "la": "Louisiana", "me": "Maine", "md": "Maryland",
        "ma": "Massachusetts", "mi": "Michigan", "mn": "Minnesota", "ms": "Mississippi", "mo": "Missouri",
        "mt": "Montana", "ne": "Nebraska", "nv": "Nevada", "nh": "New Hampshire", "nj": "New Jersey",
        "nm": "New Mexico", "ny": "New York", "nc": "North Carolina", "nd": "North Dakota", "oh": "Ohio",
        "ok": "Oklahoma", "or": "Oregon", "pa": "Pennsylvania", "ri": "Rhode Island", "sc": "South Carolina",
        "sd": "South Dakota", "tn": "Tennessee", "tx": "Texas", "ut": "Utah", "vt": "Vermont",
        "va": "Virginia", "wa": "Washington", "wv": "West Virginia", "wi": "Wisconsin", "wy": "Wyoming",
    },
    "CA": {
        "ab": "Alberta", "bc": "British Columbia", "mb": "Manitoba", "nb": "New Brunswick",
        "nl": "Newfoundland and Labrador", "nt": "Northwest Territories", "ns": "Nova Scotia",
        "on": "Ontario", "pe": "Prince Edward Island", "pei": "Prince Edward Island", "qc": "Quebec",
        "sk": "Saskatchewan", "yt": "Yukon", "nu": "Nunavut",
    },
    "AU": {
        "act": "Australian Capital Territory", "nsw": "New South Wales", "nt": "Northern Territory",
        "qld": "Queensland", "sa": "South Australia", "tas": "Tasmania", "vic": "Victoria",
        "wa": "Western Australia",
    },
}


@dataclass(frozen=True)
class Place:
    name: str
    country: str
    lat: float
    lon: float
    region: str = ""
    country_code: str = ""
    region_code: str = ""

    @property
    def label(self) -> str:
        """"City, ST" in the US, where a country alone can't tell two Paysons apart; "City, Country" elsewhere."""
        if self.country_code == "US" and self.region:
            return f"{self.name}, {self.state_abbreviation or self.region}"
        return f"{self.name}, {self.country}" if self.country else self.name

    @property
    def state_abbreviation(self) -> str:
        for abbreviation, region in REGION_ABBREVIATIONS["US"].items():
            if region == self.region:
                return abbreviation.upper()
        return ""

    @property
    def detail(self) -> str:
        """The label with the state or province, to tell apart places that share a name."""
        region = "" if normalize(self.region) == normalize(self.name) else self.region
        return ", ".join(part for part in (self.name, region, self.country) if part)

    def matches_qualifier(self, qualifier: str) -> bool:
        country_code = self.country_code.casefold()
        region_abbreviation = REGION_ABBREVIATIONS.get(self.country_code, {}).get(qualifier)
        return (
            normalize(self.country).startswith(qualifier)
            or qualifier == country_code
            or COUNTRY_ALIASES.get(qualifier) == self.country_code
            or (len(qualifier) >= 2 and normalize(self.region).startswith(qualifier))
            or (bool(self.region_code) and qualifier == self.region_code.casefold())
            or (region_abbreviation is not None and region_abbreviation == self.region)
        )

    def as_location(self, source: str) -> dict:
        return {"name": self.label, "lat": self.lat, "lon": self.lon, "source": source}


def normalize(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold().strip()


class Gazetteer:
    """Offline city lookup built from GeoNames data, ordered by population."""

    def __init__(self, path: Path = DEFAULT_PATH):
        self.places: List[Place] = []
        # Other spellings ("cologne" for Köln) are only matched exactly, to keep junk out of results.
        self._aliases: Dict[str, List[int]] = {}
        if path.exists():
            for index, line in enumerate(path.read_text("utf-8").splitlines()):
                fields = line.split("\t") + [""] * 4
                name, country, lat, lon, region, country_code, spellings, region_code = fields[:8]
                self.places.append(Place(name, country, float(lat), float(lon), region, country_code, region_code))
                for spelling in {normalize(s) for s in spellings.split("|") if s}:
                    self._aliases.setdefault(spelling, []).append(index)
        self._names = [normalize(p.name) for p in self.places]
        self._lat = np.radians([p.lat for p in self.places])
        self._lon = np.radians([p.lon for p in self.places])

    def search(self, query: str, limit: int = 8) -> List[Place]:
        coordinates = COORDINATES.match(query)
        if coordinates:
            lat, lon = (float(v) for v in coordinates.groups())
            if -90 <= lat <= 90 and -180 <= lon <= 180:
                return [Place(f"{lat:.4f}, {lon:.4f}", "", lat, lon)]

        city, *qualifiers = [part.strip() for part in normalize(query).split(",")]
        qualifiers = [q for q in qualifiers if q]
        if not city:
            return []
        results = self._search_city(city, qualifiers, limit)
        # "Paris, Texas"-style text we can't read still finds the city rather than nothing.
        return results or (self._search_city(city, [], limit) if qualifiers else [])

    def _search_city(self, city: str, qualifiers: List[str], limit: int) -> List[Place]:
        def wanted(index: int) -> bool:
            return all(self.places[index].matches_qualifier(q) for q in qualifiers)

        alias_hits: Set[int] = set(self._aliases.get(city, []))
        exact: List[int] = []
        prefix: List[int] = []
        alias: List[int] = []
        substring: List[int] = []
        for index, name in enumerate(self._names):
            if name == city:
                bucket = exact
            elif name.startswith(city):
                bucket = prefix
            elif index in alias_hits:
                bucket = alias
            elif len(city) >= 3 and city in name:
                bucket = substring
            else:
                continue
            if len(bucket) < limit and wanted(index):
                bucket.append(index)
        if exact:
            # A real name matched, so old or foreign spellings ("Portland" was once Sandusky's name) come last.
            ranked = exact + prefix + alias
        else:
            # Only spellings and name starts: rank by population, so "Wien" finds Vienna before Wiener Neustadt.
            ranked = sorted(prefix + alias)
        return [self.places[i] for i in (ranked + substring)[:limit]]

    def nearest(self, lat: float, lon: float) -> Optional[Place]:
        if not self.places:
            return None
        distances = self._distances_km(lat, lon)
        closest = int(np.argmin(distances))
        if distances[closest] > NEAREST_MAX_KM:
            return None
        # Prefer "Lisbon" over the neighbourhood the photo was taken in: places are sorted by
        # population, so the first one in the metro radius is the best-known name. Stay in the
        # same country so Monaco doesn't become Nice.
        return self.largest_near(lat, lon, METRO_RADIUS_KM, self.places[closest].country, distances)

    def largest_near(
        self, lat: float, lon: float, radius_km: float, country: str, distances: Optional[np.ndarray] = None
    ) -> Optional[Place]:
        if not self.places:
            return None
        if distances is None:
            distances = self._distances_km(lat, lon)
        for index in np.flatnonzero(distances <= radius_km):
            if self.places[index].country == country:
                return self.places[index]
        closest = int(np.argmin(distances))
        return self.places[closest] if distances[closest] <= radius_km else None

    def _distances_km(self, lat: float, lon: float) -> np.ndarray:
        lat_r, lon_r = np.radians(lat), np.radians(lon)
        a = (
            np.sin((self._lat - lat_r) / 2) ** 2
            + np.cos(lat_r) * np.cos(self._lat) * np.sin((self._lon - lon_r) / 2) ** 2
        )
        return 2 * EARTH_RADIUS_KM * np.arcsin(np.sqrt(a))


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    lat1, lon1, lat2, lon2 = map(math.radians, (lat1, lon1, lat2, lon2))
    a = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(a)))
