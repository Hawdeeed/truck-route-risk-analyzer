"""Open-Meteo weather forecasting, coordinate-grid batching/caching, and corridor heatmap helpers."""

from __future__ import annotations

import logging
import math
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable, Optional, Sequence

import requests
from django.conf import settings
from django.core.cache import cache

from .routing import Checkpoint, RouteAlternative

logger = logging.getLogger(__name__)

OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
MET_NORWAY_FORECAST_URL = "https://api.met.no/weatherapi/locationforecast/2.0/compact"
MET_NORWAY_USER_AGENT = (
    "TruckRouteRiskAnalyzer/1.0 (https://github.com/Hawdeeed/truck-route-risk-analyzer)"
)
HOURLY_VARIABLES = ("wind_speed_10m", "rain", "snowfall")
DEFAULT_TIMEOUT_SECONDS = 10
MAX_BATCH_SIZE = 50
GRID_PRECISION_DECIMALS = 1
CACHE_TTL_SECONDS = 900  # 15 minutes
OPEN_METEO_COOLDOWN_KEY = "weather:open_meteo_cooldown:v1"
OPEN_METEO_COOLDOWN_SECONDS = 300  # 5-minute circuit breaker on 429
MAX_FORECAST_DAYS = 16
MET_NORWAY_MAX_WORKERS = 6

MPS_TO_MPH = 2.23693629
MM_TO_INCH = 1.0 / 25.4
FREEZING_SNOW_THRESHOLD_C = 0.5
SNOW_LIQUID_TO_DEPTH_RATIO = 10.0

_MET_SESSION = requests.Session()
_MET_SESSION.headers.update(
    {
        "User-Agent": MET_NORWAY_USER_AGENT,
        "Accept": "application/json",
    }
)


class WeatherError(Exception):
    """Raised when Open-Meteo weather fetching or parsing fails."""


class WeatherTimeoutError(WeatherError):
    """Raised when the Open-Meteo API times out."""


class WeatherRateLimitError(WeatherError):
    """Raised when Open-Meteo returns HTTP 429 Too Many Requests."""


@dataclass(frozen=True)
class CheckpointWeather:
    """Hourly weather conditions matched to a route checkpoint's ETA."""

    forecast_time: datetime
    wind_speed_10m: float  # mph
    rain: float            # inch/hr
    snowfall: float        # inch/hr

    def to_dict(self) -> dict[str, Any]:
        return {
            "forecast_time": self.forecast_time.isoformat(),
            "wind_speed_10m": round(self.wind_speed_10m, 2),
            "rain": round(self.rain, 3),
            "snowfall": round(self.snowfall, 3),
        }


@dataclass(frozen=True)
class _CachedForecast:
    forecast_days: int
    times: tuple[datetime, ...]
    wind_speed_10m: tuple[float, ...]
    rain: tuple[float, ...]
    snowfall: tuple[float, ...]


def _cache_ttl() -> int:
    return int(getattr(settings, "CACHE_TTL_SECONDS", CACHE_TTL_SECONDS))


def _cell_cache_key(cell: tuple[float, float], forecast_days: int) -> str:
    return (
        f"weather:cell:v1:{cell[0]:.{GRID_PRECISION_DECIMALS}f}:"
        f"{cell[1]:.{GRID_PRECISION_DECIMALS}f}:{forecast_days}"
    )


def clear_weather_cache() -> None:
    """Clear the Django weather grid cache (useful for testing)."""
    cache.clear()


def round_grid_cell(lat: float, lon: float, decimals: int = GRID_PRECISION_DECIMALS) -> tuple[float, float]:
    """Round coordinates to a grid cell key (default 2 decimal places ≈ 0.7 miles)."""
    return (round(float(lat), decimals), round(float(lon), decimals))


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _parse_open_meteo_time(raw_time: str) -> datetime:
    dt = datetime.fromisoformat(raw_time)
    return _ensure_utc(dt)


def _safe_float(value: Any) -> float:
    if value is None:
        return 0.0
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _parse_location_forecast(
    entry: dict[str, Any],
    forecast_days: int,
) -> _CachedForecast:
    hourly = entry.get("hourly")
    if not isinstance(hourly, dict) or not hourly.get("time"):
        raise WeatherError("Open-Meteo response missing 'hourly.time' series.")

    raw_times = hourly["time"]
    raw_wind = hourly.get("wind_speed_10m") or [0.0] * len(raw_times)
    raw_rain = hourly.get("rain") or [0.0] * len(raw_times)
    raw_snow = hourly.get("snowfall") or [0.0] * len(raw_times)

    times = tuple(_parse_open_meteo_time(t) for t in raw_times)
    wind = tuple(_safe_float(v) for v in raw_wind)
    rain = tuple(_safe_float(v) for v in raw_rain)
    snow = tuple(_safe_float(v) for v in raw_snow)

    return _CachedForecast(
        forecast_days=forecast_days,
        times=times,
        wind_speed_10m=wind,
        rain=rain,
        snowfall=snow,
    )


