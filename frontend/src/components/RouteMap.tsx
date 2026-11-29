import { useEffect, useRef, useState } from "react";
import maplibregl, {
  type GeoJSONSource,
  type MapLayerMouseEvent,
  type StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { FocusedCheckpointTarget } from "../App";
import type {
  AnalyzedCheckpoint,
  AnalyzedRoute,
  CorridorHeatmap,
  RiskLevel,
  RouteAnalyzeResponse,
} from "../types/routing";
import HeatmapControls, { type HeatmapMetric } from "./HeatmapControls";
import MapLegend from "./MapLegend";

interface RouteMapProps {
  analysis: RouteAnalyzeResponse | null;
  selectedRouteId: string | null;
  focusedCheckpoint?: FocusedCheckpointTarget | null;
  onSelectRoute: (routeId: string) => void;
}

const RISK_COLORS: Record<RiskLevel, string> = {
  Low: "#10b981",
  Moderate: "#f59e0b",
  High: "#f97316",
  Severe: "#ef4444",
  "No Travel": "#7f1d1d",
};

const RISK_BADGE_STYLES: Record<RiskLevel, { bg: string; border: string; text: string }> = {
  Low: { bg: "rgba(16,185,129,0.16)", border: "rgba(16,185,129,0.45)", text: "#6ee7b7" },
  Moderate: { bg: "rgba(245,158,11,0.16)", border: "rgba(245,158,11,0.45)", text: "#fcd34d" },
  High: { bg: "rgba(249,115,22,0.16)", border: "rgba(249,115,22,0.45)", text: "#fdba74" },
  Severe: { bg: "rgba(239,68,68,0.18)", border: "rgba(239,68,68,0.5)", text: "#fca5a5" },
  "No Travel": { bg: "rgba(127,29,29,0.75)", border: "rgba(253,164,175,0.65)", text: "#ffe4e6" },
};

const DARK_BASEMAP_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    "esri-dark-base": {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 16,
      attribution: "Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ",
    },
    "esri-dark-reference": {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 16,
    },
  },
  layers: [
    {
      id: "esri-dark-base-layer",
      type: "raster",
      source: "esri-dark-base",
      minzoom: 0,
      maxzoom: 20,
    },
    {
      id: "esri-dark-reference-layer",
      type: "raster",
      source: "esri-dark-reference",
      minzoom: 0,
      maxzoom: 20,
    },
  ],
};

const EMPTY_FEATURE_COLLECTION: GeoJSON.FeatureCollection = {
  type: "FeatureCollection",
  features: [],
};

const HEATMAP_SOURCE = "weather-heatmap-source";
const HEATMAP_LAYER = "weather-heatmap-layer";

const ALT_ROUTES_SOURCE = "alt-routes-source";
const ALT_ROUTES_HIT_LAYER = "alt-routes-hit-layer";
const ALT_ROUTES_LINE_LAYER = "alt-routes-line-layer";

const ACTIVE_ROUTE_SOURCE = "active-route-source";
const ACTIVE_ROUTE_CASING_LAYER = "active-route-casing-layer";
const ACTIVE_ROUTE_LINE_LAYER = "active-route-line-layer";

