"""Unit tests for geocoding, routing/sampling, and weather service modules."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock

import pytest
import requests

from routing.services.geocoding import (
    DEFAULT_USER_AGENT,
    AddressNotFoundError,
    GeocodingError,
    clear_geocode_cache,
    geocode_address,
    geocode_origin_destination,
)
from routing.services.routing import (
    METERS_PER_MILE,
    RouteAlternative,
    RouteSegment,
    fetch_routes,
    haversine_miles,
    sample_route_checkpoints,
)
from routing.services.weather import (
    clear_weather_cache,
    fetch_corridor_weather_heatmap,
    fetch_weather_for_routes,
)


def _mock_response(json_data, status_code=200):
    resp = MagicMock()
    resp.status_code = status_code
    resp.json.return_value = json_data
    if status_code >= 400:
        resp.raise_for_status.side_effect = requests.HTTPError(f"HTTP {status_code}")
    else:
        resp.raise_for_status.return_value = None
    return resp


# ---------------------------------------------------------------------------
# Geocoding tests
# ---------------------------------------------------------------------------


def test_geocode_address_success_and_user_agent():
    session = MagicMock()
    session.get.return_value = _mock_response(
        [{"lat": "41.8781136", "lon": "-87.6297982", "display_name": "Chicago, IL"}]
    )

    lat, lon = geocode_address("Chicago, IL", session=session)

    assert lat == pytest.approx(41.8781136)
    assert lon == pytest.approx(-87.6297982)
    _, kwargs = session.get.call_args
    assert kwargs["headers"]["User-Agent"] == DEFAULT_USER_AGENT
    assert kwargs["params"]["q"] == "Chicago, IL"


def test_geocode_address_not_found():
    session = MagicMock()
    session.get.return_value = _mock_response([])

    with pytest.raises(AddressNotFoundError):
        geocode_address("Nonexistent Place XYZ 99999", session=session)


def test_geocode_address_blank_and_network_error():
    with pytest.raises(GeocodingError):
        geocode_address("   ")

    session = MagicMock()
    session.get.side_effect = requests.Timeout("timed out")
    with pytest.raises(GeocodingError):
        geocode_address("Dallas, TX", session=session)


def test_geocode_origin_destination():
    session = MagicMock()
    session.get.side_effect = [
        _mock_response([{"lat": "41.8781", "lon": "-87.6298"}]),
        _mock_response([{"lat": "39.7392", "lon": "-104.9903"}]),
    ]

    origin, dest = geocode_origin_destination("Chicago, IL", "Denver, CO", session=session)
    assert origin == (pytest.approx(41.8781), pytest.approx(-87.6298))
    assert dest == (pytest.approx(39.7392), pytest.approx(-104.9903))


def test_geocode_address_uses_lru_cache(monkeypatch):
    clear_geocode_cache()
    mock_get = MagicMock(
        return_value=_mock_response([{"lat": "34.0522", "lon": "-118.2437"}])
    )
    monkeypatch.setattr("routing.services.geocoding._DEFAULT_SESSION.get", mock_get)

    first = geocode_address("Los Angeles, CA")
    second = geocode_address("  los angeles, ca ")

    assert first == second == (pytest.approx(34.0522), pytest.approx(-118.2437))
    assert mock_get.call_count == 1
    clear_geocode_cache()


# ---------------------------------------------------------------------------
# Routing & checkpoint sampling tests
# ---------------------------------------------------------------------------


def _straight_line_coords_lon_lat(start_lat: float, start_lon: float, miles: float, points: int = 11):
    """Generate a northbound LineString of approximately ``miles`` miles."""
    # ~69.05 miles per degree of latitude
    delta_lat = miles / 69.05
    return [
        [start_lon, start_lat + delta_lat * (i / (points - 1))]
        for i in range(points)
    ]


def test_sample_route_checkpoints_intervals_and_eta():
    coords = _straight_line_coords_lon_lat(40.0, -90.0, miles=60.0, points=13)
    route = RouteAlternative(
        route_id="route_1",
        provider="osrm",
        geometry={"type": "LineString", "coordinates": coords},
        encoded_polyline="dummy",
        total_distance_miles=60.0,
        total_duration_seconds=3600.0,  # 60 mph constant average
    )
    departure = datetime(2026, 11, 29, 8, 0, tzinfo=timezone.utc)

    # 25-mile interval -> 0, 25, 50, 60 (4 checkpoints)
    cps_25 = sample_route_checkpoints(route, departure_datetime=departure, interval_miles=25)
    assert [round(cp.cumulative_distance_miles, 2) for cp in cps_25] == [0.0, 25.0, 50.0, 60.0]
    assert [round(cp.segment_distance_miles, 2) for cp in cps_25] == [0.0, 25.0, 25.0, 10.0]
    assert cps_25[0].eta == departure
    assert cps_25[1].eta == departure + timedelta(minutes=25)
    assert cps_25[2].eta == departure + timedelta(minutes=50)
    assert cps_25[3].eta == departure + timedelta(minutes=60)

    # 10-mile interval -> 0, 10, 20, 30, 40, 50, 60 (7 checkpoints)
    cps_10 = sample_route_checkpoints(route, departure_datetime=departure, interval_miles=10)
    assert len(cps_10) == 7
    assert [round(cp.cumulative_distance_miles, 1) for cp in cps_10] == [
        0.0, 10.0, 20.0, 30.0, 40.0, 50.0, 60.0
    ]

    # 50-mile interval -> 0, 50, 60 (3 checkpoints)
    cps_50 = sample_route_checkpoints(route, departure_datetime=departure, interval_miles=50)
    assert [round(cp.cumulative_distance_miles, 1) for cp in cps_50] == [0.0, 50.0, 60.0]

    with pytest.raises(ValueError):
        sample_route_checkpoints(route, departure_datetime=departure, interval_miles=15)


def test_sample_route_checkpoints_uses_ors_segment_timing():
    # Two equal-length 25-mile segments: first takes 1500s, second takes 3000s (slower).
    coords = _straight_line_coords_lon_lat(40.0, -90.0, miles=50.0, points=3)
    route = RouteAlternative(
        route_id="route_1",
        provider="ors",
        geometry={"type": "LineString", "coordinates": coords},
        encoded_polyline="dummy",
        total_distance_miles=50.0,
        total_duration_seconds=4500.0,
        segments=[
            RouteSegment(distance_miles=25.0, duration_seconds=1500.0, start_index=0, end_index=1),
            RouteSegment(distance_miles=25.0, duration_seconds=3000.0, start_index=1, end_index=2),
        ],
    )
    departure = datetime(2026, 11, 29, 10, 0, tzinfo=timezone.utc)
    cps = sample_route_checkpoints(route, departure_datetime=departure, interval_miles=25)

    assert len(cps) == 3
    assert cps[1].cumulative_duration_seconds == pytest.approx(1500.0, rel=1e-2)
    assert cps[1].eta == departure + timedelta(seconds=1500)
    assert cps[2].eta == departure + timedelta(seconds=4500)


def test_fetch_routes_uses_ors_when_api_key_set():
    coords_a = _straight_line_coords_lon_lat(40.0, -90.0, miles=50.0, points=5)
    coords_b = [[pt[0] + 0.1, pt[1]] for pt in coords_a]
    ors_payload = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "LineString", "coordinates": coords_a},
                "properties": {
                    "summary": {"distance": 50.0 * METERS_PER_MILE, "duration": 3000.0},
                    "segments": [
                        {
                            "distance": 50.0 * METERS_PER_MILE,
                            "duration": 3000.0,
                            "steps": [
                                {
                                    "distance": 50.0 * METERS_PER_MILE,
                                    "duration": 3000.0,
                                    "way_points": [0, 4],
                                    "name": "I-55",
                                }
                            ],
                        }
                    ],
                },
            },
            {
                "type": "Feature",
                "geometry": {"type": "LineString", "coordinates": coords_b},
                "properties": {
                    "summary": {"distance": 55.0 * METERS_PER_MILE, "duration": 3300.0},
                    "segments": [{"distance": 55.0 * METERS_PER_MILE, "duration": 3300.0}],
                },
            },
        ],
    }

    session = MagicMock()
    session.post.return_value = _mock_response(ors_payload)

    departure = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)
    routes = fetch_routes(
        (40.0, -90.0),
        (40.72, -90.0),
        departure_datetime=departure,
        interval_miles=25,
        ors_api_key="test-ors-key",
        session=session,
    )

    assert len(routes) == 2
    assert all(r.provider == "ors" for r in routes)
    assert routes[0].total_distance_miles == pytest.approx(50.0)
    assert len(routes[0].checkpoints) == 3
    assert routes[0].encoded_polyline != ""
    session.post.assert_called_once()
    session.get.assert_not_called()


def test_fetch_routes_falls_back_to_osrm_when_no_key():
    coords = _straight_line_coords_lon_lat(40.0, -90.0, miles=30.0, points=5)
    osrm_payload = {
        "code": "Ok",
        "routes": [
            {
                "geometry": {"type": "LineString", "coordinates": coords},
                "distance": 30.0 * METERS_PER_MILE,
                "duration": 1800.0,
                "legs": [
                    {
                        "distance": 30.0 * METERS_PER_MILE,
                        "duration": 1800.0,
                        "steps": [
                            {"distance": 30.0 * METERS_PER_MILE, "duration": 1800.0, "name": "US-66"}
                        ],
                    }
                ],
            }
        ],
    }

    session = MagicMock()
    session.get.return_value = _mock_response(osrm_payload)

    routes = fetch_routes(
        (40.0, -90.0),
        (40.43, -90.0),
        interval_miles=25,
        ors_api_key="",
        session=session,
    )

    assert len(routes) == 1
    assert routes[0].provider == "osrm"
    assert routes[0].total_distance_miles == pytest.approx(30.0)
    assert len(routes[0].checkpoints) == 3  # 0, 25, 30
    _, kwargs = session.get.call_args_list[0]
    assert kwargs["params"]["alternatives"] == 3


def test_osrm_supplements_to_three_distinct_routes_via_waypoints():
    coords_main = [[-90.0, 40.0], [-90.0, 40.5], [-90.0, 41.0]]
    coords_west = [[-90.0, 40.0], [-90.25, 40.5], [-90.0, 41.0]]
    coords_east = [[-90.0, 40.0], [-89.75, 40.5], [-90.0, 41.0]]

    def _osrm_single(coords, miles, secs):
        return _mock_response(
            {
                "code": "Ok",
                "routes": [
                    {
                        "geometry": {"type": "LineString", "coordinates": coords},
                        "distance": miles * METERS_PER_MILE,
                        "duration": secs,
                        "legs": [
                            {
                                "distance": miles * METERS_PER_MILE,
                                "duration": secs,
                                "steps": [],
                            }
                        ],
                    }
                ],
            }
        )

    session = MagicMock()
    session.get.side_effect = [
        _osrm_single(coords_main, 69.0, 3600.0),
        _osrm_single(coords_west, 74.0, 3900.0),
        _osrm_single(coords_east, 76.0, 4050.0),
    ]

    routes = fetch_routes(
        (40.0, -90.0),
        (41.0, -90.0),
        interval_miles=25,
        ors_api_key="",
        session=session,
    )

    assert len(routes) == 3
    assert [r.route_id for r in routes] == ["route_1", "route_2", "route_3"]
    assert session.get.call_count == 3


def test_haversine_miles_known_distance():
    # Chicago (41.8781, -87.6298) to St. Louis (38.6270, -90.1994) ~ 262 miles
    dist = haversine_miles(41.8781, -87.6298, 38.6270, -90.1994)
    assert 255.0 < dist < 270.0


# ---------------------------------------------------------------------------
# Weather tests
# ---------------------------------------------------------------------------


def _make_open_meteo_entry(start_utc: datetime, hours: int = 72, wind_base: float = 10.0):
    times = [
        (start_utc + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M")
        for h in range(hours)
    ]
    return {
        "hourly": {
            "time": times,
            "wind_speed_10m": [wind_base + h for h in range(hours)],
            "rain": [round(0.05 * (h % 4), 3) for h in range(hours)],
            "snowfall": [0.1 if h % 6 == 0 else 0.0 for h in range(hours)],
        }
    }


def test_fetch_weather_for_routes_batches_deduplicates_and_caches():
    clear_weather_cache()
    base_time = datetime(2026, 11, 29, 0, 0, tzinfo=timezone.utc)

    # Two routes sharing origin/destination cells (within 2-decimal rounding).
    coords_1 = [[-90.001, 40.001], [-90.001, 40.501]]
    coords_2 = [[-90.004, 40.004], [-90.500, 40.250], [-90.003, 40.502]]

    route_1 = RouteAlternative(
        route_id="route_1",
        provider="osrm",
        geometry={"type": "LineString", "coordinates": coords_1},
        encoded_polyline="r1",
        total_distance_miles=34.5,
        total_duration_seconds=3600.0,
    )
    route_2 = RouteAlternative(
        route_id="route_2",
        provider="osrm",
        geometry={"type": "LineString", "coordinates": coords_2},
        encoded_polyline="r2",
        total_distance_miles=45.0,
        total_duration_seconds=5400.0,
    )
    sample_route_checkpoints(route_1, departure_datetime=base_time + timedelta(minutes=20), interval_miles=50)
    sample_route_checkpoints(route_2, departure_datetime=base_time + timedelta(minutes=45), interval_miles=50)

    # Both routes share rounded cells (40.0, -90.0) and (40.5, -90.0) -> only 2 unique cells!
    session = MagicMock()
    session.get.return_value = _mock_response(
        [
            _make_open_meteo_entry(base_time, hours=72, wind_base=12.0),
            _make_open_meteo_entry(base_time, hours=72, wind_base=20.0),
        ]
    )

    weather_map = fetch_weather_for_routes([route_1, route_2], session=session)

    # Single batched HTTP call for both routes
    assert session.get.call_count == 1
    _, kwargs = session.get.call_args
    assert kwargs["params"]["wind_speed_unit"] == "mph"
    assert kwargs["params"]["precipitation_unit"] == "inch"
    assert kwargs["params"]["hourly"] == "wind_speed_10m,rain,snowfall"

    # Closest hour matching: 00:20 -> 00:00 (index 0), 00:45 -> 01:00 (index 1)
    assert weather_map["route_1"][0].forecast_time == base_time
    assert weather_map["route_1"][0].wind_speed_10m == pytest.approx(12.0)
    assert weather_map["route_2"][0].forecast_time == base_time + timedelta(hours=1)
    assert weather_map["route_2"][0].wind_speed_10m == pytest.approx(13.0)

    # Second call with same cells hits cache -> 0 new HTTP requests
    fetch_weather_for_routes([route_1, route_2], session=session)
    assert session.get.call_count == 1


def test_fetch_corridor_weather_heatmap_48h_grid():
    clear_weather_cache()
    base_time = datetime(2026, 11, 29, 6, 0, tzinfo=timezone.utc)

    route = RouteAlternative(
        route_id="route_1",
        provider="osrm",
        geometry={
            "type": "LineString",
            "coordinates": [[-90.0, 40.0], [-89.0, 41.0]],
        },
        encoded_polyline="r1",
        total_distance_miles=85.0,
        total_duration_seconds=5000.0,
    )

    # 2x2 grid = 4 cells
    session = MagicMock()
    session.get.return_value = _mock_response(
        [_make_open_meteo_entry(base_time, hours=72, wind_base=15.0) for _ in range(4)]
    )

    heatmap = fetch_corridor_weather_heatmap(
        [route],
        departure_datetime=base_time,
        hours=48,
        grid_rows=2,
        grid_cols=2,
        padding_deg=0.25,
        session=session,
    )

    assert session.get.call_count == 1
    assert heatmap["bbox"] == {
        "min_lat": 39.75,
        "min_lon": -90.25,
        "max_lat": 41.25,
        "max_lon": -88.75,
    }
    assert len(heatmap["grid_points"]) == 4
    # Inclusive 0..48h window -> 49 hourly timestamps
    assert len(heatmap["hours"]) == 49
    assert len(heatmap["grid_points"][0]["hourly"]) == 49
    first_hour = heatmap["grid_points"][0]["hourly"][0]
    assert set(first_hour.keys()) == {"time", "wind_speed_10m", "rain", "snowfall"}


def test_open_meteo_429_falls_back_to_met_norway():
    clear_weather_cache()
    base_time = datetime(2026, 11, 30, 12, 0, tzinfo=timezone.utc)

    route = RouteAlternative(
        route_id="route_1",
        provider="osrm",
        geometry={"type": "LineString", "coordinates": [[-90.0, 40.0], [-90.0, 40.0]]},
        encoded_polyline="r1",
        total_distance_miles=0.0,
        total_duration_seconds=0.0,
    )
    sample_route_checkpoints(route, departure_datetime=base_time, interval_miles=25)

    met_payload = {
        "properties": {
            "timeseries": [
                {
                    "time": "2026-11-30T12:00:00Z",
                    "data": {
                        "instant": {
                            "details": {
                                "wind_speed": 10.0,        # 10 m/s ~= 22.37 mph
                                "air_temperature": -2.0,   # freezing -> snowfall
                            }
                        },
                        "next_1_hours": {
                            "details": {"precipitation_amount": 2.54}  # 0.1 in liquid * 10 = 1.0 in/hr snow
                        },
                    },
                },
                {
                    "time": "2026-11-30T13:00:00Z",
                    "data": {
                        "instant": {
                            "details": {
                                "wind_speed": 5.0,
                                "air_temperature": 10.0,   # above freezing -> rain
                            }
                        },
                        "next_1_hours": {
                            "details": {"precipitation_amount": 5.08}  # 0.2 in/hr rain
                        },
                    },
                },
            ]
        }
    }

    session = MagicMock()
    session.get.side_effect = [
        _mock_response({"error": True, "reason": "Too Many Requests"}, status_code=429),
        _mock_response(met_payload, status_code=200),
    ]

    weather_map = fetch_weather_for_routes([route], session=session)
    cp_weather = weather_map["route_1"][0]

    assert cp_weather.wind_speed_10m == pytest.approx(22.37, rel=1e-2)
    assert cp_weather.rain == pytest.approx(0.0)
    assert cp_weather.snowfall == pytest.approx(1.0, rel=1e-2)
    assert session.get.call_count == 2
    assert "api.met.no" in session.get.call_args_list[1].args[0]

