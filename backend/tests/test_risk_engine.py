"""Comprehensive unit test suite for the risk engine, checkpoint ETA sampler, and route ranking."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from routing.services.risk_engine import (
    CRITICAL_NO_VIABLE_ROUTES_WARNING,
    RISK_HIGH,
    RISK_LOW,
    RISK_MODERATE,
    RISK_NO_TRAVEL,
    RISK_SCORES,
    RISK_SEVERE,
    analyze_and_rank_routes,
    classify_checkpoint_risk,
    score_route,
)
from routing.services.routing import (
    Checkpoint,
    RouteAlternative,
    RouteSegment,
    sample_route_checkpoints,
)
from routing.services.weather import CheckpointWeather


def _make_route(
    route_id: str,
    segment_specs: list[tuple[float, float, float, float]],
    duration_minutes: float,
) -> tuple[RouteAlternative, list[CheckpointWeather]]:
    """Build a mocked RouteAlternative + CheckpointWeather list.

    Each tuple in ``segment_specs`` is ``(segment_miles, wind_mph, rain_in_hr, snow_in_hr)``.
    """
    base = datetime(2026, 11, 29, 8, 0, tzinfo=timezone.utc)
    checkpoints: list[Checkpoint] = []
    weathers: list[CheckpointWeather] = []
    cum_miles = 0.0
    total_miles = sum(spec[0] for spec in segment_specs)

    for idx, (seg_miles, wind, rain, snow) in enumerate(segment_specs):
        cum_miles += seg_miles
        eta = base + timedelta(minutes=idx * 25)
        checkpoints.append(
            Checkpoint(
                index=idx,
                lat=40.0 + idx * 0.1,
                lon=-90.0,
                cumulative_distance_miles=cum_miles,
                segment_distance_miles=seg_miles,
                cumulative_duration_seconds=idx * 1500.0,
                eta=eta,
            )
        )
        weathers.append(
            CheckpointWeather(
                forecast_time=eta,
                wind_speed_10m=wind,
                rain=rain,
                snowfall=snow,
            )
        )

    route = RouteAlternative(
        route_id=route_id,
        provider="osrm",
        geometry={
            "type": "LineString",
            "coordinates": [[-90.0, 40.0], [-90.0, 40.5]],
        },
        encoded_polyline=f"poly_{route_id}",
        total_distance_miles=total_miles,
        total_duration_seconds=duration_minutes * 60.0,
        checkpoints=checkpoints,
    )
    return route, weathers


def _straight_line_lon_lat(start_lat: float, start_lon: float, miles: float, points: int = 5):
    delta_lat = miles / 69.05
    return [
        [start_lon, start_lat + delta_lat * (i / (points - 1))]
        for i in range(points)
    ]


# ---------------------------------------------------------------------------
# 1. Wind boundaries
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "wind_mph,expected_level",
    [
        (0.0, RISK_LOW),
        (24.9, RISK_LOW),
        (25.0, RISK_MODERATE),
        (34.0, RISK_MODERATE),
        (34.9, RISK_MODERATE),
        (35.0, RISK_HIGH),
        (44.0, RISK_HIGH),
        (44.9, RISK_HIGH),
        (45.0, RISK_SEVERE),
        (54.0, RISK_SEVERE),
        (54.9, RISK_SEVERE),
        (55.0, RISK_NO_TRAVEL),
        (75.0, RISK_NO_TRAVEL),
    ],
)
def test_wind_boundaries(wind_mph, expected_level):
    result = classify_checkpoint_risk(
        wind_speed_10m=wind_mph,
        rain=0.0,
        snowfall=0.0,
        load_weight_lbs=20000,
    )
    assert result.risk_level == expected_level
    assert result.risk_score == RISK_SCORES[expected_level]


# ---------------------------------------------------------------------------
# 2. Rain boundaries
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "rain_in_hr,expected_level",
    [
        (0.0, RISK_LOW),
        (0.09, RISK_LOW),
        (0.10, RISK_MODERATE),
        (0.24, RISK_MODERATE),
        (0.25, RISK_HIGH),
        (0.49, RISK_HIGH),
        (0.50, RISK_SEVERE),
        (1.00, RISK_SEVERE),
        (1.01, RISK_NO_TRAVEL),
    ],
)
def test_rain_boundaries(rain_in_hr, expected_level):
    result = classify_checkpoint_risk(
        wind_speed_10m=5.0,
        rain=rain_in_hr,
        snowfall=0.0,
        load_weight_lbs=20000,
    )
    assert result.risk_level == expected_level
    assert result.risk_score == RISK_SCORES[expected_level]


# ---------------------------------------------------------------------------
# 3. Snow boundaries
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "snow_in_hr,expected_level",
    [
        (0.0, RISK_LOW),
        (0.49, RISK_LOW),
        (0.50, RISK_MODERATE),
        (0.99, RISK_MODERATE),
        (1.00, RISK_HIGH),
        (1.99, RISK_HIGH),
        (2.00, RISK_SEVERE),
        (3.00, RISK_SEVERE),
        (3.01, RISK_NO_TRAVEL),
    ],
)
def test_snow_boundaries(snow_in_hr, expected_level):
    result = classify_checkpoint_risk(
        wind_speed_10m=5.0,
        rain=0.0,
        snowfall=snow_in_hr,
        load_weight_lbs=20000,
    )
    assert result.risk_level == expected_level
    assert result.risk_score == RISK_SCORES[expected_level]


# ---------------------------------------------------------------------------
# 4. Multi-hazard precedence
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "wind,rain,snow,load_lbs,expected_level,expected_factor",
    [
        # Low across all hazards
        (10.0, 0.02, 0.1, 25000, RISK_LOW, "clear"),
        # Rain (High) beats Wind (Moderate) and Snow (Low)
        (28.0, 0.35, 0.2, 25000, RISK_HIGH, "rain"),
        # Snow (Severe) beats Wind (High) and Rain (Moderate)
        (38.0, 0.15, 2.5, 25000, RISK_SEVERE, "snow"),
        # Wind (No Travel) beats Rain (Severe) and Snow (Severe)
        (58.0, 0.80, 2.8, 15000, RISK_NO_TRAVEL, "wind"),
        # Rain (No Travel) beats Wind (Severe) and Snow (High)
        (48.0, 1.25, 1.5, 25000, RISK_NO_TRAVEL, "rain"),
        # Snow (No Travel) beats Wind (High) and Rain (High)
        (40.0, 0.40, 3.5, 25000, RISK_NO_TRAVEL, "snow"),
        # Load-escalated Wind (42 mph + 45k lbs -> Severe) beats Rain (High) and Snow (Moderate)
        (42.0, 0.30, 0.8, 45000, RISK_SEVERE, "wind"),
        # Load-escalated Wind (48 mph + 35k lbs -> No Travel) beats Snow (Severe)
        (48.0, 0.0, 2.5, 35000, RISK_NO_TRAVEL, "wind"),
    ],
)
def test_multi_hazard_precedence(wind, rain, snow, load_lbs, expected_level, expected_factor):
    result = classify_checkpoint_risk(
        wind_speed_10m=wind,
        rain=rain,
        snowfall=snow,
        load_weight_lbs=load_lbs,
    )
    assert result.risk_level == expected_level
    assert result.primary_factor == expected_factor
    assert result.reason


# ---------------------------------------------------------------------------
# 5. Load weight overrides
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "wind_mph,load_lbs,expected_level,expected_reason_fragment",
    [
        # Wind >= 55 mph -> No Travel even with light load (10,000 lbs)
        (55.0, 10000, RISK_NO_TRAVEL, "55 mph"),
        (62.0, 10000, RISK_NO_TRAVEL, "55 mph"),
        # Wind 45-54 mph: 30,000 lbs stays Severe, 30,001 lbs escalates to No Travel
        (45.0, 30000, RISK_SEVERE, "Severe wind"),
        (54.0, 30000, RISK_SEVERE, "Severe wind"),
        (45.0, 30001, RISK_NO_TRAVEL, "30,000 lbs"),
        (50.0, 30001, RISK_NO_TRAVEL, "30,000 lbs"),
        (54.0, 30001, RISK_NO_TRAVEL, "30,000 lbs"),
        # Wind 35-44 mph: 40,000 lbs stays High, 40,001 lbs escalates to Severe
        (35.0, 40000, RISK_HIGH, "High wind"),
        (44.0, 40000, RISK_HIGH, "High wind"),
        (35.0, 40001, RISK_SEVERE, "40,000 lbs"),
        (42.0, 40001, RISK_SEVERE, "40,000 lbs"),
        (44.0, 40001, RISK_SEVERE, "40,000 lbs"),
    ],
)
def test_load_weight_overrides(wind_mph, load_lbs, expected_level, expected_reason_fragment):
    result = classify_checkpoint_risk(
        wind_speed_10m=wind_mph,
        rain=0.0,
        snowfall=0.0,
        load_weight_lbs=load_lbs,
    )
    assert result.risk_level == expected_level
    assert expected_reason_fragment in result.reason


# ---------------------------------------------------------------------------
# 6. Checkpoint ETA calculation & timezone handling
# ---------------------------------------------------------------------------


def test_checkpoint_eta_across_multiple_variable_speed_segments():
    # 3 segments of 25 miles each (75 miles total) with different travel durations:
    # Segment 1 (0->25 mi): 20 min (1200s)
    # Segment 2 (25->50 mi): 40 min (2400s) - slower mountain pass
    # Segment 3 (50->75 mi): 30 min (1800s)
    coords = _straight_line_lon_lat(40.0, -105.0, miles=75.0, points=4)
    route = RouteAlternative(
        route_id="route_1",
        provider="ors",
        geometry={"type": "LineString", "coordinates": coords},
        encoded_polyline="poly_eta",
        total_distance_miles=75.0,
        total_duration_seconds=5400.0,  # 90 min total
        segments=[
            RouteSegment(distance_miles=25.0, duration_seconds=1200.0, start_index=0, end_index=1),
            RouteSegment(distance_miles=25.0, duration_seconds=2400.0, start_index=1, end_index=2),
            RouteSegment(distance_miles=25.0, duration_seconds=1800.0, start_index=2, end_index=3),
        ],
    )
    departure = datetime(2026, 11, 29, 23, 0, tzinfo=timezone.utc)
    checkpoints = sample_route_checkpoints(route, departure_datetime=departure, interval_miles=25)

    assert len(checkpoints) == 4
    assert [round(cp.cumulative_distance_miles, 1) for cp in checkpoints] == [0.0, 25.0, 50.0, 75.0]
    assert checkpoints[0].eta == datetime(2026, 11, 29, 23, 0, tzinfo=timezone.utc)
    assert checkpoints[1].eta == datetime(2026, 11, 29, 23, 20, tzinfo=timezone.utc)
    # Crosses midnight cleanly
    assert checkpoints[2].eta == datetime(2026, 11, 30, 0, 0, tzinfo=timezone.utc)
    assert checkpoints[3].eta == datetime(2026, 11, 30, 0, 30, tzinfo=timezone.utc)


@pytest.mark.parametrize(
    "departure_dt,expected_utc_start",
    [
        # Naive datetime assumed UTC
        (
            datetime(2026, 11, 29, 14, 0),
            datetime(2026, 11, 29, 14, 0, tzinfo=timezone.utc),
        ),
        # US Central (UTC-6) converted to UTC
        (
            datetime(2026, 11, 29, 8, 0, tzinfo=timezone(timedelta(hours=-6))),
            datetime(2026, 11, 29, 14, 0, tzinfo=timezone.utc),
        ),
        # Positive offset (UTC+5) converted to UTC
        (
            datetime(2026, 11, 29, 19, 0, tzinfo=timezone(timedelta(hours=5))),
            datetime(2026, 11, 29, 14, 0, tzinfo=timezone.utc),
        ),
    ],
)
def test_checkpoint_eta_timezone_normalization(departure_dt, expected_utc_start):
    coords = _straight_line_lon_lat(40.0, -90.0, miles=50.0, points=5)
    route = RouteAlternative(
        route_id="route_1",
        provider="osrm",
        geometry={"type": "LineString", "coordinates": coords},
        encoded_polyline="poly_tz",
        total_distance_miles=50.0,
        total_duration_seconds=3600.0,  # 60 min total -> 30 min at 25 mi
    )

    checkpoints = sample_route_checkpoints(route, departure_datetime=departure_dt, interval_miles=25)
    assert len(checkpoints) == 3
    assert checkpoints[0].eta.tzinfo == timezone.utc
    assert checkpoints[0].eta == expected_utc_start
    assert checkpoints[1].eta == expected_utc_start + timedelta(minutes=30)
    assert checkpoints[2].eta == expected_utc_start + timedelta(minutes=60)


# ---------------------------------------------------------------------------
# 7. Route ranking & tie-breaker hierarchy
# ---------------------------------------------------------------------------


def test_ranking_viable_beats_non_viable_even_if_much_longer():
    # Route 1: fast (60 min) but has 25 No Travel miles
    r1, w1 = _make_route("route_1", [(0, 10, 0, 0), (25, 60, 0, 0), (25, 10, 0, 0)], duration_minutes=60)
    # Route 2: slow (180 min) with 25 Severe miles, but 0 No Travel miles (viable)
    r2, w2 = _make_route("route_2", [(0, 10, 0, 0), (25, 50, 0, 0), (25, 10, 0, 0)], duration_minutes=180)

    result = analyze_and_rank_routes(
        [r1, r2],
        {"route_1": w1, "route_2": w2},
        load_weight_lbs=20000,
    )
    assert result.recommended_route_id == "route_2"
    assert [r.route_id for r in result.routes] == ["route_2", "route_1"]
    assert result.routes[0].is_viable is True
    assert result.routes[1].is_viable is False
    assert result.critical_warning is None


def test_ranking_all_three_routes_non_viable_triggers_critical_warning():
    # All 3 fail viability: wind >= 55, rain > 1.00, and snow > 3.0
    r1, w1 = _make_route("route_1", [(0, 10, 0, 0), (25, 58, 0, 0), (25, 48, 0, 0)], duration_minutes=60)
    r2, w2 = _make_route("route_2", [(0, 10, 0, 0), (25, 10, 1.2, 0), (25, 10, 0, 0)], duration_minutes=70)
    r3, w3 = _make_route("route_3", [(0, 10, 0, 0), (25, 10, 0, 3.5), (25, 40, 0, 0)], duration_minutes=65)

    result = analyze_and_rank_routes(
        [r1, r2, r3],
        {"route_1": w1, "route_2": w2, "route_3": w3},
        load_weight_lbs=20000,
    )
    assert result.critical_warning == CRITICAL_NO_VIABLE_ROUTES_WARNING
    assert all(not r.is_viable for r in result.routes)
    # Tie on viability (all non-viable) -> r2 wins (0 severe, 0 high) over r3 (0 severe, 25 high) over r1 (25 severe)
    assert [r.route_id for r in result.routes] == ["route_2", "route_3", "route_1"]


@pytest.mark.parametrize(
    "scenario,specs_a,dur_a,specs_b,dur_b,expected_winner",
    [
        # Tie on viability -> fewest severe_miles wins (even if slower and more high_miles)
        (
            "fewest_severe_miles",
            [(0, 10, 0, 0), (25, 50, 0, 0), (25, 10, 0, 0)],  # 25 severe, 0 high
            60.0,
            [(0, 10, 0, 0), (10, 50, 0, 0), (40, 40, 0, 0)],  # 10 severe, 40 high
            90.0,
            "route_b",
        ),
        # Tie on viability & severe_miles -> fewest high_miles wins (even if slower)
        (
            "fewest_high_miles",
            [(0, 10, 0, 0), (25, 40, 0, 0), (25, 10, 0, 0)],  # 0 severe, 25 high
            60.0,
            [(0, 10, 0, 0), (10, 40, 0, 0), (40, 30, 0, 0)],  # 0 severe, 10 high
            85.0,
            "route_b",
        ),
        # Tie on viability, severe_miles & high_miles -> lowest average_risk_score wins
        (
            "lowest_average_risk_score",
            [(0, 10, 0, 0), (25, 30, 0, 0), (25, 30, 0, 0)],  # all Moderate (avg 2.0)
            55.0,
            [(0, 10, 0, 0), (25, 10, 0, 0), (25, 10, 0, 0)],  # all Low (avg 1.0)
            75.0,
            "route_b",
        ),
        # Tie on viability, severe_miles, high_miles & average_risk_score -> shortest duration wins
        (
            "shortest_duration",
            [(0, 10, 0, 0), (25, 10, 0, 0), (25, 10, 0, 0)],  # all Low (avg 1.0), 72 min
            72.0,
            [(0, 10, 0, 0), (25, 10, 0, 0), (25, 10, 0, 0)],  # all Low (avg 1.0), 64 min
            64.0,
            "route_b",
        ),
    ],
)
def test_ranking_tie_breaker_hierarchy(
    scenario, specs_a, dur_a, specs_b, dur_b, expected_winner
):
    ra, wa = _make_route("route_a", specs_a, duration_minutes=dur_a)
    rb, wb = _make_route("route_b", specs_b, duration_minutes=dur_b)

    result = analyze_and_rank_routes(
        [ra, rb],
        {"route_a": wa, "route_b": wb},
        load_weight_lbs=20000,
    )
    assert result.recommended_route_id == expected_winner, f"Failed tie-breaker: {scenario}"
    assert result.routes[0].rank == 1
    assert result.routes[1].rank == 2


def test_score_route_mileage_and_average_score_accuracy():
    route, weathers = _make_route(
        "route_1",
        [
            (0.0, 10.0, 0.0, 0.0),   # Low (0 mi)
            (25.0, 10.0, 0.0, 0.0),  # Low (25 mi) -> score 1
            (25.0, 30.0, 0.0, 0.0),  # Moderate (25 mi) -> score 2
            (25.0, 40.0, 0.0, 0.0),  # High (25 mi) -> score 3
            (25.0, 50.0, 0.0, 0.0),  # Severe (25 mi) -> score 4
        ],
        duration_minutes=120.0,
    )
    scored = score_route(route, weathers, load_weight_lbs=25000)
    assert scored.low_miles == pytest.approx(25.0)
    assert scored.moderate_miles == pytest.approx(25.0)
    assert scored.high_miles == pytest.approx(25.0)
    assert scored.severe_miles == pytest.approx(25.0)
    assert scored.no_travel_miles == pytest.approx(0.0)
    assert scored.average_risk_score == pytest.approx(2.5)
    assert scored.total_duration_minutes == pytest.approx(120.0)
    assert scored.is_viable is True

