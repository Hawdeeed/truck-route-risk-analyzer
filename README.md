# RouteGuard Dispatch — Weather-Aware Truck Route Risk Analyzer

[![CI](https://github.com/Hawdeeed/truck-route-risk-analyzer/actions/workflows/ci.yml/badge.svg)](https://github.com/Hawdeeed/truck-route-risk-analyzer/actions/workflows/ci.yml)

A full-stack logistics dispatch application that evaluates up to **3 alternative highway routes** between an origin and destination against **ETA-matched hourly weather forecasts** (`wind_speed_10m`, `rain`, `snowfall`) and **truck load-weight safety overrides**, recommending the safest viable corridor and visualizing a **0–48 hour corridor weather heatmap** on an interactive WebGL map.

---

## Live Deployment Links

| Service | URL |
|---|---|
| **Frontend Dispatch Dashboard** | https://truck-route-risk-analyzer.vercel.app |
| **Backend REST API Base** | https://truck-route-risk-analyzer.onrender.com |
| **Backend Health Check** | https://truck-route-risk-analyzer.onrender.com/api/health/ |

---

## Architecture Overview

```mermaid
flowchart LR
    UI["React + TypeScript<br/>Dispatch Dashboard<br/>(MapLibre GL + 0-48h Heatmap)"]
    API["Django REST Framework<br/>POST /api/routes/analyze/"]
    CACHE[("Django LocMemCache<br/>15-min TTL (900s)")]
    GEO["Geocoding Service<br/>(Nominatim)"]
    ROUTE["Routing & Polyline Sampler<br/>(ORS HGV / OSRM Fallback)<br/>10 / 25 / 50 mi Checkpoints + ETA"]
    WEATHER["Weather Service<br/>(Open-Meteo Batched Grid)<br/>Checkpoint Forecasts + 0-48h Heatmap"]
    RISK["Risk & Ranking Engine<br/>Weather Thresholds + Load Overrides<br/>5-Tier Tie-Breaker"]

    UI -->|"JSON Request"| API
    API --> GEO
    API --> ROUTE
    API --> WEATHER
    GEO <--> CACHE
    ROUTE <--> CACHE
    WEATHER <--> CACHE
    GEO --> ROUTE
    ROUTE --> WEATHER
    WEATHER --> RISK
    RISK -->|"Ranked Routes + Checkpoints + Heatmap"| UI
```

### Request Lifecycle
1. **Dispatch Form (`frontend/`)** sends `{ origin, destination, departure_datetime, load_weight_lbs, interval_miles }` to `POST /api/routes/analyze/`.
2. **Geocoding (`routing/services/geocoding.py`)** resolves addresses sequentially via OpenStreetMap Nominatim with a custom `User-Agent`, shared `requests.Session`, and 15-minute `LocMemCache`.
3. **Multi-Route Fetching & Spatial Sampling (`routing/services/routing.py`)** fetches up to 3 distinct route alternatives via OpenRouteService (`driving-hgv`) when `ORS_API_KEY` is configured or falls back to public OSRM (`alternatives=3`), caches raw routes before sampling, and interpolates exact `(lat, lon)`, cumulative distance, segment distance, and UTC `eta` every `10`, `25`, or `50` miles.
4. **Batched Weather Forecasting (`routing/services/weather.py`)** rounds coordinates to `0.1°` (1-decimal) meteorological grid cells, deduplicates across all routes, batch-queries Open-Meteo for `wind_speed_10m` (mph), `rain` (in/hr), and `snowfall` (in/hr), matches the forecast hour closest to each checkpoint's `eta`, and fetches a padded `4×4` corridor grid for the 0–48h heatmap (with automatic `429` retry and graceful degradation).
5. **Risk Engine (`routing/services/risk_engine.py`)** classifies each checkpoint, applies heavy-load wind overrides, scores mileage per risk tier, ranks routes using a strict 5-tier priority hierarchy, and returns a plain-English `recommendation_reason` (plus `critical_warning` if all routes fail viability).

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Backend** | Python 3.10+, Django 5.2, Django REST Framework, `django-cors-headers`, `requests`, `polyline`, `python-dotenv`, Gunicorn, WhiteNoise |
| **Frontend** | React 19, TypeScript 5.7, Vite 6, Tailwind CSS v4, `lucide-react` |
| **Mapping & Visualization** | MapLibre GL JS (WebGL multi-route polylines, severity-coded checkpoint popovers, 60fps 0–48h weather heatmap), Esri World Dark Gray basemap |
| **External APIs** | OpenStreetMap Nominatim (geocoding), Photon by Komoot (city autocomplete), OpenRouteService / public OSRM (routing), Open-Meteo Hourly Forecast API (weather) |
| **Testing** | `pytest`, `pytest-django`, DRF `APIClient` (93 unit, service, and end-to-end integration tests — zero live network calls) |
| **Containerization** | Docker, Docker Compose |

---

## Risk & Load-Weight Classification Matrix

Every checkpoint is classified into **Low (1)**, **Moderate (2)**, **High (3)**, **Severe (4)**, or **No Travel (5)** by taking the **highest severity** across Wind, Rain, Snowfall, and Load Weight Overrides.

### Weather Thresholds

| Hazard | Low (1) | Moderate (2) | High (3) | Severe (4) | No Travel (5) |
|---|---|---|---|---|---|
| **Wind Speed (`mph`)** | `< 25` | `25 – 34` | `35 – 44` | `45 – 54` | `>= 55` |
| **Rain (`in/hr`)** | `< 0.10` | `0.10 – 0.24` | `0.25 – 0.49` | `0.50 – 1.00` | `> 1.00` |
| **Snowfall (`in/hr`)** | `< 0.50` | `0.50 – 0.99` | `1.00 – 1.99` | `2.00 – 3.00` | `> 3.00` |

### Load Weight Override Rules (`load_weight_lbs`)

| Condition | Resulting Risk Tier | Explanation |
|---|---|---|
| Wind `>= 55 mph` (any load) | **No Travel** | Exceeds universal 55 mph truck safety limit |
| Wind `45 – 54 mph` **AND** `load_weight_lbs > 30,000` | **No Travel** | Severe wind escalated to No Travel for medium/heavy loads |
| Wind `35 – 44 mph` **AND** `load_weight_lbs > 40,000` | **Severe** | High wind escalated to Severe for heavy loads (>40,000 lbs) |

---

## Route Recommendation Tie-Breaker Logic

Routes are flagged `is_viable = False` if `no_travel_miles > 0`. If all available routes fail viability, the API returns a top-level `critical_warning` advising dispatchers to delay departure.

Routes are ranked and `recommended_route_id` is selected strictly in this **5-tier priority order**:

1. **Viability**: Viable routes (`no_travel_miles == 0`) always outrank non-viable routes.
2. **Fewest `severe_miles`**: Lower mileage spent in Severe conditions wins.
3. **Fewest `high_miles`**: Lower mileage spent in High-risk conditions wins.
4. **Lowest `average_risk_score`**: Lower distance-weighted average score (`1.0` to `5.0`) wins.
5. **Shortest `total_duration_minutes`**: Fastest route breaks any remaining tie.

---

## API Endpoints

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health/` | Health check returning `{"status": "ok"}` |
| `POST` | `/api/routes/analyze/` | Full corridor geocoding, multi-route sampling, weather fetch, risk scoring, ranking, and 0–48h heatmap grid |

### Structured Error Codes (`POST /api/routes/analyze/`)
- **`400 Bad Request`**: Serializer validation error or unresolved location (`error_code: "address_not_found"`).
- **`422 Unprocessable Entity`**: Unreachable or transoceanic route (`error_code: "unreachable_route"`).
- **`429 Too Many Requests`**: Upstream weather provider rate limit (`error_code: "weather_rate_limited"`).
- **`504 Gateway Timeout`**: Upstream Nominatim, ORS/OSRM, or Open-Meteo timeout (`*_timeout`).
- **`502 Bad Gateway`**: Upstream provider error (`*_error`).

---

## Local Setup Instructions

### Option 1: One-Command Docker Compose (Recommended)

```bash
docker compose up --build
```

- **Frontend**: http://localhost:5173
- **Backend API**: http://localhost:8000
- **Health Check**: http://localhost:8000/api/health/

---

### Option 2: Manual Local Setup

#### 1. Backend (Django + DRF)
```bash
cd backend
python -m venv venv

# Windows (PowerShell)
.\venv\Scripts\Activate.ps1
# macOS / Linux
source venv/bin/activate

pip install -r requirements.txt
python manage.py runserver
```
The backend will start at **http://127.0.0.1:8000**.

#### 2. Run Backend Test Suite (`pytest`)
```bash
cd backend
pytest -v
```
Runs all **93 unit, service, and API integration tests** offline (all external HTTP calls are mocked).

#### 3. Frontend (Vite + React + TypeScript)
```bash
cd frontend
npm install
npm run dev
```
The frontend will start at **http://localhost:5173**.

To verify TypeScript and build the production bundle:
```bash
cd frontend
npm run typecheck
npm run build
```

---

## Environment Variables

### Backend (`backend/.env` — see `backend/.env.example`)

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `DJANGO_SECRET_KEY` | Prod only | `django-insecure-...` | Django cryptographic signing key |
| `DJANGO_DEBUG` | No | `True` | Enables debug mode (`False` in production) |
| `DJANGO_ALLOWED_HOSTS` | Prod only | `localhost,127.0.0.1` | Comma-separated allowed hostnames |
| `CORS_ALLOWED_ORIGINS` | Prod only | `http://localhost:3000,...,http://127.0.0.1:5173` | Comma-separated allowed frontend origins |
| `CSRF_TRUSTED_ORIGINS` | Prod only | `http://localhost:3000,...,http://127.0.0.1:5173` | Comma-separated trusted CSRF origins |
| `CACHE_TTL_SECONDS` | No | `900` | `LocMemCache` TTL in seconds (15 minutes) |
| `ORS_API_KEY` | No | `""` *(empty)* | OpenRouteService key for `driving-hgv` routing; automatically falls back to public OSRM if omitted |

### Frontend (`frontend/.env` — see `frontend/.env.example`)

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `VITE_API_BASE_URL` | No | `http://127.0.0.1:8000` | Base URL of the Django REST API |