def _parse_met_norway_forecast(
    payload: dict[str, Any],
    forecast_days: int,
) -> _CachedForecast:
    """Parse MET Norway Locationforecast 2.0 compact JSON into ``_CachedForecast``."""
    timeseries = payload.get("properties", {}).get("timeseries")
    if not isinstance(timeseries, list) or not timeseries:
        raise WeatherError("MET Norway response missing 'properties.timeseries'.")

    times: list[datetime] = []
    wind_list: list[float] = []
    rain_list: list[float] = []
    snow_list: list[float] = []

    for entry in timeseries:
        raw_time = entry.get("time")
        if not raw_time:
            continue
        ts = _ensure_utc(datetime.fromisoformat(str(raw_time).replace("Z", "+00:00")))
        data = entry.get("data", {})
        instant = data.get("instant", {}).get("details", {})

        wind_mph = _safe_float(instant.get("wind_speed")) * MPS_TO_MPH
        temp_c = _safe_float(instant.get("air_temperature"))

        next_1h = data.get("next_1_hours", {}).get("details", {})
        next_6h = data.get("next_6_hours", {}).get("details", {})
        if "precipitation_amount" in next_1h:
            precip_mm_hr = _safe_float(next_1h.get("precipitation_amount"))
        elif "precipitation_amount" in next_6h:
            precip_mm_hr = _safe_float(next_6h.get("precipitation_amount")) / 6.0
        else:
            precip_mm_hr = 0.0

        if precip_mm_hr > 0.0 and temp_c <= FREEZING_SNOW_THRESHOLD_C:
            rain_in_hr = 0.0
            snow_in_hr = precip_mm_hr * MM_TO_INCH * SNOW_LIQUID_TO_DEPTH_RATIO
        else:
            rain_in_hr = precip_mm_hr * MM_TO_INCH
            snow_in_hr = 0.0

        times.append(ts)
        wind_list.append(wind_mph)
        rain_list.append(rain_in_hr)
        snow_list.append(snow_in_hr)

    if not times:
        raise WeatherError("MET Norway response contained no valid forecast timestamps.")

    return _CachedForecast(
        forecast_days=forecast_days,
        times=tuple(times),
        wind_speed_10m=tuple(wind_list),
        rain=tuple(rain_list),
        snowfall=tuple(snow_list),
    )


def _fetch_met_norway_cell(
    cell: tuple[float, float],
    *,
    forecast_days: int,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    session: Optional[requests.Session] = None,
) -> tuple[tuple[float, float], _CachedForecast]:
    http_client = session or _MET_SESSION
    params = {
        "lat": f"{cell[0]:.{GRID_PRECISION_DECIMALS}f}",
        "lon": f"{cell[1]:.{GRID_PRECISION_DECIMALS}f}",
    }
    headers = {
        "User-Agent": MET_NORWAY_USER_AGENT,
        "Accept": "application/json",
    }

    try:
        response = http_client.get(
            MET_NORWAY_FORECAST_URL,
            params=params,
            headers=headers,
            timeout=timeout,
        )
        response.raise_for_status()
        payload = response.json()
    except requests.Timeout as exc:
        raise WeatherTimeoutError(
            "Weather forecast fallback (MET Norway) timed out. Please try again."
        ) from exc
    except (requests.RequestException, ValueError) as exc:
        raise WeatherError(f"MET Norway fallback request failed: {exc}") from exc

    return cell, _parse_met_norway_forecast(payload, forecast_days=forecast_days)


def _fetch_met_norway_batch(
    cells: Sequence[tuple[float, float]],
    *,
    forecast_days: int,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    session: Optional[requests.Session] = None,
) -> dict[tuple[float, float], _CachedForecast]:
    """Fetch weather for a sequence of grid cells from MET Norway (concurrently when unmocked)."""
    if not cells:
        return {}

    parsed: dict[tuple[float, float], _CachedForecast] = {}
    if session is not None or len(cells) == 1:
        for cell in cells:
            key, forecast = _fetch_met_norway_cell(
                cell,
                forecast_days=forecast_days,
                timeout=timeout,
                session=session,
            )
            parsed[key] = forecast
        return parsed

    max_workers = min(MET_NORWAY_MAX_WORKERS, len(cells))
    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        futures = [
            executor.submit(
                _fetch_met_norway_cell,
                cell,
                forecast_days=forecast_days,
                timeout=timeout,
            )
            for cell in cells
        ]
        for future in futures:
            key, forecast = future.result()
            parsed[key] = forecast
    return parsed


