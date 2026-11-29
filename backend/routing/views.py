from datetime import datetime, timezone

from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .serializers import RouteAnalyzeRequestSerializer
from .services.geocoding import (
    AddressNotFoundError,
    GeocodingError,
    GeocodingTimeoutError,
    geocode_origin_destination,
)
from .services.risk_engine import analyze_and_rank_routes
from .services.routing import (
    RoutingError,
    RoutingTimeoutError,
    UnreachableRouteError,
    fetch_routes,
)
from .services.weather import (
    WeatherError,
    WeatherRateLimitError,
    WeatherTimeoutError,
    compute_routes_bounding_box,
    fetch_corridor_weather_heatmap,
    fetch_weather_for_routes,
)


def _error_response(error_code: str, detail: str, http_status: int) -> Response:
    return Response(
        {"error_code": error_code, "detail": detail},
        status=http_status,
    )


@api_view(["GET"])
def health_check(request):
    return Response({"status": "ok"})


@api_view(["POST"])
def analyze_routes(request):
    serializer = RouteAnalyzeRequestSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    data = serializer.validated_data

    origin_query = data["origin"]
    destination_query = data["destination"]
    departure_dt = data.get("departure_datetime") or datetime.now(timezone.utc)
    load_weight_lbs = data["load_weight_lbs"]
    interval_miles = data["interval_miles"]

    try:
        origin_coords, dest_coords = geocode_origin_destination(
            origin_query, destination_query
        )
    except AddressNotFoundError as exc:
        return _error_response(
            "address_not_found",
            str(exc),
            status.HTTP_400_BAD_REQUEST,
        )
    except GeocodingTimeoutError as exc:
        return _error_response(
            "geocoding_timeout",
            str(exc),
            status.HTTP_504_GATEWAY_TIMEOUT,
        )
    except GeocodingError as exc:
        return _error_response(
            "geocoding_error",
            str(exc),
            status.HTTP_502_BAD_GATEWAY,
        )

    try:
        routes = fetch_routes(
            origin_coords,
            dest_coords,
            departure_datetime=departure_dt,
            interval_miles=interval_miles,
        )
    except UnreachableRouteError:
        return _error_response(
            "unreachable_route",
            (
                f"Cannot calculate a truck route from '{origin_query}' to '{destination_query}'. "
                "Both locations must be connected by road on the same landmass."
            ),
            status.HTTP_422_UNPROCESSABLE_ENTITY,
        )
    except RoutingTimeoutError as exc:
        return _error_response(
            "routing_timeout",
            str(exc),
            status.HTTP_504_GATEWAY_TIMEOUT,
        )
    except RoutingError as exc:
        return _error_response(
            "routing_error",
            str(exc),
            status.HTTP_502_BAD_GATEWAY,
        )

    try:
        weather_by_route = fetch_weather_for_routes(routes)
    except WeatherRateLimitError as exc:
        return _error_response(
            "weather_rate_limited",
            str(exc),
            status.HTTP_429_TOO_MANY_REQUESTS,
        )
    except WeatherTimeoutError as exc:
        return _error_response(
            "weather_timeout",
            str(exc),
            status.HTTP_504_GATEWAY_TIMEOUT,
        )
    except WeatherError as exc:
        return _error_response(
            "weather_error",
            str(exc),
            status.HTTP_502_BAD_GATEWAY,
        )

    try:
        corridor_heatmap = fetch_corridor_weather_heatmap(
            routes,
            departure_datetime=departure_dt,
        )
    except WeatherError:
        # Degrade gracefully if heatmap grid hits rate limits after route weather succeeded
        corridor_heatmap = {
            "bbox": compute_routes_bounding_box(routes),
            "hours": [],
            "grid_points": [],
        }

    analysis = analyze_and_rank_routes(
        routes,
        weather_by_route,
        load_weight_lbs=load_weight_lbs,
    )

    return Response(
        {
            "origin": {
                "query": origin_query,
                "lat": origin_coords[0],
                "lon": origin_coords[1],
            },
            "destination": {
                "query": destination_query,
                "lat": dest_coords[0],
                "lon": dest_coords[1],
            },
            "departure_datetime": departure_dt.isoformat(),
            "load_weight_lbs": load_weight_lbs,
            "interval_miles": interval_miles,
            "recommended_route_id": analysis.recommended_route_id,
            "recommendation_reason": analysis.recommendation_reason,
            "critical_warning": analysis.critical_warning,
            "routes": [r.to_dict() for r in analysis.routes],
            "corridor_heatmap": corridor_heatmap,
        },
        status=status.HTTP_200_OK,
    )
