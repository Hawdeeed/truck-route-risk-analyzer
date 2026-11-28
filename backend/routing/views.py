from datetime import datetime, timezone

from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .serializers import RouteAnalyzeRequestSerializer
from .services.geocoding import (
    AddressNotFoundError,
    GeocodingError,
    geocode_origin_destination,
)
from .services.risk_engine import analyze_and_rank_routes
from .services.routing import RoutingError, fetch_routes
from .services.weather import (
    WeatherError,
    fetch_corridor_weather_heatmap,
    fetch_weather_for_routes,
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
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except GeocodingError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

    try:
        routes = fetch_routes(
            origin_coords,
            dest_coords,
            departure_datetime=departure_dt,
            interval_miles=interval_miles,
        )
    except RoutingError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

    try:
        weather_by_route = fetch_weather_for_routes(routes)
        corridor_heatmap = fetch_corridor_weather_heatmap(
            routes,
            departure_datetime=departure_dt,
        )
    except WeatherError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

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
