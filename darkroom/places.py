from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional

import numpy as np

DEFAULT_PATH = Path(__file__).parent / "data" / "places.tsv"
EARTH_RADIUS_KM = 6371.0
NEAREST_MAX_KM = 150.0
METRO_RADIUS_KM = 15.0
COORDINATES = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$")


@dataclass(frozen=True)
class Place:
    name: str
    country: str
    lat: float
    lon: float

    @property
    def label(self) -> str:
        return f"{self.name}, {self.country}" if self.country else self.name

    def as_location(self, source: str) -> dict:
        return {"name": self.label, "lat": self.lat, "lon": self.lon, "source": source}


def normalize(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold().strip()


class Gazetteer:
    """Offline city lookup built from GeoNames data, ordered by population."""

    def __init__(self, path: Path = DEFAULT_PATH):
        self.places: List[Place] = []
        if path.exists():
            for line in path.read_text("utf-8").splitlines():
                name, country, lat, lon = line.split("\t")[:4]
                self.places.append(Place(name, country, float(lat), float(lon)))
        self._names = [normalize(p.name) for p in self.places]
        self._countries = [normalize(p.country) for p in self.places]
        self._lat = np.radians([p.lat for p in self.places])
        self._lon = np.radians([p.lon for p in self.places])

    def search(self, query: str, limit: int = 8) -> List[Place]:
        coordinates = COORDINATES.match(query)
        if coordinates:
            lat, lon = (float(v) for v in coordinates.groups())
            if -90 <= lat <= 90 and -180 <= lon <= 180:
                return [Place(f"{lat:.4f}, {lon:.4f}", "", lat, lon)]

        city, _, country = normalize(query).partition(",")
        city, country = city.strip(), country.strip()
        if not city:
            return []

        exact: List[Place] = []
        prefix: List[Place] = []
        substring: List[Place] = []
        for place, name, place_country in zip(self.places, self._names, self._countries):
            if country and not place_country.startswith(country):
                continue
            if name == city:
                exact.append(place)
            elif name.startswith(city):
                prefix.append(place)
            elif len(city) >= 3 and city in name:
                substring.append(place)
        return (exact + prefix + substring)[:limit]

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
