"""DRF serializers for route analysis requests."""

from __future__ import annotations

from datetime import datetime, timezone

from rest_framework import serializers

from .services.routing import DEFAULT_INTERVAL_MILES, VALID_INTERVAL_MILES


class RouteAnalyzeRequestSerializer(serializers.Serializer):
    """Validates input payload for ``POST /api/routes/analyze/``."""

    origin = serializers.CharField(max_length=255, allow_blank=False, trim_whitespace=True)
    destination = serializers.CharField(max_length=255, allow_blank=False, trim_whitespace=True)
    departure_datetime = serializers.DateTimeField(required=False)
    load_weight_lbs = serializers.FloatField()
    interval_miles = serializers.ChoiceField(
        choices=list(VALID_INTERVAL_MILES),
        default=DEFAULT_INTERVAL_MILES,
        required=False,
    )

    def validate_load_weight_lbs(self, value: float) -> float:
        if value <= 0:
            raise serializers.ValidationError("load_weight_lbs must be greater than 0.")
        return value

    def validate_departure_datetime(self, value: datetime) -> datetime:
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)

