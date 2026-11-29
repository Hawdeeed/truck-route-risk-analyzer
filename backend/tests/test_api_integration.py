"""End-to-end DRF APIClient integration tests for POST /api/routes/analyze/ (zero live network calls)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock

import pytest
import requests
from django.core.cache import cache
from rest_framework.test import APIClient

from routing.services.risk_engine import CRITICAL_NO_VIABLE_ROUTES_WARNING
from routing.services.routing import METERS_PER_MILE


@pytest.fixture(autouse=True)
def _clear_django_cache():
    cache.clear()
    yield
    cache.clear()


def _mock_http_response(payload, status_code: int = 200) -> MagicMock:
    resp = MagicMock()
    resp.status_code = status_code
    resp.json.return_value = payload
    if status_code >= 400:
        err = requests.HTTPError(f"HTTP {status_code}")
        err.response = resp
        resp.raise_for_status.side_effect = err
    else:
        resp.raise_for_status.return_value = None
    return resp


def _build_osrm_three_routes() -> dict:
    """Three distinct 50-mile corridors from (40.0, -90.0) to (40.72, -90.0)."""
    # Route 1: bows west (lon=-90.20) -> 42 mph wind -> escalated to Severe for 44,000 lbs
    coords_1 = [[-90.0, 40.0], [-90.20, 40.36], [-90.0, 40.72]]
    # Route 2: central (lon=-90.00) -> 12 mph wind -> Low risk -> Recommended winner
    coords_2 = [[-90.0, 40.0], [-90.00, 40.36], [-90.0, 40.72]]
    # Route 3: bows east (lon=-89.80) -> 60 mph wind -> No Travel -> Non-viable
    coords_3 = [[-90.0, 40.0], [-89.80, 40.36], [-90.0, 40.72]]

    def _route_obj(coords, miles, duration_min):
        meters = miles * METERS_PER_MILE
        secs = duration_min * 60.0
        return {
            "geometry": {"type": "LineString", "coordinates": coords},
            "distance": meters,
            "duration": secs,
            "legs": [
                {
                    "distance": meters,
                    "duration": secs,
                    "steps": [{"distance": meters, "duration": secs, "name": "I-55"}],
                }
            ],
        }

    return {
        "code": "Ok",
        "routes": [
            _route_obj(coords_1, miles=50.0, duration_min=55.0),
            _route_obj(coords_2, miles=52.0, duration_min=68.0),
            _route_obj(coords_3, miles=49.0, duration_min=50.0),
        ],
    }


def _build_open_meteo_payload(
    lat_str: str,
    lon_str: str,
    *,
    force_wind_mph: float | None = None,
) -> dict | list[dict]:
    lats = [float(x) for x in lat_str.split(",")]
    lons = [float(x) for x in lon_str.split(",")]
    base = datetime(2026, 11, 29, 0, 0, tzinfo=timezone.utc)
    times = [(base + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M") for h in range(72)]

    entries = []
    for lat, lon in zip(lats, lons):
        if force_wind_mph is not None:
            wind = force_wind_mph
        elif lon <= -90.10:
            wind = 42.0  # High wind -> Severe with 44,000 lbs load
        elif lon >= -89.90:
            wind = 60.0  # No Travel wind
        else:
            wind = 12.0  # Low wind

        entries.append(
            {
                "latitude": lat,
                "longitude": lon,
                "hourly": {
                    "time": times,
                    "wind_speed_10m": [wind] * 72,
                    "rain": [0.0] * 72,
                    "snowfall": [0.0] * 72,
                },
            }
        )

    return entries[0] if len(entries) == 1 else entries


def _install_full_http_mocks(
    monkeypatch,
    *,
    osrm_payload: dict | None = None,
    force_wind_mph: float | None = None,
    timeout_service: str | None = None,
):
    """Patch Nominatim, OSRM, and Open-Meteo HTTP calls and return call counters."""
    counts = {"nominatim": 0, "osrm": 0, "open_meteo": 0}
    monkeypatch.setattr("django.conf.settings.ORS_API_KEY", "")

    def fake_nominatim_get(url, params=None, headers=None, timeout=None):
        if timeout_service == "nominatim":
            raise requests.Timeout("Nominatim timed out")
        counts["nominatim"] += 1
        q = (params or {}).get("q", "").lower()
        if "chicago" in q:
            return _mock_http_response([{"lat": "40.0", "lon": "-90.0"}])
        if "st. louis" in q:
            return _mock_http_response([{"lat": "40.72", "lon": "-90.0"}])
        return _mock_http_response([])

    def fake_requests_get(url, params=None, timeout=None):
        if "router.project-osrm.org" in url:
            if timeout_service == "osrm":
                raise requests.Timeout("OSRM timed out")
            counts["osrm"] += 1
            return _mock_http_response(osrm_payload or _build_osrm_three_routes())
        if "api.open-meteo.com" in url:
            if timeout_service == "open_meteo":
                raise requests.Timeout("Open-Meteo timed out")
            counts["open_meteo"] += 1
            payload = _build_open_meteo_payload(
                params["latitude"],
                params["longitude"],
                force_wind_mph=force_wind_mph,
            )
            return _mock_http_response(payload)
        raise AssertionError(f"Unexpected external URL called in test: {url}")

    monkeypatch.setattr(
        "routing.services.geocoding._DEFAULT_SESSION.get", fake_nominatim_get
    )
    monkeypatch.setattr("requests.get", fake_requests_get)
    return counts


# ---------------------------------------------------------------------------
# 1. Full happy path (3 ranked routes + heatmap + load override)
# ---------------------------------------------------------------------------


@pytest.mark.django_db
def test_analyze_routes_full_happy_path_three_routes(monkeypatch):
    _install_full_http_mocks(monkeypatch)
    client = APIClient()

    response = client.post(
        "/api/routes/analyze/",
        {
            "origin": "Chicago, IL",
            "destination": "St. Louis, MO",
            "departure_datetime": "2026-11-29T06:00:00Z",
            "load_weight_lbs": 44000,
            "interval_miles": 25,
        },
        format="json",
    )

    assert response.status_code == 200
    body = response.json()

    assert body["recommended_route_id"] == "route_2"
    assert body["critical_warning"] is None
    assert "Recommended:" in body["recommendation_reason"]
    assert len(body["routes"]) == 3

    # Ranked order: route_2 (all Low) > route_1 (Severe via load override) > route_3 (No Travel)
    assert [r["route_id"] for r in body["routes"]] == ["route_2", "route_1", "route_3"]
    assert [r["rank"] for r in body["routes"]] == [1, 2, 3]

    r_winner, r_severe, r_non_viable = body["routes"]
    assert r_winner["is_viable"] is True
    assert r_winner["risk_summary"]["severe_miles"] == 0.0
    assert r_winner["risk_summary"]["no_travel_miles"] == 0.0

    assert r_severe["is_viable"] is True
    assert r_severe["risk_summary"]["severe_miles"] > 0.0
    assert any(
        "40,000 lbs" in cp["reason"] and cp["risk_level"] == "Severe"
        for cp in r_severe["checkpoints"]
    )

    assert r_non_viable["is_viable"] is False
    assert r_non_viable["risk_summary"]["no_travel_miles"] > 0.0

    # Corridor 0-48h heatmap verification (4x4 grid = 16 points)
    heatmap = body["corridor_heatmap"]
    assert set(heatmap["bbox"].keys()) == {"min_lat", "min_lon", "max_lat", "max_lon"}
    assert len(heatmap["hours"]) == 49
    assert len(heatmap["grid_points"]) == 16
    assert len(heatmap["grid_points"][0]["hourly"]) == 49


@pytest.mark.django_db
def test_analyze_routes_all_non_viable_triggers_critical_warning(monkeypatch):
    _install_full_http_mocks(monkeypatch, force_wind_mph=62.0)
    client = APIClient()

    response = client.post(
        "/api/routes/analyze/",
        {
            "origin": "Chicago, IL",
            "destination": "St. Louis, MO",
            "departure_datetime": "2026-11-29T06:00:00Z",
            "load_weight_lbs": 35000,
            "interval_miles": 25,
        },
        format="json",
    )

    assert response.status_code == 200
    body = response.json()
    assert body["critical_warning"] == CRITICAL_NO_VIABLE_ROUTES_WARNING
    assert len(body["routes"]) == 3
    assert all(route["is_viable"] is False for route in body["routes"])


# ---------------------------------------------------------------------------
# 2. Cache hit verification (same params + interval_miles toggle)
# ---------------------------------------------------------------------------


@pytest.mark.django_db
def test_analyze_routes_cache_hits_on_repeat_and_interval_toggle(monkeypatch):
    counts = _install_full_http_mocks(monkeypatch)
    client = APIClient()

    payload_25 = {
        "origin": "Chicago, IL",
        "destination": "St. Louis, MO",
        "departure_datetime": "2026-11-29T06:00:00Z",
        "load_weight_lbs": 35000,
        "interval_miles": 25,
    }

    # 1st call: cold cache populates Nominatim (2 calls), OSRM (1 call), Open-Meteo
    resp1 = client.post("/api/routes/analyze/", payload_25, format="json")
    assert resp1.status_code == 200
    assert counts["nominatim"] == 2
    assert counts["osrm"] == 1
    first_meteo_calls = counts["open_meteo"]
    assert first_meteo_calls >= 1

    # 2nd identical call: 100% cache hit -> ZERO additional upstream HTTP calls
    resp2 = client.post("/api/routes/analyze/", payload_25, format="json")
    assert resp2.status_code == 200
    assert counts["nominatim"] == 2
    assert counts["osrm"] == 1
    assert counts["open_meteo"] == first_meteo_calls

    # 3rd call toggling interval_miles=10 -> reuses cached Nominatim & OSRM routes
    payload_10 = {**payload_25, "interval_miles": 10}
    resp3 = client.post("/api/routes/analyze/", payload_10, format="json")
    assert resp3.status_code == 200
    assert counts["nominatim"] == 2
    assert counts["osrm"] == 1
    assert len(resp3.json()["routes"][0]["checkpoints"]) > len(
        resp1.json()["routes"][0]["checkpoints"]
    )


# ---------------------------------------------------------------------------
# 3. Validation errors
# ---------------------------------------------------------------------------


@pytest.mark.django_db
@pytest.mark.parametrize(
    "bad_payload,expected_error_field",
    [
        (
            {
                "origin": "Chicago, IL",
                "destination": "St. Louis, MO",
                "load_weight_lbs": 35000,
                "interval_miles": 15,
            },
            "interval_miles",
        ),
        (
            {
                "origin": "Chicago, IL",
                "destination": "St. Louis, MO",
                "load_weight_lbs": -100,
                "interval_miles": 25,
            },
            "load_weight_lbs",
        ),
        (
            {
                "origin": "Chicago, IL",
                "destination": "St. Louis, MO",
                "load_weight_lbs": 0,
            },
            "load_weight_lbs",
        ),
        (
            {
                "destination": "St. Louis, MO",
                "load_weight_lbs": 35000,
            },
            "origin",
        ),
        (
            {
                "origin": "Chicago, IL",
                "load_weight_lbs": 35000,
            },
            "destination",
        ),
    ],
)
def test_analyze_routes_validation_errors(bad_payload, expected_error_field):
    client = APIClient()
    response = client.post("/api/routes/analyze/", bad_payload, format="json")
    assert response.status_code == 400
    assert expected_error_field in response.json()


# ---------------------------------------------------------------------------
# 4. Graceful error handling (unresolved, unreachable, timeouts)
# ---------------------------------------------------------------------------


@pytest.mark.django_db
def test_analyze_routes_unresolved_location_returns_400(monkeypatch):
    _install_full_http_mocks(monkeypatch)
    client = APIClient()

    response = client.post(
        "/api/routes/analyze/",
        {
            "origin": "Nonexistent Place 99999",
            "destination": "St. Louis, MO",
            "load_weight_lbs": 35000,
        },
        format="json",
    )
    assert response.status_code == 400
    body = response.json()
    assert body["error_code"] == "address_not_found"
    assert "nonexistent place 99999" in body["detail"].lower()


@pytest.mark.django_db
def test_analyze_routes_osrm_no_route_returns_422(monkeypatch):
    _install_full_http_mocks(
        monkeypatch,
        osrm_payload={"code": "NoRoute", "message": "Impossible route between points"},
    )
    client = APIClient()

    response = client.post(
        "/api/routes/analyze/",
        {
            "origin": "Chicago, IL",
            "destination": "St. Louis, MO",
            "load_weight_lbs": 35000,
        },
        format="json",
    )
    assert response.status_code == 422
    body = response.json()
    assert body["error_code"] == "unreachable_route"


@pytest.mark.django_db
def test_analyze_routes_transoceanic_snap_returns_422(monkeypatch):
    # OSRM snaps origin across the Atlantic (>50 mi from requested origin)
    snapped_payload = {
        "code": "Ok",
        "routes": [
            {
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[-9.5, 38.78], [-0.12, 51.50]],
                },
                "distance": 1336.0 * METERS_PER_MILE,
                "duration": 75000.0,
                "legs": [{"distance": 1336.0 * METERS_PER_MILE, "duration": 75000.0, "steps": []}],
            }
        ],
    }
    _install_full_http_mocks(monkeypatch, osrm_payload=snapped_payload)
    client = APIClient()

    response = client.post(
        "/api/routes/analyze/",
        {
            "origin": "Chicago, IL",
            "destination": "St. Louis, MO",
            "load_weight_lbs": 35000,
        },
        format="json",
    )
    assert response.status_code == 422
    assert response.json()["error_code"] == "unreachable_route"


@pytest.mark.django_db
@pytest.mark.parametrize(
    "failing_service,expected_code",
    [
        ("nominatim", "geocoding_timeout"),
        ("osrm", "routing_timeout"),
        ("open_meteo", "weather_timeout"),
    ],
)
def test_analyze_routes_upstream_timeouts_return_504(
    monkeypatch, failing_service, expected_code
):
    _install_full_http_mocks(monkeypatch, timeout_service=failing_service)

    client = APIClient()
    response = client.post(
        "/api/routes/analyze/",
        {
            "origin": "Chicago, IL",
            "destination": "St. Louis, MO",
            "load_weight_lbs": 35000,
        },
        format="json",
    )
    assert response.status_code == 504
    assert response.json()["error_code"] == expected_code