const CHECKPOINTS_SOURCE = "checkpoints-source";
const CHECKPOINTS_NOTRAVEL_RING_LAYER = "checkpoints-notravel-ring-layer";
const CHECKPOINTS_CIRCLE_LAYER = "checkpoints-circle-layer";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatEta(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function squaredDist(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dLon = lon2 - lon1;
  const dLat = lat2 - lat1;
  return dLon * dLon + dLat * dLat;
}

function computeHeatmapIntensity(
  windMph: number,
  rainInHr: number,
  snowInHr: number,
  metric: HeatmapMetric,
): number {
  const windNorm = Math.min(1, Math.max(0, windMph / 60));
  const rainNorm = Math.min(1, Math.max(0, rainInHr / 1.0));
  const snowNorm = Math.min(1, Math.max(0, snowInHr / 3.0));
  const precipNorm = Math.min(1, rainNorm + snowNorm);

  if (metric === "wind") return windNorm;
  if (metric === "precip") return precipNorm;

  // Combined weighted severity across wind, rain, and snow
  const weighted = 0.5 * windNorm + 0.3 * rainNorm + 0.35 * snowNorm;
  return Math.min(1, Math.max(windNorm, precipNorm, weighted));
}

function buildHeatmapGeoJSON(
  heatmap: CorridorHeatmap | undefined,
  hourIndex: number,
  metric: HeatmapMetric,
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  if (!heatmap || !heatmap.grid_points.length) {
    return { type: "FeatureCollection", features: [] };
  }

  const features: GeoJSON.Feature<GeoJSON.Point>[] = [];

  for (const pt of heatmap.grid_points) {
    if (!pt.hourly.length) continue;
    const sample = pt.hourly[Math.min(hourIndex, pt.hourly.length - 1)];
    if (!sample) continue;

    const intensity = computeHeatmapIntensity(
      sample.wind_speed_10m,
      sample.rain,
      sample.snowfall,
      metric,
    );

    if (intensity <= 0.01) continue;

    features.push({
      type: "Feature",
      properties: {
        intensity,
        wind_speed_10m: sample.wind_speed_10m,
        rain: sample.rain,
        snowfall: sample.snowfall,
      },
      geometry: {
        type: "Point",
        coordinates: [pt.lon, pt.lat],
      },
    });
  }

  return { type: "FeatureCollection", features };
}

/**
 * Split the active route's full GeoJSON polyline into risk-colored LineString
 * segments aligned with each checkpoint's `risk_level`.
 */
function buildActiveRouteSegmentsGeoJSON(
  route: AnalyzedRoute,
): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const coords = route.geometry.coordinates;
  const checkpoints = route.checkpoints;

  if (coords.length < 2 || checkpoints.length === 0) {
    return { type: "FeatureCollection", features: [] };
  }

  if (checkpoints.length === 1) {
    const level = checkpoints[0].risk_level;
    return {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {
            route_id: route.route_id,
            risk_level: level,
            color: RISK_COLORS[level],
          },
          geometry: { type: "LineString", coordinates: coords },
        },
      ],
    };
  }

  const vertexIndices: number[] = [];
  let searchStart = 0;

  for (let c = 0; c < checkpoints.length; c++) {
    const cp = checkpoints[c];
    if (c === 0) {
      vertexIndices.push(0);
      continue;
    }
    if (c === checkpoints.length - 1) {
      vertexIndices.push(coords.length - 1);
      continue;
    }

    let bestIdx = searchStart;
    let bestDist = Infinity;
    for (let v = searchStart; v < coords.length; v++) {
      const d = squaredDist(coords[v][0], coords[v][1], cp.lon, cp.lat);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = v;
      }
    }
    vertexIndices.push(bestIdx);
    searchStart = bestIdx;
  }

  const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
  for (let i = 1; i < checkpoints.length; i++) {
    const prevCp = checkpoints[i - 1];
    const currCp = checkpoints[i];
    const startIdx = vertexIndices[i - 1];
    const endIdx = vertexIndices[i];

    const segmentCoords: [number, number][] = [
      [prevCp.lon, prevCp.lat],
      ...coords.slice(startIdx + 1, endIdx),
      [currCp.lon, currCp.lat],
    ];

    features.push({
      type: "Feature",
      properties: {
        route_id: route.route_id,
        checkpoint_index: currCp.index,
        risk_level: currCp.risk_level,
        color: RISK_COLORS[currCp.risk_level],
      },
      geometry: {
        type: "LineString",
        coordinates: segmentCoords,
      },
    });
  }

  return { type: "FeatureCollection", features };
}

function buildAlternativeRoutesGeoJSON(
  routes: AnalyzedRoute[],
  selectedRouteId: string | null,
): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  return {
    type: "FeatureCollection",
    features: routes
      .filter((r) => r.route_id !== selectedRouteId)
      .map((route) => ({
        type: "Feature",
        properties: {
          route_id: route.route_id,
          rank: route.rank,
        },
        geometry: route.geometry,
      })),
  };
}

