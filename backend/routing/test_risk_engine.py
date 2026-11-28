"""Unit tests for checkpoint risk classification, route scoring, and ranking."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from routing.services.risk_engine import (
    CRITICAL_NO_VIABLE_ROUTES_WARNING,
    RISK_HIGH,
    RISK_LOW,
    RISK_MODERATE,
    RISK_NO_TRAVEL,
    RISK_SEVERE,
    analyze_and_rank_routes,
    classify_checkpoint_risk,
    score_route,
)
from routing.services.routing import Checkpoint, RouteAlternative
from routing.services.weather import CheckpointWeather


def _make_route_with_weather(
    route_id: str,
    segment_specs: list[tuple[float, float, float, float]],
    duration_minutes: float,
) -> tuple[RouteAlternative, list[CheckpointWeather]]:
    """Build a RouteAlternative + CheckpointWeather list from ``(seg_miles, wind, rain, snow)`` tuples."""
    base = datetime(2026, 11, 29, 8, 0, tzinfo=timezone.utc)
    checkpoints: list[Checkpoint] = []
    weathers: list[CheckpointWeather] = []
    cum_miles = 0.0
    total_miles = sum(s[0] for s in segment_specs)

    for idx, (seg_miles, wind, rain, snow) in enumerate(segment_specs):
        cum_miles += seg_miles
        eta = base + timedelta(minutes=idx * 20)
        checkpoints.append(
            Checkpoint(
                index=idx,
                lat=40.0 + idx * 0.1,
                lon=-90.0,
                cumulative_distance_miles=cum_miles,
                segment_distance_miles=seg_miles,
                cumulative_duration_seconds=idx * 1200.0,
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


# ---------------------------------------------------------------------------
# Checkpoint classification tests
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "wind,expected",
    [
        (0.0, RISK_LOW),
        (24.9, RISK_LOW),
        (25.0, RISK_MODERATE),
        (34.0, RISK_MODERATE),
        (35.0, RISK_HIGH),
        (44.0, RISK_HIGH),
        (45.0, RISK_SEVERE),
        (54.0, RISK_SEVERE),
        (55.0, RISK_NO_TRAVEL),
        (70.0, RISK_NO_TRAVEL),
    ],
)
def test_wind_thresholds_standard_load(wind, expected):
    res = classify_checkpoint_risk(wind, rain=0.0, snowfall=0.0, load_weight_lbs=20000)
    assert res.risk_level == expected


@pytest.mark.parametrize(
    "rain,expected",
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
def test_rain_thresholds(rain, expected):
    res = classify_checkpoint_risk(wind_speed_10m=5.0, rain=rain, snowfall=0.0, load_weight_lbs=20000)
    assert res.risk_level == expected


@pytest.mark.parametrize(
    "snow,expected",
    [
        (0.0, RISK_LOW),
        (0.49, RISK_LOW),
        (0.5, RISK_MODERATE),
        (0.99, RISK_MODERATE),
        (1.0, RISK_HIGH),
        (1.99, RISK_HIGH),
        (2.0, RISK_SEVERE),
        (3.0, RISK_SEVERE),
        (3.1, RISK_NO_TRAVEL),
    ],
)
def test_snow_thresholds(snow, expected):
    res = classify_checkpoint_risk(wind_speed_10m=5.0, rain=0.0, snowfall=snow, load_weight_lbs=20000)
    assert res.risk_level == expected


def test_load_weight_overrides():
    # Wind >= 55 mph -> No Travel regardless of light load
    r1 = classify_checkpoint_risk(55.0, 0.0, 0.0, load_weight_lbs=5000)
    assert r1.risk_level == RISK_NO_TRAVEL

    # Wind 45-54 mph AND load > 30,000 lbs -> No Travel
    r2 = classify_checkpoint_risk(48.0, 0.0, 0.0, load_weight_lbs=30001)
    assert r2.risk_level == RISK_NO_TRAVEL
    assert "30,000 lbs" in r2.reason

    # Boundary: load == 30,000 lbs stays Severe
    r2_boundary = classify_checkpoint_risk(48.0, 0.0, 0.0, load_weight_lbs=30000)
    assert r2_boundary.risk_level == RISK_SEVERE

    # Wind 35-44 mph AND load > 40,000 lbs -> Severe
    r3 = classify_checkpoint_risk(42.0, 0.0, 0.0, load_weight_lbs=45000)
    assert r3.risk_level == RISK_SEVERE
    assert "High wind (42 mph) escalated to Severe due to load > 40,000 lbs" == r3.reason

    # Boundary: load == 40,000 lbs stays High
    r3_boundary = classify_checkpoint_risk(42.0, 0.0, 0.0, load_weight_lbs=40000)
    assert r3_boundary.risk_level == RISK_HIGH


def test_highest_severity_wins_across_factors():
    # Moderate wind (28 mph), Low rain, Severe snow (2.5 in/hr) -> Severe from snow
    res = classify_checkpoint_risk(28.0, 0.05, 2.5, load_weight_lbs=25000)
    assert res.risk_level == RISK_SEVERE
    assert res.primary_factor == "snow"
    assert "snowfall" in res.reason.lower()


# ---------------------------------------------------------------------------
# Route scoring & 5-tier ranking tests
# ---------------------------------------------------------------------------


def test_ranking_priority_1_viable_over_non_viable():
    # Route 1: fast (60 min) but has 25 No Travel miles
    r1, w1 = _make_route_with_weather("route_1", [(0, 10, 0, 0), (25, 60, 0, 0), (25, 10, 0, 0)], 60)
    # Route 2: slower (90 min) with Severe miles, but 0 No Travel miles (viable)
    r2, w2 = _make_route_with_weather("route_2", [(0, 10, 0, 0), (25, 48, 0, 0), (25, 10, 0, 0)], 90)

    result = analyze_and_rank_routes([r1, r2], {"route_1": w1, "route_2": w2}, load_weight_lbs=20000)
    assert result.recommended_route_id == "route_2"
    assert result.critical_warning is None
    assert result.routes[0].is_viable is True
    assert result.routes[1].is_viable is False
    assert "No Travel" in result.recommendation_reason


def test_ranking_priority_2_and_3_severe_then_high_miles():
    # Route 1: 25 severe miles, 0 high miles, 60 min
    r1, w1 = _make_route_with_weather("route_1", [(0, 10, 0, 0), (25, 48, 0, 0), (25, 10, 0, 0)], 60)
    # Route 2: 0 severe miles, 25 high miles, 70 min
    r2, w2 = _make_route_with_weather("route_2", [(0, 10, 0, 0), (25, 40, 0, 0), (25, 10, 0, 0)], 70)
    # Route 3: 0 severe miles, 10 high miles, 84 min (winner!)
    r3, w3 = _make_route_with_weather("route_3", [(0, 10, 0, 0), (10, 40, 0, 0), (40, 10, 0, 0)], 84)

    result = analyze_and_rank_routes(
        [r1, r2, r3],
        {"route_1": w1, "route_2": w2, "route_3": w3},
        load_weight_lbs=25000,
    )
    assert [r.route_id for r in result.routes] == ["route_3", "route_2", "route_1"]
    assert result.recommended_route_id == "route_3"
    assert "0 Severe miles" in result.recommendation_reason
    assert "15.0 fewer High-risk wind miles" in result.recommendation_reason
    assert "adding only 14 mins" in result.recommendation_reason


def test_ranking_priority_4_and_5_avg_score_then_duration():
    # Both have 0 severe and 0 high miles; Route 2 has lower avg score (all Low vs Moderate)
    r1, w1 = _make_route_with_weather("route_1", [(0, 10, 0, 0), (25, 30, 0, 0), (25, 30, 0, 0)], 50)
    r2, w2 = _make_route_with_weather("route_2", [(0, 10, 0, 0), (25, 10, 0, 0), (25, 10, 0, 0)], 65)
    # Route 3 ties Route 2 on all risk metrics (all Low) but is shorter duration (58 min)
    r3, w3 = _make_route_with_weather("route_3", [(0, 10, 0, 0), (25, 10, 0, 0), (25, 10, 0, 0)], 58)

    result = analyze_and_rank_routes(
        [r1, r2, r3],
        {"route_1": w1, "route_2": w2, "route_3": w3},
        load_weight_lbs=25000,
    )
    assert [r.route_id for r in result.routes] == ["route_3", "route_2", "route_1"]
    assert result.recommended_route_id == "route_3"


def test_all_routes_non_viable_sets_critical_warning():
    r1, w1 = _make_route_with_weather("route_1", [(0, 10, 0, 0), (25, 60, 0, 0)], 60)
    r2, w2 = _make_route_with_weather("route_2", [(0, 10, 0, 0), (25, 48, 0, 0)], 70)

    # load_weight_lbs > 30,000 escalates 48 mph wind on route_2 to No Travel as well!
    result = analyze_and_rank_routes(
        [r1, r2],
        {"route_1": w1, "route_2": w2},
        load_weight_lbs=35000,
    )
    assert result.critical_warning == CRITICAL_NO_VIABLE_ROUTES_WARNING
    assert all(not r.is_viable for r in result.routes)


def test_score_route_computes_mileage_breakdown():
    route, weathers = _make_route_with_weather(
        "route_1",
        [
            (0.0, 10.0, 0.0, 0.0),   # Low (0 mi)
            (25.0, 10.0, 0.0, 0.0),  # Low (25 mi)
            (25.0, 30.0, 0.0, 0.0),  # Moderate (25 mi)
            (25.0, 40.0, 0.0, 0.0),  # High (25 mi)
            (25.0, 50.0, 0.0, 0.0),  # Severe (25 mi)
        ],
        duration_minutes=120.0,
    )
    scored = score_route(route, weathers, load_weight_lbs=25000)
    assert scored.low_miles == pytest.approx(25.0)
    assert scored.moderate_miles == pytest.approx(25.0)
    assert scored.high_miles == pytest.approx(25.0)
    assert scored.severe_miles == pytest.approx(25.0)
    assert scored.no_travel_miles == pytest.approx(0.0)
    # Weighted average of (1, 2, 3, 4) with equal 25 mi segments = 2.5
    assert scored.average_risk_score == pytest.approx(2.5)
    assert scored.is_viable is True

