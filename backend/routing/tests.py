from datetime import datetime, timedelta, timezone

import pytest
from rest_framework.test import APIClient

from routing.services.geocoding import AddressNotFoundError
from routing.services.routing import Checkpoint, RouteAlternative
from routing.services.weather import CheckpointWeather


@pytest.mark.django_db
def test_health_check():
    client = APIClient()
    response = client.get("/api/health/")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def _stub_route(route_id: str, duration_min: float, wind_mph: float):
    base = datetime(2026, 11, 29, 10, 0, tzinfo=timezone.utc)
    checkpoints = [
        Checkpoint(0, 40.0, -90.0, 0.0, 0.0, 0.0, base),
        Checkpoint(1, 40.35, -90.0, 25.0, 25.0, 1500.0, base + timedelta(minutes=25)),
        Checkpoint(2, 40.70, -90.0, 50.0, 25.0, duration_min * 60.0, base + timedelta(minutes=duration_min)),
    ]
    route = RouteAlternative(
        route_id=route_id,
        provider="osrm",
        geometry={"type": "LineString", "coordinates": [[-90.0, 40.0], [-90.0, 40.7]]},
        encoded_polyline=f"poly_{route_id}",
        total_distance_miles=50.0,
        total_duration_seconds=duration_min * 60.0,
        checkpoints=checkpoints,
    )
    weathers = [
        CheckpointWeather(cp.eta, wind_speed_10m=wind_mph, rain=0.0, snowfall=0.0)
        for cp in checkpoints
    ]
    return route, weathers


@pytest.mark.django_db
def test_analyze_routes_endpoint_success(monkeypatch):
    r1, w1 = _stub_route("route_1", duration_min=55.0, wind_mph=42.0)  # Escalated to Severe for 45k load
    r2, w2 = _stub_route("route_2", duration_min=68.0, wind_mph=15.0)  # All Low -> winner
    r3, w3 = _stub_route("route_3", duration_min=50.0, wind_mph=60.0)  # No Travel -> non-viable

    monkeypatch.setattr(
        "routing.views.geocode_origin_destination",
        lambda o, d: ((40.0, -90.0), (40.7, -90.0)),
    )
    monkeypatch.setattr(
        "routing.views.fetch_routes",
        lambda *args, **kwargs: [r1, r2, r3],
    )
    monkeypatch.setattr(
        "routing.views.fetch_weather_for_routes",
        lambda routes: {"route_1": w1, "route_2": w2, "route_3": w3},
    )
    monkeypatch.setattr(
        "routing.views.fetch_corridor_weather_heatmap",
        lambda routes, **kwargs: {
            "bbox": {"min_lat": 39.75, "min_lon": -90.25, "max_lat": 40.95, "max_lon": -89.75},
            "hours": ["2026-11-29T10:00:00+00:00"],
            "grid_points": [],
        },
    )

    client = APIClient()
    response = client.post(
        "/api/routes/analyze/",
        {
            "origin": "Chicago, IL",
            "destination": "St. Louis, MO",
            "departure_datetime": "2026-11-29T10:00:00Z",
            "load_weight_lbs": 45000,
            "interval_miles": 25,
        },
        format="json",
    )

    assert response.status_code == 200
    body = response.json()
    assert body["recommended_route_id"] == "route_2"
    assert body["critical_warning"] is None
    assert len(body["routes"]) == 3
    assert [r["route_id"] for r in body["routes"]] == ["route_2", "route_1", "route_3"]
    assert body["routes"][0]["checkpoints"][0]["risk_level"] == "Low"
    assert body["routes"][1]["checkpoints"][1]["risk_level"] == "Severe"
    assert "40,000 lbs" in body["routes"][1]["checkpoints"][1]["reason"]
    assert body["routes"][2]["is_viable"] is False
    assert "corridor_heatmap" in body
    assert "bbox" in body["corridor_heatmap"]


@pytest.mark.django_db
def test_analyze_routes_validation_errors():
    client = APIClient()

    # Invalid interval_miles and non-positive load_weight_lbs
    resp = client.post(
        "/api/routes/analyze/",
        {
            "origin": "Chicago, IL",
            "destination": "St. Louis, MO",
            "load_weight_lbs": 0,
            "interval_miles": 15,
        },
        format="json",
    )
    assert resp.status_code == 400
    errors = resp.json()
    assert "load_weight_lbs" in errors
    assert "interval_miles" in errors


@pytest.mark.django_db
def test_analyze_routes_unresolved_address_returns_400(monkeypatch):
    def _raise_not_found(o, d):
        raise AddressNotFoundError("Could not resolve address: 'Nowhere XYZ'")

    monkeypatch.setattr("routing.views.geocode_origin_destination", _raise_not_found)

    client = APIClient()
    resp = client.post(
        "/api/routes/analyze/",
        {
            "origin": "Nowhere XYZ",
            "destination": "Denver, CO",
            "load_weight_lbs": 25000,
        },
        format="json",
    )
    assert resp.status_code == 400
    assert "Could not resolve address" in resp.json()["detail"]