function buildCheckpointsGeoJSON(
  checkpoints: AnalyzedCheckpoint[],
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  return {
    type: "FeatureCollection",
    features: checkpoints.map((cp) => {
      const lowerReason = cp.reason.toLowerCase();
      const hasLoadOverride =
        lowerReason.includes("escalated") || lowerReason.includes("lbs");

      return {
        type: "Feature",
        properties: {
          index: cp.index,
          cumulative_distance_miles: cp.cumulative_distance_miles,
          eta: cp.eta,
          wind_speed_10m: cp.weather.wind_speed_10m,
          rain: cp.weather.rain,
          snowfall: cp.weather.snowfall,
          risk_level: cp.risk_level,
          risk_score: cp.risk_score,
          reason: cp.reason,
          color: RISK_COLORS[cp.risk_level],
          is_no_travel: cp.risk_level === "No Travel",
          has_load_override: hasLoadOverride,
        },
        geometry: {
          type: "Point",
          coordinates: [cp.lon, cp.lat],
        },
      };
    }),
  };
}

function buildCheckpointPopupHtml(props: Record<string, unknown>): string {
  const mile = Number(props.cumulative_distance_miles ?? 0).toFixed(1);
  const etaStr = formatEta(String(props.eta ?? ""));
  const wind = Number(props.wind_speed_10m ?? 0).toFixed(1);
  const rain = Number(props.rain ?? 0).toFixed(2);
  const snow = Number(props.snowfall ?? 0).toFixed(2);
  const riskLevel = String(props.risk_level ?? "Low") as RiskLevel;
  const reason = escapeHtml(String(props.reason ?? ""));
  const hasLoadOverride = Boolean(props.has_load_override);
  const badge = RISK_BADGE_STYLES[riskLevel] ?? RISK_BADGE_STYLES.Low;

  const overrideBanner = hasLoadOverride
    ? `<div style="margin-top:8px;padding:5px 8px;border-radius:4px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);color:#fcd34d;font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:10px;font-weight:500;letter-spacing:0.04em;text-transform:uppercase;">
         Load Weight Override Active
       </div>`
    : "";

  return `
    <div style="min-width:236px;max-width:284px;padding:11px 13px;font-family:'IBM Plex Sans',ui-sans-serif,system-ui,sans-serif;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-right:16px;">
        <span style="font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:12px;font-weight:500;color:#fafafa;">
          Mile ${mile}
        </span>
        <span style="font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:10px;font-weight:500;padding:2px 6px;border-radius:4px;background:${badge.bg};border:1px solid ${badge.border};color:${badge.text};">
          ${escapeHtml(riskLevel)}
        </span>
      </div>
      <div style="margin-top:3px;font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:11px;color:#71717a;">
        ETA <span style="color:#d4d4d8;">${escapeHtml(etaStr)}</span>
      </div>

      <div style="margin-top:9px;display:grid;grid-template-columns:repeat(3,1fr);gap:1px;background:#27272a;border:1px solid #27272a;border-radius:4px;overflow:hidden;text-align:center;">
        <div style="background:#18181b;padding:6px 4px;">
          <div style="font-size:9px;text-transform:uppercase;letter-spacing:0.06em;color:#71717a;">Wind</div>
          <div style="margin-top:2px;font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:11px;font-weight:500;color:#fafafa;">${wind}<span style="color:#71717a;font-weight:400;"> mph</span></div>
        </div>
        <div style="background:#18181b;padding:6px 4px;">
          <div style="font-size:9px;text-transform:uppercase;letter-spacing:0.06em;color:#71717a;">Rain</div>
          <div style="margin-top:2px;font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:11px;font-weight:500;color:#fafafa;">${rain}<span style="color:#71717a;font-weight:400;"> in/h</span></div>
        </div>
        <div style="background:#18181b;padding:6px 4px;">
          <div style="font-size:9px;text-transform:uppercase;letter-spacing:0.06em;color:#71717a;">Snow</div>
          <div style="margin-top:2px;font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:11px;font-weight:500;color:#fafafa;">${snow}<span style="color:#71717a;font-weight:400;"> in/h</span></div>
        </div>
      </div>

      ${overrideBanner}

      <div style="margin-top:8px;font-size:11px;line-height:1.45;color:#a1a1aa;">
        ${reason}
      </div>
    </div>
  `;
}