def _fetch_open_meteo_batch(
    cells: Sequence[tuple[float, float]],
    *,
    forecast_days: int,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    session: Optional[requests.Session] = None,
) -> dict[tuple[float, float], _CachedForecast]:
    """Fetch a batch of grid cells from Open-Meteo, falling back to MET Norway on HTTP 429."""
    if not cells:
        return {}

    # If Open-Meteo recently rate-limited this server IP, route directly to MET Norway during cooldown.
    if session is None and cache.get(OPEN_METEO_COOLDOWN_KEY):
        return _fetch_met_norway_batch(
            cells,
            forecast_days=forecast_days,
            timeout=timeout,
        )

    params = {
        "latitude": ",".join(f"{lat:.{GRID_PRECISION_DECIMALS}f}" for lat, _ in cells),
        "longitude": ",".join(f"{lon:.{GRID_PRECISION_DECIMALS}f}" for _, lon in cells),
        "hourly": ",".join(HOURLY_VARIABLES),
        "wind_speed_unit": "mph",
        "precipitation_unit": "inch",
        "timezone": "UTC",
        "forecast_days": forecast_days,
    }

    http_client = session or requests
    try:
        response = http_client.get(
            OPEN_METEO_FORECAST_URL,
            params=params,
            timeout=timeout,
        )
        if response.status_code == 429:
            logger.warning(
                "Open-Meteo returned HTTP 429; falling back to MET Norway for %d cell(s).",
                len(cells),
            )
            if session is None:
                cache.set(
                    OPEN_METEO_COOLDOWN_KEY,
                    True,
                    timeout=OPEN_METEO_COOLDOWN_SECONDS,
                )
            try:
                return _fetch_met_norway_batch(
                    cells,
                    forecast_days=forecast_days,
                    timeout=timeout,
                    session=session,
                )
            except WeatherError as fallback_exc:
                raise WeatherRateLimitError(
                    "Weather forecast provider (Open-Meteo) is temporarily rate-limiting requests "
                    f"and fallback failed: {fallback_exc}"
                ) from fallback_exc
        response.raise_for_status()
        payload = response.json()
    except (WeatherRateLimitError, WeatherTimeoutError):
        raise
    except requests.Timeout as exc:
        raise WeatherTimeoutError(
            "Weather forecast service (Open-Meteo) timed out. Please try again."
        ) from exc
    except (requests.RequestException, ValueError) as exc:
        raise WeatherError(f"Open-Meteo request failed: {exc}") from exc

    # Open-Meteo returns a dict for 1 location and a list of dicts for >1 locations.
    if isinstance(payload, dict):
        if payload.get("error"):
            raise WeatherError(f"Open-Meteo error: {payload.get('reason', 'Unknown error')}")
        entries = [payload]
    elif isinstance(payload, list):
        entries = payload
    else:
        raise WeatherError("Unexpected payload format returned by Open-Meteo.")

    if len(entries) != len(cells):
        raise WeatherError(
            f"Open-Meteo returned {len(entries)} location(s) for {len(cells)} requested cell(s)."
        )

    parsed: dict[tuple[float, float], _CachedForecast] = {}
    for cell, entry in zip(cells, entries):
        parsed[cell] = _parse_location_forecast(entry, forecast_days=forecast_days)
    return parsed


