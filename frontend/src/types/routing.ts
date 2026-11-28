/**
 * TypeScript contracts mirroring Django REST Framework `POST /api/routes/analyze/`.
 */

export type SamplingIntervalMiles = 10 | 25 | 50;

export type RiskLevel = "Low" | "Moderate" | "High" | "Severe" | "No Travel";

export type PrimaryHazardFactor = "wind" | "rain" | "snow" | "clear";

export interface RouteAnalyzeRequest {
  origin: string;
  destination: string;
  departure_datetime?: string;
  load_weight_lbs: number;
  interval_miles?: SamplingIntervalMiles;
}

export interface GeocodedPoint {
  query: string;
  lat: number;
  lon: number;
}

export interface GeoJSONLineString {
  type: "LineString";
  /** Array of `[lon, lat]` coordinate pairs. */
  coordinates: [number, number][];
}

export interface RouteSegment {
  distance_miles: number;
  duration_seconds: number;
  start_index: number | null;
  end_index: number | null;
  name: string;
}

export interface CheckpointWeather {
  forecast_time: string;
  /** Wind speed at 10m in mph. */
  wind_speed_10m: number;
  /** Rain rate in inch/hr. */
  rain: number;
  /** Snowfall rate in inch/hr. */
  snowfall: number;
}

export interface AnalyzedCheckpoint {
  index: number;
  lat: number;
  lon: number;
  cumulative_distance_miles: number;
  segment_distance_miles: number;
  cumulative_duration_seconds: number;
  eta: string;
  weather: CheckpointWeather;
  risk_level: RiskLevel;
  risk_score: number;
  reason: string;
  primary_factor: PrimaryHazardFactor;
}

export interface RouteRiskSummary {
  low_miles: number;
  moderate_miles: number;
  high_miles: number;
  severe_miles: number;
  no_travel_miles: number;
  average_risk_score: number;
}

export interface AnalyzedRoute {
  route_id: string;
  rank: number;
  provider: "ors" | "osrm" | string;
  is_viable: boolean;
  geometry: GeoJSONLineString;
  encoded_polyline: string;
  total_distance_miles: number;
  total_duration_seconds: number;
  total_duration_minutes: number;
  risk_summary: RouteRiskSummary;
  segments: RouteSegment[];
  checkpoints: AnalyzedCheckpoint[];
}

export interface CorridorBoundingBox {
  min_lat: number;
  min_lon: number;
  max_lat: number;
  max_lon: number;
}

export interface HeatmapHourlySample {
  time: string;
  wind_speed_10m: number;
  rain: number;
  snowfall: number;
}

export interface HeatmapGridPoint {
  lat: number;
  lon: number;
  hourly: HeatmapHourlySample[];
}

export interface CorridorHeatmap {
  bbox: CorridorBoundingBox;
  hours: string[];
  grid_points: HeatmapGridPoint[];
}

export interface RouteAnalyzeResponse {
  origin: GeocodedPoint;
  destination: GeocodedPoint;
  departure_datetime: string;
  load_weight_lbs: number;
  interval_miles: SamplingIntervalMiles;
  recommended_route_id: string | null;
  recommendation_reason: string;
  critical_warning: string | null;
  routes: AnalyzedRoute[];
  corridor_heatmap: CorridorHeatmap;
}

