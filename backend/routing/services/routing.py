"""Route fetching (OpenRouteService with OSRM fallback) and spatial checkpoint sampling."""

from __future__ import annotations

import copy
import logging
import math
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Optional, Sequence

import polyline as polyline_codec
import requests
from django.conf import settings
from django.core.cache import cache

logger = logging.getLogger(__name__)

ORS_DIRECTIONS_URL = "https://api.openrouteservice.org/v2/directions/driving-hgv/geojson"
OSRM_ROUTE_URL_TEMPLATE = (
    "https://router.project-osrm.org/route/v1/driving/{origin_lon},{origin_lat};{dest_lon},{dest_lat}"
)
OSRM_VIA_ROUTE_URL_TEMPLATE = (
    "https://router.project-osrm.org/route/v1/driving/"
    "{origin_lon},{origin_lat};{via_lon},{via_lat};{dest_lon},{dest_lat}"
)

METERS_PER_MILE = 1609.344
EARTH_RADIUS_MILES = 3958.7613
DEFAULT_TIMEOUT_SECONDS = 15
DEFAULT_CACHE_TTL_SECONDS = 900
MAX_SNAP_DISTANCE_MILES = 50.0
MIN_DISTANCE_FOR_VIA_ALTERNATIVES_MILES = 20.0
MAX_ALTERNATIVE_DETOUR_RATIO = 1.6
VALID_INTERVAL_MILES = (10, 25, 50)
DEFAULT_INTERVAL_MILES = 25
MAX_ALTERNATIVES = 3


class RoutingError(Exception):
    """Raised when route fetching or parsing fails."""


class UnreachableRouteError(RoutingError):
    """Raised when no drivable road route exists between origin and destination."""


class RoutingTimeoutError(RoutingError):
    """Raised when the upstream routing provider times out."""


def _cache_ttl() -> int:
    return int(getattr(settings, "CACHE_TTL_SECONDS", DEFAULT_CACHE_TTL_SECONDS))


def clear_route_cache() -> None:
    """Clear cached routes."""
    cache.clear()


def _build_route_cache_key(
    origin: tuple[float, float],
    destination: tuple[float, float],
    provider_tag: str,
    max_alternatives: int,
) -> str:
    return (
        f"routes:v1:{provider_tag}:"
        f"{origin[0]:.4f},{origin[1]:.4f}:"
        f"{destination[0]:.4f},{destination[1]:.4f}:"
        f"{max_alternatives}"
    )


@dataclass
class RouteSegment:
    """Segment-level distance and duration metadata along a route."""

    distance_miles: float
    duration_seconds: float
    start_index: Optional[int] = None
    end_index: Optional[int] = None
    name: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "distance_miles": round(self.distance_miles, 3),
            "duration_seconds": round(self.duration_seconds, 2),
            "start_index": self.start_index,
            "end_index": self.end_index,
            "name": self.name,
        }


@dataclass
class Checkpoint:
    """A spatially sampled point along a route with cumulative distance and ETA."""

    index: int
    lat: float
    lon: float
    cumulative_distance_miles: float
    segment_distance_miles: float
    cumulative_duration_seconds: float
    eta: datetime

    def to_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "lat": round(self.lat, 6),
            "lon": round(self.lon, 6),
            "cumulative_distance_miles": round(self.cumulative_distance_miles, 2),
            "segment_distance_miles": round(self.segment_distance_miles, 2),
            "cumulative_duration_seconds": round(self.cumulative_duration_seconds, 1),
            "eta": self.eta.isoformat(),
        }


@dataclass
class RouteAlternative:
    """A distinct route alternative with geometry, summary metrics, segments, and checkpoints."""

    route_id: str
    provider: str
    geometry: dict[str, Any]
    encoded_polyline: str
    total_distance_miles: float
    total_duration_seconds: float
    segments: list[RouteSegment] = field(default_factory=list)
    checkpoints: list[Checkpoint] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "route_id": self.route_id,
            "provider": self.provider,
            "geometry": self.geometry,
            "encoded_polyline": self.encoded_polyline,
            "total_distance_miles": round(self.total_distance_miles, 2),
            "total_duration_seconds": round(self.total_duration_seconds, 1),
            "segments": [seg.to_dict() for seg in self.segments],
            "checkpoints": [cp.to_dict() for cp in self.checkpoints],
        }


