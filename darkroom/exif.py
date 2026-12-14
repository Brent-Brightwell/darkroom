from __future__ import annotations

from datetime import date, datetime
from typing import Optional, Tuple

from PIL import Image

EXIF_IFD = 0x8769
GPS_IFD = 0x8825
DATE_TIME = 306
DATE_TIME_ORIGINAL = 36867

GPS_LATITUDE_REF = 1
GPS_LATITUDE = 2
GPS_LONGITUDE_REF = 3
GPS_LONGITUDE = 4


def taken_date(image: Image.Image) -> Optional[date]:
    exif = image.getexif()
    raw = exif.get_ifd(EXIF_IFD).get(DATE_TIME_ORIGINAL) or exif.get(DATE_TIME)
    if not raw:
        return None
    try:
        return datetime.strptime(str(raw).strip()[:19], "%Y:%m:%d %H:%M:%S").date()
    except ValueError:
        return None


def gps_coordinates(image: Image.Image) -> Optional[Tuple[float, float]]:
    gps = image.getexif().get_ifd(GPS_IFD)
    try:
        lat = _signed_degrees(gps[GPS_LATITUDE], gps[GPS_LATITUDE_REF])
        lon = _signed_degrees(gps[GPS_LONGITUDE], gps[GPS_LONGITUDE_REF])
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return None
    # Some apps write 0,0 instead of omitting GPS when location is unavailable.
    if lat == 0 and lon == 0:
        return None
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return None
    return lat, lon


def _signed_degrees(dms, ref) -> float:
    degrees, minutes, seconds = (float(part) for part in dms)
    value = degrees + minutes / 60 + seconds / 3600
    if isinstance(ref, bytes):
        ref = ref.decode("ascii", "ignore")
    return -value if str(ref).strip().upper() in ("S", "W") else value