function createPinElement(
  label: "A" | "B",
  title: string,
  accentHex: string,
): HTMLDivElement {
  const wrapper = document.createElement("div");
  wrapper.style.display = "flex";
  wrapper.style.flexDirection = "column";
  wrapper.style.alignItems = "center";
  wrapper.style.pointerEvents = "auto";
  wrapper.title = title;

  const badge = document.createElement("div");
  badge.style.width = "28px";
  badge.style.height = "28px";
  badge.style.borderRadius = "9999px";
  badge.style.background = "#020617";
  badge.style.border = `3px solid ${accentHex}`;
  badge.style.boxShadow = `0 0 0 3px rgba(2,6,23,0.65), 0 6px 16px rgba(0,0,0,0.6)`;
  badge.style.color = "#f8fafc";
  badge.style.fontFamily = "ui-monospace, monospace";
  badge.style.fontWeight = "700";
  badge.style.fontSize = "12px";
  badge.style.display = "flex";
  badge.style.alignItems = "center";
  badge.style.justifyContent = "center";
  badge.textContent = label;

  const stem = document.createElement("div");
  stem.style.width = "2px";
  stem.style.height = "7px";
  stem.style.background = accentHex;

  wrapper.appendChild(badge);
  wrapper.appendChild(stem);
  return wrapper;
}

function createTruckMarkerElement(): HTMLDivElement {
  const outer = document.createElement("div");
  outer.style.pointerEvents = "auto";
  outer.style.zIndex = "30";

  const pill = document.createElement("div");
  pill.style.width = "28px";
  pill.style.height = "28px";
  pill.style.borderRadius = "6px";
  pill.style.background = "#fafafa";
  pill.style.border = "1.5px solid #27272a";
  pill.style.boxShadow = "0 2px 6px rgba(0,0,0,0.55)";
  pill.style.display = "flex";
  pill.style.alignItems = "center";
  pill.style.justifyContent = "center";
  pill.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#09090b" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/></svg>`;

  outer.appendChild(pill);
  return outer;
}

function interpolateTruckPosition(
  route: AnalyzedRoute,
  targetIso: string | undefined,
): { lngLat: [number, number]; mile: number; status: string } | null {
  const checkpoints = route.checkpoints;
  if (!checkpoints.length || !targetIso) return null;

  const targetMs = Date.parse(targetIso);
  if (Number.isNaN(targetMs)) return null;

  const firstCp = checkpoints[0];
  const lastCp = checkpoints[checkpoints.length - 1];
  const startMs = Date.parse(firstCp.eta);
  const endMs = Date.parse(lastCp.eta);

  if (targetMs <= startMs) {
    return {
      lngLat: [firstCp.lon, firstCp.lat],
      mile: 0,
      status: "Departure",
    };
  }
  if (targetMs >= endMs) {
    return {
      lngLat: [lastCp.lon, lastCp.lat],
      mile: lastCp.cumulative_distance_miles,
      status: "Arrived",
    };
  }

  // Locate bracketing checkpoints and interpolate along the route's polyline
  let segIdx = 0;
  for (let i = 0; i < checkpoints.length - 1; i++) {
    const aMs = Date.parse(checkpoints[i].eta);
    const bMs = Date.parse(checkpoints[i + 1].eta);
    if (targetMs >= aMs && targetMs <= bMs) {
      segIdx = i;
      break;
    }
  }

  const cpA = checkpoints[segIdx];
  const cpB = checkpoints[segIdx + 1];
  const aMs = Date.parse(cpA.eta);
  const bMs = Date.parse(cpB.eta);
  const frac = Math.min(1, Math.max(0, (targetMs - aMs) / Math.max(1, bMs - aMs)));
  const mile =
    cpA.cumulative_distance_miles +
    frac * (cpB.cumulative_distance_miles - cpA.cumulative_distance_miles);

  // Snap smoothly to the route's actual highway polyline
  const coords = route.geometry.coordinates;
  if (coords.length >= 2 && route.total_distance_miles > 0) {
    const overallFrac = Math.min(
      1,
      Math.max(0, mile / route.total_distance_miles),
    );
    const exactIdx = overallFrac * (coords.length - 1);
    const low = Math.floor(exactIdx);
    const high = Math.min(coords.length - 1, low + 1);
    const localFrac = exactIdx - low;
    const lon = coords[low][0] + localFrac * (coords[high][0] - coords[low][0]);
    const lat = coords[low][1] + localFrac * (coords[high][1] - coords[low][1]);
    return { lngLat: [lon, lat], mile, status: "En Route" };
  }

  return {
    lngLat: [
      cpA.lon + frac * (cpB.lon - cpA.lon),
      cpA.lat + frac * (cpB.lat - cpA.lat),
    ],
    mile,
    status: "En Route",
  };
}

