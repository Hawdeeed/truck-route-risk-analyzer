"""Geocoding service backed by OpenStreetMap Nominatim with Django LocMemCache."""

from __future__ import annotations

import hashlib
from typing import Optional

import requests
from django.conf import settings
from django.core.cache import cache

NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search"
DEFAULT_USER_AGENT = "TruckRouteRiskAnalyzer/1.0 (weather-aware-truck-routing)"
DEFAULT_TIMEOUT_SECONDS = 10
DEFAULT_CACHE_TTL_SECONDS = 900

_DEFAULT_SESSION = requests.Session()


class GeocodingError(Exception):
    """Base exception for geocoding failures."""


class AddressNotFoundError(GeocodingError):
    """Raised when Nominatim cannot resolve an address."""


class GeocodingTimeoutError(GeocodingError):
    """Raised when the Nominatim API times out."""


def _cache_ttl() -> int:
    return int(getattr(settings, "CACHE_TTL_SECONDS", DEFAULT_CACHE_TTL_SECONDS))


def _build_cache_key(normalized_query: str) -> str:
    digest = hashlib.sha256(normalized_query.encode("utf-8")).hexdigest()[:32]
    return f"geocode:v1:{digest}"


def _fetch_from_nominatim(
    query: str,
    *,
    timeout: int,
    user_agent: str,
    http_client: requests.Session,
) -> tuple[float, float]:
    headers = {
        "User-Agent": user_agent,
        "Accept": "application/json",
    }
    params = {
        "q": query,
        "format": "json",
        "limit": 1,
    }

    try:
        response = http_client.get(
            NOMINATIM_SEARCH_URL,
            params=params,
            headers=headers,
            timeout=timeout,
        )
        response.raise_for_status()
        payload = response.json()
    except requests.Timeout as exc:
        raise GeocodingTimeoutError(
            f"Geocoding service timed out while resolving '{query}'. Please try again."
        ) from exc
    except requests.RequestException as exc:
        raise GeocodingError(f"Nominatim request failed for '{query}': {exc}") from exc
    except ValueError as exc:
        raise GeocodingError(f"Invalid JSON returned by Nominatim for '{query}'.") from exc

    if not isinstance(payload, list) or not payload:
        raise AddressNotFoundError(f"Could not resolve address: '{query}'.")

    first_match = payload[0]
    try:
        lat = float(first_match["lat"])
        lon = float(first_match["lon"])
    except (KeyError, TypeError, ValueError) as exc:
        raise GeocodingError(
            f"Malformed coordinates in Nominatim response for '{query}'."
        ) from exc

    return (lat, lon)


def clear_geocode_cache() -> None:
    """Clear cached geocoding entries."""
    cache.clear()


def geocode_address(
    address: str,
    *,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    user_agent: str = DEFAULT_USER_AGENT,
    session: Optional[requests.Session] = None,
) -> tuple[float, float]:
    """Geocode a free-form address string into a ``(lat, lon)`` tuple via Nominatim.

    Uses a shared ``requests.Session`` and Django's ``LocMemCache`` (15-min TTL)
    by default so repeated lookups are instant while keeping requests sequential
    (respecting Nominatim's 1-request-per-second policy).
    """
    query = (address or "").strip()
    if not query:
        raise GeocodingError("Address must be a non-empty string.")

    if session is not None:
        return _fetch_from_nominatim(
            query,
            timeout=timeout,
            user_agent=user_agent,
            http_client=session,
        )

    normalized = " ".join(query.lower().split())
    cache_key = _build_cache_key(normalized)
    cached = cache.get(cache_key)
    if cached is not None:
        return cached

    coords = _fetch_from_nominatim(
        normalized,
        timeout=timeout,
        user_agent=user_agent,
        http_client=_DEFAULT_SESSION,
    )
    cache.set(cache_key, coords, timeout=_cache_ttl())
    return coords


def geocode_origin_destination(
    origin: str,
    destination: str,
    *,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    user_agent: str = DEFAULT_USER_AGENT,
    session: Optional[requests.Session] = None,
) -> tuple[tuple[float, float], tuple[float, float]]:
    """Geocode both origin and destination strings into ``((lat, lon), (lat, lon))``."""
    origin_coords = geocode_address(
        origin,
        timeout=timeout,
        user_agent=user_agent,
        session=session,
    )
    destination_coords = geocode_address(
        destination,
        timeout=timeout,
        user_agent=user_agent,
        session=session,
    )
    return origin_coords, destination_coords