def _get_forecasts_for_cells(
    cells: Iterable[tuple[float, float]],
    *,
    forecast_days: int = 3,
    batch_size: int = MAX_BATCH_SIZE,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    session: Optional[requests.Session] = None,
) -> dict[tuple[float, float], _CachedForecast]:
    """Deduplicate grid cells, serve cached entries from Django LocMemCache, and batch-fetch misses."""
    unique_cells = list(dict.fromkeys(cells))
    if not unique_cells:
        return {}

    key_by_cell = {cell: _cell_cache_key(cell, forecast_days) for cell in unique_cells}
    cached_map = cache.get_many(list(key_by_cell.values()))

    results: dict[tuple[float, float], _CachedForecast] = {}
    missing: list[tuple[float, float]] = []

    for cell in unique_cells:
        cached = cached_map.get(key_by_cell[cell])
        if cached is not None:
            results[cell] = cached
        else:
            missing.append(cell)

    if missing:
        batches = [
            missing[i : i + batch_size]
            for i in range(0, len(missing), batch_size)
        ]

        fetched: dict[tuple[float, float], _CachedForecast] = {}
        if len(batches) == 1 or session is not None:
            for batch in batches:
                fetched.update(
                    _fetch_open_meteo_batch(
                        batch,
                        forecast_days=forecast_days,
                        timeout=timeout,
                        session=session,
                    )
                )
        else:
            max_workers = min(4, len(batches))
            with ThreadPoolExecutor(max_workers=max_workers) as executor:
                futures = [
                    executor.submit(
                        _fetch_open_meteo_batch,
                        batch,
                        forecast_days=forecast_days,
                        timeout=timeout,
                    )
                    for batch in batches
                ]
                for future in futures:
                    fetched.update(future.result())

        cache.set_many(
            {key_by_cell[cell]: forecast for cell, forecast in fetched.items()},
            timeout=_cache_ttl(),
        )
        results.update(fetched)

    return results


def match_closest_forecast_hour(
    forecast: _CachedForecast,
    eta: datetime,
) -> CheckpointWeather:
    """Find the forecast hour closest to ``eta`` and return its weather metrics."""
    eta_utc = _ensure_utc(eta)
    best_idx = 0
    best_delta = abs((forecast.times[0] - eta_utc).total_seconds())

    for idx in range(1, len(forecast.times)):
        delta = abs((forecast.times[idx] - eta_utc).total_seconds())
        if delta < best_delta:
            best_delta = delta
            best_idx = idx
        elif delta > best_delta:
            # Forecast times are strictly increasing; once delta grows we passed the closest hour.
            break

    return CheckpointWeather(
        forecast_time=forecast.times[best_idx],
        wind_speed_10m=forecast.wind_speed_10m[best_idx],
        rain=forecast.rain[best_idx],
        snowfall=forecast.snowfall[best_idx],
    )


def _compute_required_forecast_days(etas: Sequence[datetime], min_days: int = 3) -> int:
    if not etas:
        return min_days
    now_utc = datetime.now(timezone.utc)
    max_eta = max(_ensure_utc(eta) for eta in etas)
    days_ahead = math.ceil(max(0.0, (max_eta - now_utc).total_seconds()) / 86400.0) + 1
    return max(min_days, min(MAX_FORECAST_DAYS, days_ahead))


def fetch_weather_for_checkpoints(
    checkpoints: Sequence[Checkpoint],
    *,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    session: Optional[requests.Session] = None,
) -> list[CheckpointWeather]:
    """Fetch and match hourly weather for a flat sequence of checkpoints."""
    if not checkpoints:
        return []

    cells = [round_grid_cell(cp.lat, cp.lon) for cp in checkpoints]
    forecast_days = _compute_required_forecast_days([cp.eta for cp in checkpoints])
    forecasts = _get_forecasts_for_cells(
        cells,
        forecast_days=forecast_days,
        timeout=timeout,
        session=session,
    )

    return [
        match_closest_forecast_hour(forecasts[cell], cp.eta)
        for cp, cell in zip(checkpoints, cells)
    ]


def fetch_weather_for_routes(
    routes: Sequence[RouteAlternative],
    *,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    session: Optional[requests.Session] = None,
) -> dict[str, list[CheckpointWeather]]:
    """Batch-fetch weather across all checkpoints of multiple routes simultaneously.

    Deduplicates rounded coordinate cells shared across route alternatives so a
    3-route request typically executes in a single batched Open-Meteo HTTP call.
    """
    all_checkpoints: list[Checkpoint] = []
    for route in routes:
        all_checkpoints.extend(route.checkpoints)

    if not all_checkpoints:
        return {route.route_id: [] for route in routes}

    cells = [round_grid_cell(cp.lat, cp.lon) for cp in all_checkpoints]
    forecast_days = _compute_required_forecast_days([cp.eta for cp in all_checkpoints])
    forecasts = _get_forecasts_for_cells(
        cells,
        forecast_days=forecast_days,
        timeout=timeout,
        session=session,
    )

    weather_by_route: dict[str, list[CheckpointWeather]] = {}
    for route in routes:
        weather_by_route[route.route_id] = [
            match_closest_forecast_hour(
                forecasts[round_grid_cell(cp.lat, cp.lon)],
                cp.eta,
            )
            for cp in route.checkpoints
        ]

    return weather_by_route


