from django.urls import path

from .views import analyze_routes, health_check

urlpatterns = [
    path("health/", health_check, name="health-check"),
    path("routes/analyze/", analyze_routes, name="analyze-routes"),
]