export default function RouteMap({
  analysis,
  selectedRouteId,
  focusedCheckpoint,
  onSelectRoute,
}: RouteMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const isMapLoadedRef = useRef(false);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const truckMarkerRef = useRef<maplibregl.Marker | null>(null);
  const hoverPopupRef = useRef<maplibregl.Popup | null>(null);
  const pinnedPopupRef = useRef<maplibregl.Popup | null>(null);
  const lastFittedAnalysisRef = useRef<RouteAnalyzeResponse | null>(null);
  const onSelectRouteRef = useRef(onSelectRoute);

  // Weather heatmap scrubber state (purely client-side over pre-fetched corridor_heatmap)
  const [heatmapVisible, setHeatmapVisible] = useState(true);
  const [heatmapMetric, setHeatmapMetric] = useState<HeatmapMetric>("combined");
  const [hourIndex, setHourIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  const heatmapHours = analysis?.corridor_heatmap?.hours ?? [];
  const hasHeatmapData =
    Boolean(analysis?.corridor_heatmap?.grid_points?.length) &&
    heatmapHours.length > 0;
  const maxHour = Math.max(0, Math.min(48, heatmapHours.length - 1));

  useEffect(() => {
    onSelectRouteRef.current = onSelectRoute;
  }, [onSelectRoute]);

  // Reset playback and scrubber when a new corridor analysis arrives.
  useEffect(() => {
    setHourIndex(0);
    setIsPlaying(false);
  }, [analysis]);

  // Play/pause loop advancing smoothly through hours 0..maxHour (looping back to 0).
  useEffect(() => {
    if (!isPlaying || !heatmapVisible || maxHour <= 0) return;

    const timer = window.setInterval(() => {
      setHourIndex((prev) => (prev >= maxHour ? 0 : prev + 1));
    }, 450);

    return () => window.clearInterval(timer);
  }, [isPlaying, heatmapVisible, maxHour]);

  // Initialize MapLibre GL instance once.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: DARK_BASEMAP_STYLE,
      center: [-96.0, 39.5],
      zoom: 3.8,
      attributionControl: { compact: true },
    });

    map.addControl(
      new maplibregl.NavigationControl({ showCompass: false }),
      "top-right",
    );

    const hoverPopup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 12,
      className: "dispatch-popup",
    });
    const pinnedPopup = new maplibregl.Popup({
      closeButton: true,
      closeOnClick: true,
      offset: 12,
      className: "dispatch-popup",
    });

    hoverPopupRef.current = hoverPopup;
    pinnedPopupRef.current = pinnedPopup;

    map.on("load", () => {
      // 0. Corridor Weather Heatmap layer (rendered BELOW routes & checkpoints)
      map.addSource(HEATMAP_SOURCE, {
        type: "geojson",
        data: EMPTY_FEATURE_COLLECTION,
      });

      map.addLayer({
        id: HEATMAP_LAYER,
        type: "heatmap",
        source: HEATMAP_SOURCE,
        paint: {
          "heatmap-weight": ["get", "intensity"],
          "heatmap-intensity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            3,
            0.9,
            8,
            1.25,
            12,
            1.5,
          ],
          "heatmap-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            3,
            40,
            6,
            75,
            9,
            115,
            12,
            150,
          ],
          "heatmap-opacity": 0.62,
          "heatmap-color": [
            "interpolate",
            ["linear"],
            ["heatmap-density"],
            0,
            "rgba(2, 6, 23, 0)",
            0.15,
            "rgba(56, 189, 248, 0.35)",
            0.32,
            "rgba(16, 185, 129, 0.55)",
            0.52,
            "rgba(245, 158, 11, 0.72)",
            0.72,
            "rgba(249, 115, 22, 0.85)",
            0.88,
            "rgba(239, 68, 68, 0.92)",
            1.0,
            "rgba(153, 27, 27, 0.96)",
          ],
        },
      });

      // 1. Alternative (non-selected) routes source & layers
      map.addSource(ALT_ROUTES_SOURCE, {
        type: "geojson",
        data: EMPTY_FEATURE_COLLECTION,
      });

      map.addLayer({
        id: ALT_ROUTES_HIT_LAYER,
        type: "line",
        source: ALT_ROUTES_SOURCE,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#000000",
          "line-width": 16,
          "line-opacity": 0,
        },
      });

      map.addLayer({
        id: ALT_ROUTES_LINE_LAYER,
        type: "line",
        source: ALT_ROUTES_SOURCE,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#64748b",
          "line-width": 3.5,
          "line-opacity": 0.78,
          "line-dasharray": [2.5, 2],
        },
      });

      // 2. Active route source & risk-colored segment layers
      map.addSource(ACTIVE_ROUTE_SOURCE, {
        type: "geojson",
        data: EMPTY_FEATURE_COLLECTION,
      });

      map.addLayer({
        id: ACTIVE_ROUTE_CASING_LAYER,
        type: "line",
        source: ACTIVE_ROUTE_SOURCE,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#020617",
          "line-width": 9.5,
          "line-opacity": 0.85,
        },
      });

      map.addLayer({
        id: ACTIVE_ROUTE_LINE_LAYER,
        type: "line",
        source: ACTIVE_ROUTE_SOURCE,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": 5.5,
          "line-opacity": 0.98,
        },
      });

      // 3. Risk checkpoint markers source & circle layers
      map.addSource(CHECKPOINTS_SOURCE, {
        type: "geojson",
        data: EMPTY_FEATURE_COLLECTION,
      });

      map.addLayer({
        id: CHECKPOINTS_NOTRAVEL_RING_LAYER,
        type: "circle",
        source: CHECKPOINTS_SOURCE,
        filter: ["==", ["get", "is_no_travel"], true],
        paint: {
          "circle-radius": 10.5,
          "circle-color": "rgba(127, 29, 29, 0.35)",
          "circle-stroke-color": "#fda4af",
          "circle-stroke-width": 2,
        },
      });

      map.addLayer({
        id: CHECKPOINTS_CIRCLE_LAYER,
        type: "circle",
        source: CHECKPOINTS_SOURCE,
        paint: {
          "circle-radius": [
            "case",
            ["==", ["get", "is_no_travel"], true],
            7,
            6,
          ],
          "circle-color": ["get", "color"],
          "circle-stroke-color": [
            "case",
            ["==", ["get", "is_no_travel"], true],
            "#ffe4e6",
            "#020617",
          ],
          "circle-stroke-width": 2,
        },
      });

      const handleAltRouteClick = (e: MapLayerMouseEvent) => {
        const routeId = e.features?.[0]?.properties?.route_id;
        if (typeof routeId === "string" && routeId) {
          onSelectRouteRef.current(routeId);
        }
      };

      map.on("click", ALT_ROUTES_HIT_LAYER, handleAltRouteClick);
      map.on("click", ALT_ROUTES_LINE_LAYER, handleAltRouteClick);

      map.on("mouseenter", ALT_ROUTES_HIT_LAYER, () => {
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", ALT_ROUTES_HIT_LAYER, () => {
        map.getCanvas().style.cursor = "";
      });

      const showCheckpointPopup = (
        e: MapLayerMouseEvent,
        targetPopup: maplibregl.Popup,
      ) => {
        const feature = e.features?.[0];
        if (!feature || feature.geometry.type !== "Point") return;
        const coords = feature.geometry.coordinates.slice() as [number, number];
        const html = buildCheckpointPopupHtml(
          (feature.properties ?? {}) as Record<string, unknown>,
        );
        targetPopup.setLngLat(coords).setHTML(html).addTo(map);
      };

      map.on("mouseenter", CHECKPOINTS_CIRCLE_LAYER, (e) => {
        map.getCanvas().style.cursor = "pointer";
        if (!pinnedPopup.isOpen()) {
          showCheckpointPopup(e, hoverPopup);
        }
      });

      map.on("mousemove", CHECKPOINTS_CIRCLE_LAYER, (e) => {
        if (!pinnedPopup.isOpen()) {
          showCheckpointPopup(e, hoverPopup);
        }
      });

      map.on("mouseleave", CHECKPOINTS_CIRCLE_LAYER, () => {
        map.getCanvas().style.cursor = "";
        hoverPopup.remove();
      });

      map.on("click", CHECKPOINTS_CIRCLE_LAYER, (e) => {
        hoverPopup.remove();
        showCheckpointPopup(e, pinnedPopup);
      });

      isMapLoadedRef.current = true;
    });

    mapRef.current = map;

    return () => {
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      truckMarkerRef.current?.remove();
      truckMarkerRef.current = null;
      hoverPopup.remove();
      pinnedPopup.remove();
      map.remove();
      mapRef.current = null;
      isMapLoadedRef.current = false;
    };
  }, []);

  // Sync routes, checkpoints, markers, and bounds whenever analysis or selection changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const applyRoutesToMap = () => {
      const altSource = map.getSource(ALT_ROUTES_SOURCE) as GeoJSONSource | undefined;
      const activeSource = map.getSource(ACTIVE_ROUTE_SOURCE) as GeoJSONSource | undefined;
      const cpSource = map.getSource(CHECKPOINTS_SOURCE) as GeoJSONSource | undefined;

      if (!altSource || !activeSource || !cpSource) return;

      hoverPopupRef.current?.remove();
      pinnedPopupRef.current?.remove();

      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];

      if (!analysis || analysis.routes.length === 0) {
        altSource.setData(EMPTY_FEATURE_COLLECTION);
        activeSource.setData(EMPTY_FEATURE_COLLECTION);
        cpSource.setData(EMPTY_FEATURE_COLLECTION);
        return;
      }

      const activeRoute =
        analysis.routes.find((r) => r.route_id === selectedRouteId) ??
        analysis.routes[0];

      altSource.setData(
        buildAlternativeRoutesGeoJSON(analysis.routes, activeRoute.route_id),
      );
      activeSource.setData(buildActiveRouteSegmentsGeoJSON(activeRoute));
      cpSource.setData(buildCheckpointsGeoJSON(activeRoute.checkpoints));

      const originPin = new maplibregl.Marker({
        element: createPinElement("A", `Origin: ${analysis.origin.query}`, "#10b981"),
        anchor: "bottom",
      })
        .setLngLat([analysis.origin.lon, analysis.origin.lat])
        .addTo(map);

      const destPin = new maplibregl.Marker({
        element: createPinElement("B", `Destination: ${analysis.destination.query}`, "#fafafa"),
        anchor: "bottom",
      })
        .setLngLat([analysis.destination.lon, analysis.destination.lat])
        .addTo(map);

      markersRef.current = [originPin, destPin];

      if (lastFittedAnalysisRef.current !== analysis) {
        const bounds = new maplibregl.LngLatBounds();
        for (const route of analysis.routes) {
          for (const [lon, lat] of route.geometry.coordinates) {
            bounds.extend([lon, lat]);
          }
        }
        if (!bounds.isEmpty()) {
          map.fitBounds(bounds, {
            padding: { top: 64, bottom: 130, left: 64, right: 220 },
            maxZoom: 11,
            duration: 650,
          });
        }
        lastFittedAnalysisRef.current = analysis;
      }
    };

    if (isMapLoadedRef.current) {
      applyRoutesToMap();
    } else {
      map.once("load", applyRoutesToMap);
    }
  }, [analysis, selectedRouteId]);

  // Sync weather heatmap layer instantaneously on the client (0 API calls while scrubbing).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const applyHeatmapToMap = () => {
      const heatmapSource = map.getSource(HEATMAP_SOURCE) as GeoJSONSource | undefined;
      if (!heatmapSource || !map.getLayer(HEATMAP_LAYER)) return;

      map.setLayoutProperty(
        HEATMAP_LAYER,
        "visibility",
        heatmapVisible && hasHeatmapData ? "visible" : "none",
      );

      if (!analysis || !hasHeatmapData) {
        heatmapSource.setData(EMPTY_FEATURE_COLLECTION);
        return;
      }

      heatmapSource.setData(
        buildHeatmapGeoJSON(analysis.corridor_heatmap, hourIndex, heatmapMetric),
      );
    };

    if (isMapLoadedRef.current) {
      applyHeatmapToMap();
    } else {
      map.once("load", applyHeatmapToMap);
    }
  }, [analysis, hasHeatmapData, hourIndex, heatmapMetric, heatmapVisible]);

  // Sync live truck position marker along the active route with the 0-48h scrubber.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const activeRoute =
      analysis?.routes.find((r) => r.route_id === selectedRouteId) ??
      analysis?.routes[0] ??
      null;

    if (!analysis || !activeRoute || !hasHeatmapData) {
      truckMarkerRef.current?.remove();
      truckMarkerRef.current = null;
      return;
    }

    const currentIso =
      heatmapHours[Math.min(hourIndex, heatmapHours.length - 1)];
    const pos = interpolateTruckPosition(activeRoute, currentIso);
    if (!pos) {
      truckMarkerRef.current?.remove();
      truckMarkerRef.current = null;
      return;
    }

    if (!truckMarkerRef.current) {
      truckMarkerRef.current = new maplibregl.Marker({
        element: createTruckMarkerElement(),
        anchor: "center",
      })
        .setLngLat(pos.lngLat)
        .addTo(map);
    } else {
      truckMarkerRef.current.setLngLat(pos.lngLat);
    }

    truckMarkerRef.current.getElement().title = `Truck (${pos.status}) · +${hourIndex}h · Mile ${pos.mile.toFixed(1)}`;
  }, [analysis, selectedRouteId, hasHeatmapData, heatmapHours, hourIndex]);

  // Fly to focused peak hazard checkpoint and open its details popover.
  useEffect(() => {
    const map = mapRef.current;
    const pinnedPopup = pinnedPopupRef.current;
    if (!map || !pinnedPopup || !focusedCheckpoint) return;

    const cp = focusedCheckpoint.checkpoint;
    const lowerReason = cp.reason.toLowerCase();
    const hasLoadOverride =
      lowerReason.includes("escalated") || lowerReason.includes("lbs");

    const openFocused = () => {
      hoverPopupRef.current?.remove();
      map.flyTo({
        center: [cp.lon, cp.lat],
        zoom: Math.max(map.getZoom(), 8.5),
        duration: 700,
      });
      const html = buildCheckpointPopupHtml({
        cumulative_distance_miles: cp.cumulative_distance_miles,
        eta: cp.eta,
        wind_speed_10m: cp.weather.wind_speed_10m,
        rain: cp.weather.rain,
        snowfall: cp.weather.snowfall,
        risk_level: cp.risk_level,
        reason: cp.reason,
        has_load_override: hasLoadOverride,
      });
      pinnedPopup.setLngLat([cp.lon, cp.lat]).setHTML(html).addTo(map);
    };

    if (isMapLoadedRef.current) {
      openFocused();
    } else {
      map.once("load", openFocused);
    }
  }, [focusedCheckpoint]);

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" />

      {/* Top Empty-State Hint */}
      {!analysis && (
        <div className="pointer-events-none absolute top-3 left-3 z-10">
          <div className="rounded-md border border-[#27272A] bg-[#111114]/90 px-3 py-1.5 text-xs text-[#A1A1AA] backdrop-blur-md">
            Enter an origin and destination to plot corridor routes and weather risk.
          </div>
        </div>
      )}

      {/* Floating Top-Right Map Legend (Checkpoint Risk + Heatmap Intensity Scale) */}
      <MapLegend
        heatmapVisible={heatmapVisible}
        metric={heatmapMetric}
        hasHeatmapData={hasHeatmapData}
      />

      {/* Floating Bottom 0-48h Weather Forecast Scrubber */}
      {hasHeatmapData && (
        <HeatmapControls
          hours={heatmapHours}
          hourIndex={hourIndex}
          isPlaying={isPlaying}
          visible={heatmapVisible}
          metric={heatmapMetric}
          onHourChange={(next) => {
            setIsPlaying(false);
            setHourIndex(next);
          }}
          onTogglePlay={() => setIsPlaying((prev) => !prev)}
          onToggleVisible={() => {
            setHeatmapVisible((prev) => {
              if (prev) setIsPlaying(false);
              return !prev;
            });
          }}
          onMetricChange={setHeatmapMetric}
        />
      )}
    </div>
  );
}
