"""Locations: distance between two points, and turning a place the customer
typed ("62704", "Springfield, IL", an address) into coordinates.

Places are looked up in a small built-in table first (so the demo works
offline), then with OpenStreetMap's free Nominatim geocoder. Set
GEOCODER=off in .env to never call it. Nominatim asks for at most one request
per second and a User-Agent naming your app (GEOCODER_USER_AGENT).
"""

import math
import os
import re
import threading
import time

import requests

KNOWN = {
    "springfield": (39.7817, -89.6501, "Springfield, IL"),
    "springfield il": (39.7817, -89.6501, "Springfield, IL"),
    "springfield illinois": (39.7817, -89.6501, "Springfield, IL"),
    "downtown springfield": (39.8017, -89.6436, "Downtown Springfield, IL"),
    "62701": (39.8001, -89.6494, "Springfield, IL 62701"),
    "62702": (39.8239, -89.6431, "Springfield, IL 62702"),
    "62703": (39.7603, -89.6305, "Springfield, IL 62703"),
    "62704": (39.7728, -89.6858, "Springfield, IL 62704"),
    "62707": (39.7701, -89.5791, "Springfield, IL 62707"),
    "62711": (39.7657, -89.7299, "Springfield, IL 62711"),
    "62712": (39.7469, -89.6043, "Springfield, IL 62712"),
    "chatham": (39.6762, -89.7043, "Chatham, IL"),
    "sherman": (39.8939, -89.6048, "Sherman, IL"),
    "rochester": (39.7495, -89.5318, "Rochester, IL"),
}

_cache = {}
_lock = threading.Lock()
_last_call = [0.0]


def miles_between(lat1, lng1, lat2, lng2):
    r = 3958.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def _key(q):
    return re.sub(r"[^a-z0-9 ]+", "", q.lower()).strip()


def geocode(query):
    """(lat, lng, label) or None."""
    q = str(query or "").strip()[:200]
    if not q:
        return None
    k = _key(q)
    k = re.sub(r"\s+", " ", k)
    if k in KNOWN:
        return KNOWN[k]
    if k in _cache:
        return _cache[k]
    if (os.environ.get("GEOCODER") or "nominatim").lower() == "off":
        return None
    with _lock:
        wait = 1.1 - (time.time() - _last_call[0])
        if wait > 0:
            time.sleep(wait)
        _last_call[0] = time.time()
        try:
            res = requests.get(
                "https://nominatim.openstreetmap.org/search",
                params={"q": q, "format": "json", "limit": 1, "countrycodes": os.environ.get("GEOCODER_COUNTRIES") or "us"},
                headers={"User-Agent": os.environ.get("GEOCODER_USER_AGENT") or "ApplettekBeautyBooking/1.0"},
                timeout=8,
            )
            data = res.json() if res.ok else []
        except (requests.RequestException, ValueError):
            data = []
    hit = (float(data[0]["lat"]), float(data[0]["lon"]), data[0].get("display_name", q)[:120]) if data else None
    _cache[k] = hit
    return hit
