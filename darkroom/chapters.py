"""Groups photos into place "chapters" for the slideshow and computes travel stats."""

from __future__ import annotations

import math
from typing import Dict, List, Optional, Tuple

from .places import Gazetteer, distance_km

SOMEWHERE_ID = "somewhere"
SOMEWHERE_NAME = "Somewhere in the world"
CLUSTER_RADIUS_KM = 40.0
NEARBY_KM = 300
KM_PER_DEGREE_LAT = 111.0
GridCell = Tuple[int, int]


class _Cluster:
    def __init__(self, anchor: dict):
        self.anchor = anchor
        self.photos: List[dict] = []


class _ClusterGrid:
    """1-degree buckets so each photo only compares against nearby clusters, not all of them."""

    def __init__(self):
        self.cells: Dict[GridCell, List[_Cluster]] = {}

    def find(self, lat: float, lon: float) -> Optional[_Cluster]:
        lon_reach = math.ceil(CLUSTER_RADIUS_KM / max(1.0, KM_PER_DEGREE_LAT * math.cos(math.radians(lat))))
        row, column = math.floor(lat), math.floor(lon)
        for r in (row - 1, row, row + 1):
            for c in range(column - lon_reach, column + lon_reach + 1):
                for cluster in self.cells.get((r, (c + 180) % 360 - 180), []):
                    anchor = cluster.anchor
                    if distance_km(lat, lon, anchor["lat"], anchor["lon"]) <= CLUSTER_RADIUS_KM:
                        return cluster
        return None

    def add(self, cluster: _Cluster) -> None:
        cell = (math.floor(cluster.anchor["lat"]), math.floor(cluster.anchor["lon"]))
        self.cells.setdefault(cell, []).append(cluster)


def build_chapters(photos: List[dict], gazetteer: Gazetteer, home: Optional[dict]) -> List[dict]:
    grid = _ClusterGrid()
    clusters: List[_Cluster] = []
    unlocated: List[dict] = []
    for photo in sorted(photos, key=lambda p: p["added"]):
        location = photo["location"]
        if not location:
            unlocated.append(photo)
            continue
        cluster = grid.find(location["lat"], location["lon"])
        if cluster is None:
            cluster = _Cluster(location)
            grid.add(cluster)
            clusters.append(cluster)
        cluster.photos.append(photo)

    chapters = [_chapter(cluster, gazetteer, home) for cluster in clusters]
    for stop, chapter in enumerate(sorted(chapters, key=lambda c: (c["first_date"], c["id"])), start=1):
        chapter["stop"] = stop
    if unlocated:
        chapters.append(
            {
                "id": SOMEWHERE_ID,
                "name": SOMEWHERE_NAME,
                "country": None,
                "state": None,
                "lat": None,
                "lon": None,
                "photo_ids": [p["id"] for p in unlocated],
                "cover": unlocated[-1]["id"],
                "newest_added": unlocated[-1]["added"],
                "km_from_home": None,
                "distance": None,
                "first_date": min(_photo_date(p) for p in unlocated),
                "last_date": max(_photo_date(p) for p in unlocated),
                "stop": None,
            }
        )
    return sorted(chapters, key=lambda c: -len(c["photo_ids"]))


def _chapter(cluster: _Cluster, gazetteer: Gazetteer, home: Optional[dict]) -> dict:
    anchor = cluster.anchor
    nearest = gazetteer.nearest(anchor["lat"], anchor["lon"])
    country = nearest.country if nearest else None
    named = gazetteer.largest_near(anchor["lat"], anchor["lon"], CLUSTER_RADIUS_KM, country) if country else None
    lat, lon = (named.lat, named.lon) if named else (anchor["lat"], anchor["lon"])
    newest = cluster.photos[-1]
    km_from_home = round(distance_km(home["lat"], home["lon"], lat, lon)) if home else None
    dates = [_photo_date(p) for p in cluster.photos]
    return {
        # The first photo's id stays stable as more photos join the place.
        "id": cluster.photos[0]["id"],
        "name": named.label if named else anchor["name"],
        "country": country,
        "state": named.region if named and named.country_code == "US" else None,
        "lat": lat,
        "lon": lon,
        "photo_ids": [p["id"] for p in cluster.photos],
        "cover": newest["id"],
        "newest_added": newest["added"],
        "km_from_home": km_from_home,
        "distance": _distance_band(km_from_home),
        "first_date": min(dates),
        "last_date": max(dates),
    }


def _photo_date(photo: dict) -> str:
    return photo["taken"] or photo["added"][:10]


def _distance_band(km_from_home: Optional[int]) -> Optional[str]:
    if km_from_home is None:
        return None
    if km_from_home <= CLUSTER_RADIUS_KM:
        return "home"
    return "nearby" if km_from_home < NEARBY_KM else "far"


def travel_stats(photos: List[dict], chapters: List[dict]) -> dict:
    places = [c for c in chapters if c["id"] != SOMEWHERE_ID]
    away = [c for c in places if c["distance"] not in (None, "home")]
    furthest = max(away, key=lambda c: c["km_from_home"]) if away else None
    return {
        "photos": len(photos),
        "places": len(places),
        "countries": len({c["country"] for c in places if c["country"]}),
        "furthest": {"name": furthest["name"], "km": furthest["km_from_home"]} if furthest else None,
    }