def haversine_miles(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Calculate great-circle distance in statute miles between two WGS84 points."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lon2 - lon1)

    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return EARTH_RADIUS_MILES * c


def _ensure_utc(dt: Optional[datetime]) -> datetime:
    if dt is None:
        return datetime.now(timezone.utc)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _extract_lat_lon_coords(geometry: dict[str, Any]) -> list[tuple[float, float]]:
    """Convert GeoJSON LineString ``[[lon, lat(, elev)], ...]`` to ``[(lat, lon), ...]``."""
    coords = geometry.get("coordinates") if isinstance(geometry, dict) else None
    if not coords or not isinstance(coords, list):
        raise RoutingError("Route geometry is missing a valid 'coordinates' list.")
    return [(float(pt[1]), float(pt[0])) for pt in coords]


def _normalize_geojson_linestring(coords_lon_lat: Sequence[Sequence[float]]) -> dict[str, Any]:
    return {
        "type": "LineString",
        "coordinates": [[float(pt[0]), float(pt[1])] for pt in coords_lon_lat],
    }


def _deduplicate_routes(routes: list[RouteAlternative], limit: int) -> list[RouteAlternative]:
    seen_polylines: set[str] = set()
    unique: list[RouteAlternative] = []
    for route in routes:
        if route.encoded_polyline in seen_polylines:
            continue
        seen_polylines.add(route.encoded_polyline)
        unique.append(route)
        if len(unique) >= limit:
            break
    for idx, route in enumerate(unique, start=1):
        route.route_id = f"route_{idx}"
    return unique


def _fetch_ors_routes(
    origin: tuple[float, float],
    destination: tuple[float, float],
    *,
    api_key: str,
    max_alternatives: int = MAX_ALTERNATIVES,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    session: Optional[requests.Session] = None,
) -> list[RouteAlternative]:
    origin_lat, origin_lon = origin
    dest_lat, dest_lon = destination
    target_count = max(1, min(max_alternatives, MAX_ALTERNATIVES))

    headers = {
        "Authorization": api_key,
        "Content-Type": "application/json",
        "Accept": "application/json, application/geo+json",
    }
    body: dict[str, Any] = {
        "coordinates": [[origin_lon, origin_lat], [dest_lon, dest_lat]],
        "instructions": True,
    }
    if target_count > 1:
        body["alternative_routes"] = {
            "target_count": target_count,
            "weight_factor": 1.6,
            "share_factor": 0.6,
        }

    http_client = session or requests
    try:
        response = http_client.post(
            ORS_DIRECTIONS_URL,
            json=body,
            headers=headers,
            timeout=timeout,
        )
        if response.status_code == 404:
            raise UnreachableRouteError(
                "No drivable truck route could be found between origin and destination."
            )
        response.raise_for_status()
        payload = response.json()
    except UnreachableRouteError:
        raise
    except requests.Timeout as exc:
        raise RoutingTimeoutError(
            "OpenRouteService timed out while calculating truck routes."
        ) from exc
    except requests.HTTPError as exc:
        err_text = ""
        try:
            err_body = exc.response.json() if exc.response is not None else {}
            err_code = err_body.get("error", {}).get("code") if isinstance(err_body, dict) else None
            err_text = str(err_body.get("error", {}).get("message", "")) if isinstance(err_body, dict) else ""
            if err_code in (2009, 2010) or "could not be found" in err_text.lower():
                raise UnreachableRouteError(
                    "No drivable truck route could be found between origin and destination."
                ) from exc
        except UnreachableRouteError:
            raise
        except Exception:
            pass
        raise RoutingError(f"OpenRouteService request failed: {exc}") from exc
    except (requests.RequestException, ValueError) as exc:
        raise RoutingError(f"OpenRouteService request failed: {exc}") from exc

    features = payload.get("features") if isinstance(payload, dict) else None
    if not features:
        raise RoutingError("OpenRouteService returned no route features.")

    routes: list[RouteAlternative] = []
    for idx, feature in enumerate(features, start=1):
        raw_geometry = feature.get("geometry", {})
        raw_coords = raw_geometry.get("coordinates", [])
        if len(raw_coords) < 2:
            continue

        geometry = _normalize_geojson_linestring(raw_coords)
        lat_lon_points = [(pt[1], pt[0]) for pt in geometry["coordinates"]]
        encoded = polyline_codec.encode(lat_lon_points)

        props = feature.get("properties", {})
        summary = props.get("summary", {})
        total_distance_miles = float(summary.get("distance", 0.0)) / METERS_PER_MILE
        total_duration_seconds = float(summary.get("duration", 0.0))

        segments: list[RouteSegment] = []
        for raw_segment in props.get("segments", []):
            steps = raw_segment.get("steps") or []
            if steps:
                for step in steps:
                    way_points = step.get("way_points") or []
                    start_idx = int(way_points[0]) if len(way_points) >= 2 else None
                    end_idx = int(way_points[1]) if len(way_points) >= 2 else None
                    segments.append(
                        RouteSegment(
                            distance_miles=float(step.get("distance", 0.0)) / METERS_PER_MILE,
                            duration_seconds=float(step.get("duration", 0.0)),
                            start_index=start_idx,
                            end_index=end_idx,
                            name=str(step.get("name", "")),
                        )
                    )
            else:
                segments.append(
                    RouteSegment(
                        distance_miles=float(raw_segment.get("distance", 0.0)) / METERS_PER_MILE,
                        duration_seconds=float(raw_segment.get("duration", 0.0)),
                    )
                )

        routes.append(
            RouteAlternative(
                route_id=f"route_{idx}",
                provider="ors",
                geometry=geometry,
                encoded_polyline=encoded,
                total_distance_miles=total_distance_miles,
                total_duration_seconds=total_duration_seconds,
                segments=segments,
            )
        )

    if not routes:
        raise RoutingError("OpenRouteService returned no valid routes.")

    return _deduplicate_routes(routes, target_count)


def _parse_osrm_route(raw_route: dict[str, Any], idx: int) -> Optional[RouteAlternative]:
    raw_geometry = raw_route.get("geometry", {})
    raw_coords = raw_geometry.get("coordinates", [])
    if len(raw_coords) < 2:
        return None

    geometry = _normalize_geojson_linestring(raw_coords)
    lat_lon_points = [(pt[1], pt[0]) for pt in geometry["coordinates"]]
    encoded = polyline_codec.encode(lat_lon_points)

    total_distance_miles = float(raw_route.get("distance", 0.0)) / METERS_PER_MILE
    total_duration_seconds = float(raw_route.get("duration", 0.0))

    segments: list[RouteSegment] = []
    for leg in raw_route.get("legs", []):
        steps = leg.get("steps") or []
        if steps:
            for step in steps:
                segments.append(
                    RouteSegment(
                        distance_miles=float(step.get("distance", 0.0)) / METERS_PER_MILE,
                        duration_seconds=float(step.get("duration", 0.0)),
                        name=str(step.get("name", "")),
                    )
                )
        else:
            segments.append(
                RouteSegment(
                    distance_miles=float(leg.get("distance", 0.0)) / METERS_PER_MILE,
                    duration_seconds=float(leg.get("duration", 0.0)),
                )
            )

    return RouteAlternative(
        route_id=f"route_{idx}",
        provider="osrm",
        geometry=geometry,
        encoded_polyline=encoded,
        total_distance_miles=total_distance_miles,
        total_duration_seconds=total_duration_seconds,
        segments=segments,
    )


def _compute_perpendicular_via_points(
    origin: tuple[float, float],
    destination: tuple[float, float],
) -> list[tuple[float, float]]:
    """Compute left/right perpendicular midpoint offsets to discover distinct highway corridors."""
    o_lat, o_lon = origin
    d_lat, d_lon = destination
    mid_lat = (o_lat + d_lat) / 2.0
    mid_lon = (o_lon + d_lon) / 2.0

    vec_lat = d_lat - o_lat
    vec_lon = d_lon - o_lon
    length = math.hypot(vec_lat, vec_lon)
    if length < 1e-5:
        return []

    # Unit perpendicular vector rotated 90 degrees
    perp_lat = -vec_lon / length
    perp_lon = vec_lat / length

    # Offset ~14% of corridor span (clamped between ~5.5 mi and ~38 mi)
    offset_deg = min(0.55, max(0.08, length * 0.14))

    return [
        (
            max(-89.0, min(89.0, mid_lat + perp_lat * offset_deg)),
            max(-179.0, min(179.0, mid_lon + perp_lon * offset_deg)),
        ),
        (
            max(-89.0, min(89.0, mid_lat - perp_lat * offset_deg)),
            max(-179.0, min(179.0, mid_lon - perp_lon * offset_deg)),
        ),
    ]


def _route_midpoint(route: RouteAlternative) -> tuple[float, float]:
    coords = route.geometry["coordinates"]
    mid = coords[len(coords) // 2]
    return (float(mid[1]), float(mid[0]))


def _is_similar_route(candidate: RouteAlternative, existing: RouteAlternative) -> bool:
    if candidate.encoded_polyline == existing.encoded_polyline:
        return True
    dist_delta = abs(candidate.total_distance_miles - existing.total_distance_miles)
    mid_c = _route_midpoint(candidate)
    mid_e = _route_midpoint(existing)
    mid_delta_miles = haversine_miles(mid_c[0], mid_c[1], mid_e[0], mid_e[1])
    return dist_delta < 1.5 and mid_delta_miles < 3.0


def _fetch_osrm_via_route(
    origin: tuple[float, float],
    via_point: tuple[float, float],
    destination: tuple[float, float],
    *,
    timeout: int,
    session: Optional[requests.Session] = None,
) -> Optional[RouteAlternative]:
    origin_lat, origin_lon = origin
    via_lat, via_lon = via_point
    dest_lat, dest_lon = destination

    url = OSRM_VIA_ROUTE_URL_TEMPLATE.format(
        origin_lon=origin_lon,
        origin_lat=origin_lat,
        via_lon=via_lon,
        via_lat=via_lat,
        dest_lon=dest_lon,
        dest_lat=dest_lat,
    )
    params = {
        "alternatives": "false",
        "overview": "full",
        "geometries": "geojson",
        "steps": "true",
    }

    http_client = session or requests
    try:
        response = http_client.get(url, params=params, timeout=timeout)
        response.raise_for_status()
        payload = response.json()
    except (requests.RequestException, ValueError):
        return None

    if not isinstance(payload, dict) or payload.get("code") != "Ok":
        return None

    raw_routes = payload.get("routes") or []
    if not raw_routes:
        return None

    parsed = _parse_osrm_route(raw_routes[0], idx=0)
    if parsed is None:
        return None

    coords = parsed.geometry["coordinates"]
    if (
        haversine_miles(origin_lat, origin_lon, coords[0][1], coords[0][0]) > MAX_SNAP_DISTANCE_MILES
        or haversine_miles(dest_lat, dest_lon, coords[-1][1], coords[-1][0]) > MAX_SNAP_DISTANCE_MILES
    ):
        return None

    return parsed


def _supplement_osrm_alternatives(
    existing_routes: list[RouteAlternative],
    origin: tuple[float, float],
    destination: tuple[float, float],
    *,
    target_count: int,
    timeout: int,
    session: Optional[requests.Session] = None,
) -> list[RouteAlternative]:
    """Generate distinct corridor alternatives via lateral midpoint waypoints when OSRM returns < 3."""
    if len(existing_routes) >= target_count:
        return existing_routes

    primary_distance = existing_routes[0].total_distance_miles
    if primary_distance < MIN_DISTANCE_FOR_VIA_ALTERNATIVES_MILES:
        return existing_routes

    via_points = _compute_perpendicular_via_points(origin, destination)
    if not via_points:
        return existing_routes

    candidates: list[Optional[RouteAlternative]] = []
    if session is not None:
        for via in via_points:
            candidates.append(
                _fetch_osrm_via_route(
                    origin, via, destination, timeout=timeout, session=session
                )
            )
    else:
        with ThreadPoolExecutor(max_workers=len(via_points)) as executor:
            futures = [
                executor.submit(
                    _fetch_osrm_via_route, origin, via, destination, timeout=timeout
                )
                for via in via_points
            ]
            for future in futures:
                candidates.append(future.result())

    max_allowed_miles = primary_distance * MAX_ALTERNATIVE_DETOUR_RATIO
    combined = list(existing_routes)

    for candidate in candidates:
        if candidate is None:
            continue
        if candidate.total_distance_miles > max_allowed_miles:
            continue
        if any(_is_similar_route(candidate, ex) for ex in combined):
            continue
        combined.append(candidate)
        if len(combined) >= target_count:
            break

    return _deduplicate_routes(combined, target_count)


def _fetch_osrm_routes(
    origin: tuple[float, float],
    destination: tuple[float, float],
    *,
    max_alternatives: int = MAX_ALTERNATIVES,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    session: Optional[requests.Session] = None,
) -> list[RouteAlternative]:
    origin_lat, origin_lon = origin
    dest_lat, dest_lon = destination
    target_count = max(1, min(max_alternatives, MAX_ALTERNATIVES))

    url = OSRM_ROUTE_URL_TEMPLATE.format(
        origin_lon=origin_lon,
        origin_lat=origin_lat,
        dest_lon=dest_lon,
        dest_lat=dest_lat,
    )
    params = {
        "alternatives": target_count,
        "overview": "full",
        "geometries": "geojson",
        "steps": "true",
    }

    http_client = session or requests
    try:
        response = http_client.get(url, params=params, timeout=timeout)
        if response.status_code == 400:
            try:
                err_payload = response.json()
                if isinstance(err_payload, dict) and err_payload.get("code") in ("NoRoute", "NoSegment"):
                    raise UnreachableRouteError(
                        "No drivable road route could be found between origin and destination "
                        "(locations may be unreachable or separated by water)."
                    )
            except UnreachableRouteError:
                raise
            except ValueError:
                pass
        response.raise_for_status()
        payload = response.json()
    except UnreachableRouteError:
        raise
    except requests.Timeout as exc:
        raise RoutingTimeoutError(
            "Routing service timed out while calculating route alternatives. Please try again."
        ) from exc
    except (requests.RequestException, ValueError) as exc:
        raise RoutingError(f"OSRM request failed: {exc}") from exc

    if not isinstance(payload, dict):
        raise RoutingError("OSRM routing error: Invalid payload")

    osrm_code = payload.get("code")
    if osrm_code in ("NoRoute", "NoSegment"):
        raise UnreachableRouteError(
            "No drivable road route could be found between origin and destination "
            "(locations may be unreachable or separated by water)."
        )
    if osrm_code != "Ok":
        message = payload.get("message", "Unknown OSRM error")
        raise RoutingError(f"OSRM routing error: {message}")

    raw_routes = payload.get("routes") or []
    if not raw_routes:
        raise RoutingError("OSRM returned no routes.")

    routes: list[RouteAlternative] = []
    for idx, raw_route in enumerate(raw_routes, start=1):
        parsed = _parse_osrm_route(raw_route, idx)
        if parsed is not None:
            routes.append(parsed)

    if not routes:
        raise RoutingError("OSRM returned no valid routes.")

    # Guard against OSRM snapping transoceanic/isolated coordinates across continents.
    first_coords = routes[0].geometry["coordinates"]
    start_snap_miles = haversine_miles(
        origin_lat, origin_lon, first_coords[0][1], first_coords[0][0]
    )
    end_snap_miles = haversine_miles(
        dest_lat, dest_lon, first_coords[-1][1], first_coords[-1][0]
    )
    if start_snap_miles > MAX_SNAP_DISTANCE_MILES or end_snap_miles > MAX_SNAP_DISTANCE_MILES:
        raise UnreachableRouteError(
            "No drivable road route could be found between origin and destination "
            "(locations may be unreachable or separated by water)."
        )

    unique_routes = _deduplicate_routes(routes, target_count)
    if len(unique_routes) < target_count:
        unique_routes = _supplement_osrm_alternatives(
            unique_routes,
            origin,
            destination,
            target_count=target_count,
            timeout=timeout,
            session=session,
        )

    return unique_routes


def _build_vertex_cumulative_durations(
    num_vertices: int,
    cumulative_distances: list[float],
    total_duration_seconds: float,
    segments: Sequence[RouteSegment],
) -> list[float]:
    """Compute cumulative travel duration (seconds) at each polyline vertex.

    Uses segment ``start_index``/``end_index`` timing when available (e.g., ORS ``way_points``),
    and falls back to distance-proportional interpolation otherwise (e.g., OSRM).
    """
    total_poly_dist = cumulative_distances[-1] if cumulative_distances else 0.0
    indexed_segments = [
        seg
        for seg in segments
        if seg.start_index is not None
        and seg.end_index is not None
        and 0 <= seg.start_index <= seg.end_index < num_vertices
    ]

    if indexed_segments:
        vertex_durations = [0.0] * num_vertices
        elapsed = 0.0
        for seg in indexed_segments:
            s_idx = seg.start_index
            e_idx = seg.end_index
            assert s_idx is not None and e_idx is not None
            seg_poly_dist = cumulative_distances[e_idx] - cumulative_distances[s_idx]
            vertex_durations[s_idx] = elapsed
            for v in range(s_idx + 1, e_idx + 1):
                if seg_poly_dist > 0:
                    ratio = (cumulative_distances[v] - cumulative_distances[s_idx]) / seg_poly_dist
                else:
                    ratio = (v - s_idx) / max(1, (e_idx - s_idx))
                vertex_durations[v] = elapsed + ratio * seg.duration_seconds
            elapsed += seg.duration_seconds

        # Fill any trailing vertices beyond the last indexed segment
        last_covered = max(seg.end_index for seg in indexed_segments if seg.end_index is not None)
        for v in range(last_covered + 1, num_vertices):
            vertex_durations[v] = total_duration_seconds
        return vertex_durations

    if total_poly_dist <= 0:
        return [0.0] * num_vertices

    return [
        (dist / total_poly_dist) * total_duration_seconds
        for dist in cumulative_distances
    ]


def sample_route_checkpoints(
    route: RouteAlternative,
    *,
    departure_datetime: Optional[datetime] = None,
    interval_miles: int = DEFAULT_INTERVAL_MILES,
) -> list[Checkpoint]:
    """Sample checkpoints along a route's polyline every ``interval_miles`` (10, 25, or 50).

    Always includes the origin (index 0) and destination (final checkpoint).
    Interpolates exact ``(lat, lon)`` coordinates and cumulative travel duration along
    polyline edges to compute each checkpoint's ``eta``.
    """
    if interval_miles not in VALID_INTERVAL_MILES:
        raise ValueError(
            f"interval_miles must be one of {VALID_INTERVAL_MILES}, got {interval_miles}."
        )

    departure_utc = _ensure_utc(departure_datetime)
    points = _extract_lat_lon_coords(route.geometry)
    if len(points) < 2:
        raise RoutingError("Route must contain at least 2 coordinate points to sample.")

    # Compute cumulative Haversine distances along the polyline vertices.
    cumulative_poly_dists: list[float] = [0.0]
    for i in range(1, len(points)):
        edge = haversine_miles(
            points[i - 1][0], points[i - 1][1],
            points[i][0], points[i][1],
        )
        cumulative_poly_dists.append(cumulative_poly_dists[-1] + edge)

    total_poly_dist = cumulative_poly_dists[-1]
    # Scale factor aligns Haversine polyline length with provider road distance when available.
    distance_scale = (
        route.total_distance_miles / total_poly_dist
        if total_poly_dist > 0 and route.total_distance_miles > 0
        else 1.0
    )
    scaled_vertex_dists = [d * distance_scale for d in cumulative_poly_dists]
    total_distance_miles = scaled_vertex_dists[-1]

    vertex_durations = _build_vertex_cumulative_durations(
        len(points),
        cumulative_poly_dists,
        route.total_duration_seconds,
        route.segments,
    )

    checkpoints: list[Checkpoint] = [
        Checkpoint(
            index=0,
            lat=points[0][0],
            lon=points[0][1],
            cumulative_distance_miles=0.0,
            segment_distance_miles=0.0,
            cumulative_duration_seconds=0.0,
            eta=departure_utc,
        )
    ]

    next_target = float(interval_miles)
    prev_cp_dist = 0.0

    for i in range(1, len(points)):
        d_start = scaled_vertex_dists[i - 1]
        d_end = scaled_vertex_dists[i]
        edge_dist = d_end - d_start
        if edge_dist <= 0:
            continue

        t_start = vertex_durations[i - 1]
        t_end = vertex_durations[i]
        lat1, lon1 = points[i - 1]
        lat2, lon2 = points[i]

        while next_target < total_distance_miles and next_target <= d_end:
            frac = (next_target - d_start) / edge_dist
            interp_lat = lat1 + frac * (lat2 - lat1)
            interp_lon = lon1 + frac * (lon2 - lon1)
            interp_dur = t_start + frac * (t_end - t_start)

            checkpoints.append(
                Checkpoint(
                    index=len(checkpoints),
                    lat=interp_lat,
                    lon=interp_lon,
                    cumulative_distance_miles=next_target,
                    segment_distance_miles=next_target - prev_cp_dist,
                    cumulative_duration_seconds=interp_dur,
                    eta=departure_utc + timedelta(seconds=interp_dur),
                )
            )
            prev_cp_dist = next_target
            next_target += float(interval_miles)

    # Append the destination point if not already practically at the last checkpoint.
    remaining_dist = total_distance_miles - prev_cp_dist
    if remaining_dist > 1e-3 or len(checkpoints) == 1:
        end_lat, end_lon = points[-1]
        checkpoints.append(
            Checkpoint(
                index=len(checkpoints),
                lat=end_lat,
                lon=end_lon,
                cumulative_distance_miles=total_distance_miles,
                segment_distance_miles=max(0.0, remaining_dist),
                cumulative_duration_seconds=route.total_duration_seconds,
                eta=departure_utc + timedelta(seconds=route.total_duration_seconds),
            )
        )

    route.checkpoints = checkpoints
    return checkpoints


def fetch_routes(
    origin: tuple[float, float],
    destination: tuple[float, float],
    *,
    departure_datetime: Optional[datetime] = None,
    interval_miles: int = DEFAULT_INTERVAL_MILES,
    max_alternatives: int = MAX_ALTERNATIVES,
    ors_api_key: Optional[str] = None,
    allow_osrm_fallback: bool = True,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    session: Optional[requests.Session] = None,
) -> list[RouteAlternative]:
    """Fetch up to 3 distinct route alternatives and sample checkpoints along each.

    Uses OpenRouteService when ``ORS_API_KEY`` is configured (or passed explicitly),
    falling back to public OSRM otherwise (or on ORS failure when ``allow_osrm_fallback=True``).
    """
    if interval_miles not in VALID_INTERVAL_MILES:
        raise ValueError(
            f"interval_miles must be one of {VALID_INTERVAL_MILES}, got {interval_miles}."
        )

    api_key = (
        ors_api_key
        if ors_api_key is not None
        else getattr(settings, "ORS_API_KEY", "")
    ).strip()

    provider_tag = "ors" if api_key else "osrm"
    cache_key = _build_route_cache_key(origin, destination, provider_tag, max_alternatives)

    routes: Optional[list[RouteAlternative]] = None
    if session is None:
        cached_routes = cache.get(cache_key)
        if cached_routes is not None:
            routes = copy.deepcopy(cached_routes)

    if routes is None:
        if api_key:
            try:
                routes = _fetch_ors_routes(
                    origin,
                    destination,
                    api_key=api_key,
                    max_alternatives=max_alternatives,
                    timeout=timeout,
                    session=session,
                )
            except UnreachableRouteError:
                raise
            except RoutingError as exc:
                if not allow_osrm_fallback:
                    raise
                logger.warning("ORS routing failed (%s); falling back to public OSRM.", exc)
                routes = _fetch_osrm_routes(
                    origin,
                    destination,
                    max_alternatives=max_alternatives,
                    timeout=timeout,
                    session=session,
                )
        else:
            routes = _fetch_osrm_routes(
                origin,
                destination,
                max_alternatives=max_alternatives,
                timeout=timeout,
                session=session,
            )

        if session is None:
            cache.set(cache_key, copy.deepcopy(routes), timeout=_cache_ttl())

    departure_utc = _ensure_utc(departure_datetime)
    for route in routes:
        sample_route_checkpoints(
            route,
            departure_datetime=departure_utc,
            interval_miles=interval_miles,
        )

    return routes
