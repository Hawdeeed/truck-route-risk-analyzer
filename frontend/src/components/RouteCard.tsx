import {
  AlertOctagon,
  AlertTriangle,
  Award,
  CheckCircle2,
  Clock,
  Flag,
  Route as RouteIcon,
} from "lucide-react";
import type {
  AnalyzedCheckpoint,
  AnalyzedRoute,
  RiskLevel,
} from "../types/routing";

interface RouteCardProps {
  route: AnalyzedRoute;
  isRecommended: boolean;
  isSelected: boolean;
  recommendationReason?: string;
  onSelect: (routeId: string) => void;
  onFocusCheckpoint?: (routeId: string, checkpoint: AnalyzedCheckpoint) => void;
}

interface RiskTierBarItem {
  key: string;
  label: string;
  miles: number;
  barClass: string;
  dotClass: string;
}

function formatDuration(totalMinutes: number): string {
  const rounded = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(rounded / 60);
  const mins = rounded % 60;
  if (hours === 0) return `${mins}m`;
  return `${hours}h ${mins}m`;
}

function formatFinalEta(route: AnalyzedRoute): string {
  const lastCp = route.checkpoints[route.checkpoints.length - 1];
  if (!lastCp?.eta) return "—";
  const parsed = new Date(lastCp.eta);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function getAverageRiskBadge(
  avgScore: number,
  isViable: boolean,
): { label: string; className: string } {
  if (!isViable || avgScore >= 4.5) {
    return {
      label: `No Travel (${avgScore.toFixed(1)})`,
      className: "border-rose-700/70 bg-rose-950/90 text-rose-200",
    };
  }
  if (avgScore >= 3.5) {
    return {
      label: `Severe (${avgScore.toFixed(1)})`,
      className: "border-red-500/40 bg-red-500/15 text-red-300",
    };
  }
  if (avgScore >= 2.5) {
    return {
      label: `High (${avgScore.toFixed(1)})`,
      className: "border-orange-500/40 bg-orange-500/15 text-orange-300",
    };
  }
  if (avgScore >= 1.5) {
    return {
      label: `Moderate (${avgScore.toFixed(1)})`,
      className: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    };
  }
  return {
    label: `Low (${avgScore.toFixed(1)})`,
    className: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  };
}

function formatRouteTitle(routeId: string): string {
  if (routeId.startsWith("route_")) {
    return `Route ${routeId.slice("route_".length)}`;
  }
  return routeId;
}

interface PeakHazardInfo {
  label: string;
  className: string;
  iconClassName: string;
  checkpoint: AnalyzedCheckpoint;
}

const PEAK_PILL_STYLES: Record<
  Exclude<RiskLevel, "Low">,
  { className: string; iconClassName: string }
> = {
  Moderate: {
    className: "border-amber-500/35 bg-amber-950/35 text-amber-200",
    iconClassName: "text-amber-400",
  },
  High: {
    className: "border-orange-500/40 bg-orange-950/40 text-orange-200",
    iconClassName: "text-orange-400",
  },
  Severe: {
    className: "border-red-500/45 bg-red-950/45 text-red-200",
    iconClassName: "text-red-400",
  },
  "No Travel": {
    className: "border-rose-700/70 bg-rose-950/75 text-rose-100",
    iconClassName: "text-rose-400",
  },
};

function getPeakHazardInfo(
  checkpoints: AnalyzedCheckpoint[],
): PeakHazardInfo | null {
  let worst: AnalyzedCheckpoint | null = null;

  for (const cp of checkpoints) {
    if (cp.risk_score < 2) continue;
    if (!worst || cp.risk_score > worst.risk_score) {
      worst = cp;
    } else if (cp.risk_score === worst.risk_score) {
      const cpSeverityVal = Math.max(
        cp.weather.wind_speed_10m / 60,
        cp.weather.rain,
        cp.weather.snowfall / 3,
      );
      const worstSeverityVal = Math.max(
        worst.weather.wind_speed_10m / 60,
        worst.weather.rain,
        worst.weather.snowfall / 3,
      );
      if (cpSeverityVal > worstSeverityVal) {
        worst = cp;
      }
    }
  }

  if (!worst || worst.risk_level === "Low") return null;

  let hazardMetric: string;
  if (worst.primary_factor === "wind") {
    hazardMetric = `${Math.round(worst.weather.wind_speed_10m)} mph wind`;
  } else if (worst.primary_factor === "rain") {
    hazardMetric = `${worst.weather.rain.toFixed(2)} in/hr rain`;
  } else if (worst.primary_factor === "snow") {
    hazardMetric = `${worst.weather.snowfall.toFixed(2)} in/hr snow`;
  } else {
    hazardMetric = `${worst.risk_level} weather`;
  }

  const mileStr = Math.round(worst.cumulative_distance_miles);
  const lowerReason = worst.reason.toLowerCase();
  const isLoadOverride =
    lowerReason.includes("escalated") || lowerReason.includes("lbs");
  const suffix = isLoadOverride ? " (Load override)" : "";

  const style = PEAK_PILL_STYLES[worst.risk_level];
  return {
    label: `Peak hazard: ${hazardMetric} at Mile ${mileStr}${suffix}`,
    className: style.className,
    iconClassName: style.iconClassName,
    checkpoint: worst,
  };
}

export default function RouteCard({
  route,
  isRecommended,
  isSelected,
  recommendationReason,
  onSelect,
  onFocusCheckpoint,
}: RouteCardProps) {
  const { risk_summary } = route;
  const totalTierMiles =
    risk_summary.low_miles +
    risk_summary.moderate_miles +
    risk_summary.high_miles +
    risk_summary.severe_miles +
    risk_summary.no_travel_miles;

  const tiers: RiskTierBarItem[] = [
    {
      key: "low",
      label: "Low",
      miles: risk_summary.low_miles,
      barClass: "bg-emerald-500",
      dotClass: "bg-emerald-400",
    },
    {
      key: "moderate",
      label: "Moderate",
      miles: risk_summary.moderate_miles,
      barClass: "bg-amber-400",
      dotClass: "bg-amber-400",
    },
    {
      key: "high",
      label: "High",
      miles: risk_summary.high_miles,
      barClass: "bg-orange-500",
      dotClass: "bg-orange-500",
    },
    {
      key: "severe",
      label: "Severe",
      miles: risk_summary.severe_miles,
      barClass: "bg-red-500",
      dotClass: "bg-red-500",
    },
    {
      key: "no_travel",
      label: "No Travel",
      miles: risk_summary.no_travel_miles,
      barClass: "bg-rose-900",
      dotClass: "bg-rose-700",
    },
  ];

  const riskBadge = getAverageRiskBadge(
    risk_summary.average_risk_score,
    route.is_viable,
  );
  const peakHazard = getPeakHazardInfo(route.checkpoints);

  return (
    <button
      type="button"
      onClick={() => onSelect(route.route_id)}
      aria-pressed={isSelected}
      className={`group w-full cursor-pointer rounded-xl border p-3.5 text-left transition-all ${
        isSelected
          ? "border-sky-400 bg-slate-900 shadow-lg shadow-sky-500/10 ring-1 ring-sky-400/40"
          : isRecommended
            ? "border-emerald-500/45 bg-slate-900/80 hover:border-emerald-400/70 hover:bg-slate-900"
            : "border-slate-800 bg-slate-900/50 hover:border-slate-700 hover:bg-slate-900/90"
      }`}
    >
      {/* Top Row: Rank, Title, Badges */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className={`flex h-6 w-6 items-center justify-center rounded-md font-mono text-xs font-bold ${
              isRecommended
                ? "bg-emerald-500/20 text-emerald-300"
                : "bg-slate-800 text-slate-300"
            }`}
          >
            #{route.rank}
          </span>
          <span className="text-sm font-semibold text-slate-100">
            {formatRouteTitle(route.route_id)}
          </span>
          {isRecommended && (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
              <Award className="h-3 w-3" />
              Recommended
            </span>
          )}
          {!route.is_viable && (
            <span className="inline-flex items-center gap-1 rounded-full border border-rose-700/70 bg-rose-950 px-2 py-0.5 text-[11px] font-semibold text-rose-200">
              <AlertOctagon className="h-3 w-3 text-rose-400" />
              Non-Viable
            </span>
          )}
        </div>

        <span
          className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold ${riskBadge.className}`}
        >
          {riskBadge.label}
        </span>
      </div>

      {/* Recommendation Reason (for the recommended route) */}
      {isRecommended && recommendationReason && (
        <div className="mt-2.5 flex items-start gap-2 rounded-lg border border-emerald-500/25 bg-emerald-950/35 px-2.5 py-2 text-[11px] leading-relaxed text-emerald-200">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span>{recommendationReason}</span>
        </div>
      )}

      {/* Peak Hazard Pill (shown for Moderate+ routes; click flies map to checkpoint) */}
      {peakHazard && (
        <div
          role="button"
          tabIndex={0}
          title="Click to inspect this hazard on the map"
          onClick={(e) => {
            e.stopPropagation();
            onFocusCheckpoint?.(route.route_id, peakHazard.checkpoint);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              onFocusCheckpoint?.(route.route_id, peakHazard.checkpoint);
            }
          }}
          className={`mt-2 flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition hover:brightness-115 ${peakHazard.className}`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle
              className={`h-3.5 w-3.5 shrink-0 ${peakHazard.iconClassName}`}
            />
            <span className="truncate">{peakHazard.label}</span>
          </span>
          <span className="shrink-0 font-mono text-[10px] opacity-80">
            Inspect →
          </span>
        </div>
      )}

      {/* Key Metrics Row: Distance, Duration, Final ETA */}
      <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-slate-800/80 bg-slate-950/70 px-2.5 py-2">
        <div>
          <div className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider text-slate-500">
            <RouteIcon className="h-3 w-3" />
            Distance
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold text-slate-100">
            {route.total_distance_miles.toFixed(1)} mi
          </div>
        </div>

        <div>
          <div className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider text-slate-500">
            <Clock className="h-3 w-3" />
            Travel Time
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold text-slate-100">
            {formatDuration(route.total_duration_minutes)}
          </div>
        </div>

        <div>
          <div className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider text-slate-500">
            <Flag className="h-3 w-3" />
            Final ETA
          </div>
          <div className="mt-0.5 truncate font-mono text-[11px] font-semibold text-slate-200">
            {formatFinalEta(route)}
          </div>
        </div>
      </div>

      {/* Horizontal Stacked Risk Mileage Bar */}
      <div className="mt-3">
        <div className="mb-1 flex items-center justify-between text-[10px] text-slate-400">
          <span className="font-medium uppercase tracking-wider text-slate-500">
            Risk Exposure by Mileage
          </span>
          <span className="font-mono text-slate-500">
            {route.checkpoints.length} checkpoints
          </span>
        </div>

        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
          {totalTierMiles > 0 ? (
            tiers.map((tier) => {
              if (tier.miles <= 0) return null;
              const pct = (tier.miles / totalTierMiles) * 100;
              return (
                <div
                  key={tier.key}
                  style={{ width: `${pct}%` }}
                  title={`${tier.label}: ${tier.miles.toFixed(1)} mi (${pct.toFixed(0)}%)`}
                  className={`${tier.barClass} h-full transition-all`}
                />
              );
            })
          ) : (
            <div className="h-full w-full bg-slate-700" />
          )}
        </div>

        {/* Non-zero Tier Mileage Pills */}
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
          {tiers
            .filter((tier) => tier.miles > 0)
            .map((tier) => (
              <div
                key={tier.key}
                className="flex items-center gap-1.5 text-slate-300"
              >
                <span className={`h-2 w-2 rounded-full ${tier.dotClass}`} />
                <span className="text-slate-400">{tier.label}:</span>
                <span className="font-mono font-medium text-slate-200">
                  {tier.miles.toFixed(1)} mi
                </span>
              </div>
            ))}
        </div>
      </div>
    </button>
  );
}

