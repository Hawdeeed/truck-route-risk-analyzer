"""Weather & load-weight risk classification, route scoring, and ranking engine."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping, Optional, Sequence

from .routing import Checkpoint, RouteAlternative
from .weather import CheckpointWeather

RISK_LOW = "Low"
RISK_MODERATE = "Moderate"
RISK_HIGH = "High"
RISK_SEVERE = "Severe"
RISK_NO_TRAVEL = "No Travel"

RISK_SCORES: dict[str, int] = {
    RISK_LOW: 1,
    RISK_MODERATE: 2,
    RISK_HIGH: 3,
    RISK_SEVERE: 4,
    RISK_NO_TRAVEL: 5,
}

CRITICAL_NO_VIABLE_ROUTES_WARNING = (
    "CRITICAL WARNING: All available routes contain No Travel weather segments. "
    "Delay departure until conditions improve."
)


@dataclass(frozen=True)
class CheckpointRiskAssessment:
    """Risk classification result for a single checkpoint."""

    risk_level: str
    risk_score: int
    reason: str
    primary_factor: str  # "wind" | "rain" | "snow" | "clear"


@dataclass
class AnalyzedCheckpoint:
    """Checkpoint combined with matched weather and risk classification."""

    checkpoint: Checkpoint
    weather: CheckpointWeather
    risk: CheckpointRiskAssessment

    def to_dict(self) -> dict[str, Any]:
        return {
            **self.checkpoint.to_dict(),
            "weather": self.weather.to_dict(),
            "risk_level": self.risk.risk_level,
            "risk_score": self.risk.risk_score,
            "reason": self.risk.reason,
            "primary_factor": self.risk.primary_factor,
        }


@dataclass
class AnalyzedRoute:
    """Scored route alternative with mileage breakdown, viability, and rank."""

    route: RouteAlternative
    analyzed_checkpoints: list[AnalyzedCheckpoint] = field(default_factory=list)
    low_miles: float = 0.0
    moderate_miles: float = 0.0
    high_miles: float = 0.0
    severe_miles: float = 0.0
    no_travel_miles: float = 0.0
    average_risk_score: float = 1.0
    total_duration_minutes: float = 0.0
    is_viable: bool = True
    rank: int = 1
    dominant_hazard: str = "weather"

    @property
    def route_id(self) -> str:
        return self.route.route_id

    def to_dict(self) -> dict[str, Any]:
        return {
            "route_id": self.route.route_id,
            "rank": self.rank,
            "provider": self.route.provider,
            "is_viable": self.is_viable,
            "geometry": self.route.geometry,
            "encoded_polyline": self.route.encoded_polyline,
            "total_distance_miles": round(self.route.total_distance_miles, 2),
            "total_duration_seconds": round(self.route.total_duration_seconds, 1),
            "total_duration_minutes": round(self.total_duration_minutes, 1),
            "risk_summary": {
                "low_miles": round(self.low_miles, 2),
                "moderate_miles": round(self.moderate_miles, 2),
                "high_miles": round(self.high_miles, 2),
                "severe_miles": round(self.severe_miles, 2),
                "no_travel_miles": round(self.no_travel_miles, 2),
                "average_risk_score": round(self.average_risk_score, 2),
            },
            "segments": [seg.to_dict() for seg in self.route.segments],
            "checkpoints": [cp.to_dict() for cp in self.analyzed_checkpoints],
        }


@dataclass
class RouteAnalysisResult:
    """Full ranked multi-route analysis result."""

    routes: list[AnalyzedRoute]
    recommended_route_id: Optional[str]
    recommendation_reason: str
    critical_warning: Optional[str] = None


def _classify_wind(wind_mph: float, load_weight_lbs: float) -> tuple[str, str]:
    """Classify wind risk with load-weight escalation overrides."""
    w_fmt = f"{wind_mph:.0f}" if wind_mph.is_integer() else f"{wind_mph:.1f}"

    if wind_mph >= 55.0:
        return (
            RISK_NO_TRAVEL,
            f"Extreme wind ({w_fmt} mph) exceeds 55 mph safety limit (No Travel)",
        )
    if wind_mph >= 45.0:
        if load_weight_lbs > 30000.0:
            return (
                RISK_NO_TRAVEL,
                f"Severe wind ({w_fmt} mph) escalated to No Travel due to load > 30,000 lbs",
            )
        return (RISK_SEVERE, f"Severe wind ({w_fmt} mph)")
    if wind_mph >= 35.0:
        if load_weight_lbs > 40000.0:
            return (
                RISK_SEVERE,
                f"High wind ({w_fmt} mph) escalated to Severe due to load > 40,000 lbs",
            )
        return (RISK_HIGH, f"High wind ({w_fmt} mph)")
    if wind_mph >= 25.0:
        return (RISK_MODERATE, f"Moderate wind ({w_fmt} mph)")
    return (RISK_LOW, "Clear conditions (Low risk)")


def _classify_rain(rain_in_hr: float) -> tuple[str, str]:
    r_fmt = f"{rain_in_hr:.2f}"
    if rain_in_hr > 1.00:
        return (RISK_NO_TRAVEL, f"Torrential rain ({r_fmt} in/hr) exceeds 1.00 in/hr limit (No Travel)")
    if rain_in_hr >= 0.50:
        return (RISK_SEVERE, f"Severe rain ({r_fmt} in/hr)")
    if rain_in_hr >= 0.25:
        return (RISK_HIGH, f"Heavy rain ({r_fmt} in/hr)")
    if rain_in_hr >= 0.10:
        return (RISK_MODERATE, f"Moderate rain ({r_fmt} in/hr)")
    return (RISK_LOW, "Clear conditions (Low risk)")


def _classify_snow(snow_in_hr: float) -> tuple[str, str]:
    s_fmt = f"{snow_in_hr:.2f}"
    if snow_in_hr > 3.0:
        return (RISK_NO_TRAVEL, f"Blizzard snowfall ({s_fmt} in/hr) exceeds 3.0 in/hr limit (No Travel)")
    if snow_in_hr >= 2.0:
        return (RISK_SEVERE, f"Severe snowfall ({s_fmt} in/hr)")
    if snow_in_hr >= 1.0:
        return (RISK_HIGH, f"Heavy snowfall ({s_fmt} in/hr)")
    if snow_in_hr >= 0.5:
        return (RISK_MODERATE, f"Moderate snowfall ({s_fmt} in/hr)")
    return (RISK_LOW, "Clear conditions (Low risk)")


def classify_checkpoint_risk(
    wind_speed_10m: float,
    rain: float,
    snowfall: float,
    load_weight_lbs: float,
) -> CheckpointRiskAssessment:
    """Classify a single checkpoint into Low, Moderate, High, Severe, or No Travel.

    Takes the highest severity across Wind (including load-weight overrides),
    Rain, and Snowfall, and returns the risk level, numeric score, triggering
    reason, and primary factor.
    """
    wind_level, wind_reason = _classify_wind(float(wind_speed_10m), float(load_weight_lbs))
    rain_level, rain_reason = _classify_rain(float(rain))
    snow_level, snow_reason = _classify_snow(float(snowfall))

    candidates = [
        ("wind", RISK_SCORES[wind_level], wind_level, wind_reason),
        ("snow", RISK_SCORES[snow_level], snow_level, snow_reason),
        ("rain", RISK_SCORES[rain_level], rain_level, rain_reason),
    ]
    max_score = max(c[1] for c in candidates)

    if max_score == RISK_SCORES[RISK_LOW]:
        return CheckpointRiskAssessment(
            risk_level=RISK_LOW,
            risk_score=RISK_SCORES[RISK_LOW],
            reason="Clear conditions (Low risk)",
            primary_factor="clear",
        )

    top_factors = [c for c in candidates if c[1] == max_score]
    primary_factor = top_factors[0][0]
    risk_level = top_factors[0][2]
    reason = "; ".join(c[3] for c in top_factors)

    return CheckpointRiskAssessment(
        risk_level=risk_level,
        risk_score=max_score,
        reason=reason,
        primary_factor=primary_factor,
    )


def score_route(
    route: RouteAlternative,
    weather_list: Sequence[CheckpointWeather],
    *,
    load_weight_lbs: float,
) -> AnalyzedRoute:
    """Evaluate all checkpoints along a route and compute risk mileage & score metrics."""
    if len(route.checkpoints) != len(weather_list):
        raise ValueError(
            f"Checkpoint count ({len(route.checkpoints)}) does not match weather count "
            f"({len(weather_list)}) for {route.route_id}."
        )

    analyzed_checkpoints: list[AnalyzedCheckpoint] = []
    tier_miles: dict[str, float] = {
        RISK_LOW: 0.0,
        RISK_MODERATE: 0.0,
        RISK_HIGH: 0.0,
        RISK_SEVERE: 0.0,
        RISK_NO_TRAVEL: 0.0,
    }
    hazard_miles: dict[str, float] = {"wind": 0.0, "rain": 0.0, "snow": 0.0}
    weighted_score_sum = 0.0
    total_segment_miles = 0.0

    for cp, weather in zip(route.checkpoints, weather_list):
        assessment = classify_checkpoint_risk(
            wind_speed_10m=weather.wind_speed_10m,
            rain=weather.rain,
            snowfall=weather.snowfall,
            load_weight_lbs=load_weight_lbs,
        )
        analyzed_checkpoints.append(
            AnalyzedCheckpoint(checkpoint=cp, weather=weather, risk=assessment)
        )

        seg_miles = max(0.0, float(cp.segment_distance_miles))
        tier_miles[assessment.risk_level] += seg_miles
        weighted_score_sum += assessment.risk_score * seg_miles
        total_segment_miles += seg_miles

        if assessment.primary_factor in hazard_miles and assessment.risk_score >= RISK_SCORES[RISK_HIGH]:
            hazard_miles[assessment.primary_factor] += seg_miles

    if total_segment_miles > 0:
        avg_score = weighted_score_sum / total_segment_miles
    elif analyzed_checkpoints:
        avg_score = sum(ac.risk.risk_score for ac in analyzed_checkpoints) / len(analyzed_checkpoints)
    else:
        avg_score = float(RISK_SCORES[RISK_LOW])

    dominant_hazard = "weather"
    if any(m > 0 for m in hazard_miles.values()):
        dominant_hazard = max(hazard_miles, key=lambda k: hazard_miles[k])

    no_travel_miles = tier_miles[RISK_NO_TRAVEL]
    return AnalyzedRoute(
        route=route,
        analyzed_checkpoints=analyzed_checkpoints,
        low_miles=tier_miles[RISK_LOW],
        moderate_miles=tier_miles[RISK_MODERATE],
        high_miles=tier_miles[RISK_HIGH],
        severe_miles=tier_miles[RISK_SEVERE],
        no_travel_miles=no_travel_miles,
        average_risk_score=avg_score,
        total_duration_minutes=route.total_duration_seconds / 60.0,
        is_viable=(no_travel_miles == 0.0),
        dominant_hazard=dominant_hazard,
    )


def _ranking_key(analyzed: AnalyzedRoute) -> tuple[int, float, float, float, float]:
    """Strict 5-tier route ranking key (lower is better)."""
    return (
        0 if analyzed.is_viable else 1,
        round(analyzed.severe_miles, 4),
        round(analyzed.high_miles, 4),
        round(analyzed.average_risk_score, 4),
        round(analyzed.total_duration_minutes, 2),
    )


def _route_label(route_id: str) -> str:
    if route_id.startswith("route_"):
        return f"Route {route_id.split('_', 1)[1]}"
    return route_id


def _format_duration_delta(winner_mins: float, runner_up_mins: float) -> str:
    delta = round(winner_mins - runner_up_mins)
    if delta > 0:
        unit = "min" if delta == 1 else "mins"
        return f"adding only {delta} {unit}"
    if delta < 0:
        saved = abs(delta)
        unit = "min" if saved == 1 else "mins"
        return f"saving {saved} {unit}"
    return "with the same travel time"


def _build_recommendation_reason(ranked_routes: Sequence[AnalyzedRoute]) -> str:
    if not ranked_routes:
        return "No routes available to evaluate."

    winner = ranked_routes[0]
    if len(ranked_routes) == 1:
        if not winner.is_viable:
            return (
                f"Only available route ({_route_label(winner.route_id)}) is non-viable with "
                f"{winner.no_travel_miles:.1f} No Travel miles."
            )
        return (
            f"Recommended: Only available route with {winner.severe_miles:.1f} Severe miles "
            f"and {winner.high_miles:.1f} High-risk miles "
            f"({winner.total_duration_minutes:.0f} mins)."
        )

    runner_up = ranked_routes[1]
    runner_label = _route_label(runner_up.route_id)
    time_phrase = _format_duration_delta(
        winner.total_duration_minutes, runner_up.total_duration_minutes
    )
    hazard_word = (
        runner_up.dominant_hazard
        if runner_up.dominant_hazard != "weather"
        else winner.dominant_hazard
    )
    hazard_label = f"{hazard_word} " if hazard_word != "weather" else ""

    if winner.is_viable and not runner_up.is_viable:
        return (
            f"Recommended: Viable route avoiding {runner_up.no_travel_miles:.1f} No Travel miles "
            f"on {runner_label}, {time_phrase}."
        )

    if not winner.is_viable and not runner_up.is_viable:
        return (
            f"Least hazardous option (non-viable): {winner.severe_miles:.1f} Severe miles and "
            f"{winner.no_travel_miles:.1f} No Travel miles vs {runner_label}, {time_phrase}."
        )

    severe_diff = round(runner_up.severe_miles - winner.severe_miles, 1)
    high_diff = round(runner_up.high_miles - winner.high_miles, 1)

    parts: list[str] = []
    if severe_diff > 0:
        if winner.severe_miles == 0:
            parts.append("0 Severe miles")
        else:
            parts.append(f"{severe_diff:.1f} fewer Severe miles")
    elif winner.severe_miles == 0 and high_diff > 0:
        parts.append("0 Severe miles")

    if high_diff > 0:
        parts.append(f"{high_diff:.1f} fewer High-risk {hazard_label}miles")

    if parts:
        comparison = " and ".join(parts)
        return f"Recommended: {comparison} than {runner_label}, {time_phrase}."

    score_diff = round(runner_up.average_risk_score - winner.average_risk_score, 2)
    if score_diff > 0:
        return (
            f"Recommended: Lower average risk score ({winner.average_risk_score:.2f} vs "
            f"{runner_up.average_risk_score:.2f}) than {runner_label}, {time_phrase}."
        )

    return (
        f"Recommended: Equal weather risk to {runner_label} ({winner.severe_miles:.1f} Severe miles), "
        f"{time_phrase}."
    )


def analyze_and_rank_routes(
    routes: Sequence[RouteAlternative],
    weather_by_route: Mapping[str, Sequence[CheckpointWeather]],
    *,
    load_weight_lbs: float,
) -> RouteAnalysisResult:
    """Score, rank, and recommend the safest viable route across all alternatives."""
    if not routes:
        return RouteAnalysisResult(
            routes=[],
            recommended_route_id=None,
            recommendation_reason="No routes available to evaluate.",
            critical_warning=None,
        )

    analyzed = [
        score_route(
            route,
            weather_by_route.get(route.route_id, []),
            load_weight_lbs=load_weight_lbs,
        )
        for route in routes
    ]

    ranked = sorted(analyzed, key=_ranking_key)
    for idx, item in enumerate(ranked, start=1):
        item.rank = idx

    any_viable = any(item.is_viable for item in ranked)
    critical_warning = None if any_viable else CRITICAL_NO_VIABLE_ROUTES_WARNING

    return RouteAnalysisResult(
        routes=ranked,
        recommended_route_id=ranked[0].route_id,
        recommendation_reason=_build_recommendation_reason(ranked),
        critical_warning=critical_warning,
    )