def compute_routes_bounding_box(
    routes: Sequence[RouteAlternative],
    *,
    padding_deg: float = 0.25,
) -> dict[str, float]:
    """Compute the combined ``(min_lat, min_lon, max_lat, max_lon)`` across all routes."""
    lats: list[float] = []
    lons: list[float] = []

    for route in routes:
        coords = route.geometry.get("coordinates", []) if isinstance(route.geometry, dict) else []
        for pt in coords:
            lons.append(float(pt[0]))
            lats.append(float(pt[1]))

    if not lats or not lons:
        raise WeatherError("Cannot compute bounding box: routes contain no coordinates.")

    min_lat = max(-90.0, min(lats) - padding_deg)
    max_lat = min(90.0, max(lats) + padding_deg)
    min_lon = max(-180.0, min(lons) - padding_deg)
    max_lon = min(180.0, max(lons) + padding_deg)

    return {
        "min_lat": round(min_lat, 4),
        "min_lon": round(min_lon, 4),
        "max_lat": round(max_lat, 4),
        "max_lon": round(max_lon, 4),
    }


def _linspace(start: float, end: float, count: int) -> list[float]:
    if count <= 1 or math.isclose(start, end):
        return [start]
    step = (end - start) / (count - 1)
    return [start + i * step for i in range(count)]


def fetch_corridor_weather_heatmap(
    routes: Sequence[RouteAlternative],
    *,
    departure_datetime: Optional[datetime] = None,
    hours: int = 48,
    grid_rows: int = 4,
    grid_cols: int = 4,
    padding_deg: float = 0.25,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    session: Optional[requests.Session] = None,
) -> dict[str, Any]:
    """Fetch 0–48h hourly weather grid data across the combined corridor bounding box.

    Args:
        routes: Sequence of ``RouteAlternative`` instances to cover.
        departure_datetime: Start time for the forecast window (defaults to current UTC hour).
        hours: Horizon in hours (default 48, clamped to 1..48).
        grid_rows: Number of latitude grid rows (default 6).
        grid_cols: Number of longitude grid columns (default 6).
        padding_deg: Padding in degrees around the combined route bounding box.
        timeout: HTTP timeout in seconds.
        session: Optional ``requests.Session`` for connection reuse or testing.

    Returns:
        Dictionary containing ``bbox``, ``hours`` (ISO timestamp list), and ``grid_points``
        with hourly ``wind_speed_10m`` (mph), ``rain`` (inch/hr), and ``snowfall`` (inch/hr).
    """
    if grid_rows < 1 or grid_cols < 1:
        raise ValueError("grid_rows and grid_cols must be at least 1.")

    horizon_hours = max(1, min(48, int(hours)))
    bbox = compute_routes_bounding_box(routes, padding_deg=padding_deg)

    lat_steps = _linspace(bbox["min_lat"], bbox["max_lat"], grid_rows)
    lon_steps = _linspace(bbox["min_lon"], bbox["max_lon"], grid_cols)
    grid_cells = list(
        dict.fromkeys(
            round_grid_cell(lat, lon)
            for lat in lat_steps
            for lon in lon_steps
        )
    )

    start_dt = _ensure_utc(departure_datetime) if departure_datetime else datetime.now(timezone.utc)
    start_hour = start_dt.replace(minute=0, second=0, microsecond=0)
    end_hour = start_hour + timedelta(hours=horizon_hours)

    forecast_days = _compute_required_forecast_days([end_hour], min_days=3)
    forecasts = _get_forecasts_for_cells(
        grid_cells,
        forecast_days=forecast_days,
        timeout=timeout,
        session=session,
    )

    reference_hours: list[str] = []
    grid_points: list[dict[str, Any]] = []

    for cell in grid_cells:
        forecast = forecasts[cell]
        hourly_entries: list[dict[str, Any]] = []
        for idx, ts in enumerate(forecast.times):
            if start_hour <= ts <= end_hour:
                hourly_entries.append(
                    {
                        "time": ts.isoformat(),
                        "wind_speed_10m": round(forecast.wind_speed_10m[idx], 2),
                        "rain": round(forecast.rain[idx], 3),
                        "snowfall": round(forecast.snowfall[idx], 3),
                    }
                )

        if not reference_hours and hourly_entries:
            reference_hours = [item["time"] for item in hourly_entries]

        grid_points.append(
            {
                "lat": cell[0],
                "lon": cell[1],
                "hourly": hourly_entries,
            }
        )

    return {
        "bbox": bbox,
        "hours": reference_hours,
        "grid_points": grid_points,
    }
