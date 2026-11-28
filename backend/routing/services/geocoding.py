"""Geocoding service backed by OpenStreetMap Nominatim."""

from __future__ import annotations

from functools import lru_cache
from typing import Optional

import requests

NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search"
DEFAULT_USER_AGENT = "TruckRouteRiskAnalyzer/1.0 (weather-aware-truck-routing)"
DEFAULT_TIMEOUT_SECONDS = 10

_DEFAULT_SESSION = requests.Session()


class GeocodingError(Exception):
    """Base exception for geocoding failures."""


class AddressNotFoundError(GeocodingError):
    """Raised when Nominatim cannot resolve an address."""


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


@lru_cache(maxsize=256)
def _cached_geocode(
    normalized_query: str,
    timeout: int,
    user_agent: str,
) -> tuple[float, float]:
    return _fetch_from_nominatim(
        normalized_query,
        timeout=timeout,
        user_agent=user_agent,
        http_client=_DEFAULT_SESSION,
    )


def clear_geocode_cache() -> None:
    """Clear the in-memory Nominatim LRU cache."""
    _cached_geocode.cache_clear()


def geocode_address(
    address: str,
    *,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    user_agent: str = DEFAULT_USER_AGENT,
    session: Optional[requests.Session] = None,
) -> tuple[float, float]:
    """Geocode a free-form address string into a ``(lat, lon)`` tuple via Nominatim.

    Uses a shared ``requests.Session`` and ``lru_cache`` by default so repeated
    lookups are instant while keeping requests sequential (respecting Nominatim's
    1-request-per-second policy).

    Args:
        address: Origin or destination address/place name.
        timeout: HTTP timeout in seconds.
        user_agent: Custom User-Agent header required by Nominatim usage policy.
        session: Optional ``requests.Session`` for custom HTTP handling or testing
            (bypasses the shared LRU cache when provided).

    Returns:
        ``(lat, lon)`` as floats.

    Raises:
        GeocodingError: On blank input, network/HTTP error, or malformed response.
        AddressNotFoundError: When Nominatim returns no matching locations.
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

    return _cached_geocode(query.lower(), timeout, user_agent)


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
