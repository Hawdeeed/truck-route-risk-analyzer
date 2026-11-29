import { AlertTriangle, ArrowUpRight } from "lucide-react";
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

function getAverageRiskIndicator(
  avgScore: number,
  isViable: boolean,
): { label: string; dotClass: string; textClass: string } {
  if (!isViable || avgScore >= 4.5) {
    return {
      label: `No Travel ${avgScore.toFixed(1)}`,
      dotClass: "bg-rose-700 ring-1 ring-rose-400/60",
      textClass: "text-rose-300",
    };
  }
  if (avgScore >= 3.5) {
    return {
      label: `Severe ${avgScore.toFixed(1)}`,
      dotClass: "bg-red-500",
      textClass: "text-red-400",
    };
  }
  if (avgScore >= 2.5) {
    return {
      label: `High ${avgScore.toFixed(1)}`,
      dotClass: "bg-orange-500",
      textClass: "text-orange-400",
    };
  }
  if (avgScore >= 1.5) {
    return {
      label: `Moderate ${avgScore.toFixed(1)}`,
      dotClass: "bg-amber-400",
      textClass: "text-amber-300",
    };
  }
  return {
    label: `Low ${avgScore.toFixed(1)}`,
    dotClass: "bg-emerald-500",
    textClass: "text-[#A1A1AA]",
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
    className: "border-[#27272A] bg-[#18181B] text-[#E4E4E7]",
    iconClassName: "text-amber-400",
  },
  High: {
    className: "border-orange-500/30 bg-[#18181B] text-[#E4E4E7]",
    iconClassName: "text-orange-400",
  },
  Severe: {
    className: "border-red-500/35 bg-red-950/25 text-red-100",
    iconClassName: "text-red-400",
  },
  "No Travel": {
    className: "border-rose-800/70 bg-rose-950/45 text-rose-100",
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
    label: `Peak: ${hazardMetric} at Mile ${mileStr}${suffix}`,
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
      dotClass: "bg-emerald-500",
    },
    {
      key: "moderate",
      label: "Mod",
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

  const riskIndicator = getAverageRiskIndicator(
    risk_summary.average_risk_score,
    route.is_viable,
  );
  const peakHazard = getPeakHazardInfo(route.checkpoints);

  return (
    <button
      type="button"
      onClick={() => onSelect(route.route_id)}
      aria-pressed={isSelected}
      className={`w-full cursor-pointer rounded-md border text-left transition-colors ${
        isSelected
          ? "border-[#52525B] bg-[#18181D]"
          : "border-[#27272A] bg-[#141418] hover:border-[#3F3F46]"
      }`}
    >
      <div className="p-3.5">
        {/* Top Row: Rank, Title, Subtle Status Dots, Risk Tier */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="font-mono text-xs font-medium tabular-nums text-[#71717A]">
              #{route.rank}
            </span>
            <span className="text-sm font-semibold tracking-tight text-[#FAFAFA]">
              {formatRouteTitle(route.route_id)}
            </span>
            {isRecommended && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                Recommended
              </span>
            )}
            {!route.is_viable && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-rose-400">
                <span className="h-1.5 w-1.5 rounded-full bg-rose-600" />
                Non-Viable
              </span>
            )}
          </div>

          <span
            className={`inline-flex items-center gap-1.5 font-mono text-[11px] font-medium tabular-nums ${riskIndicator.textClass}`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${riskIndicator.dotClass}`}
            />
            {riskIndicator.label}
          </span>
        </div>

        {/* Recommendation Reason */}
        {isRecommended && recommendationReason && (
          <p className="mt-2 text-xs leading-snug text-[#A1A1AA]">
            {recommendationReason}
          </p>
        )}

        {/* Peak Hazard Row (clickable to inspect on map) */}
        {peakHazard && (
          <div
            role="button"
            tabIndex={0}
            title="Click to inspect this checkpoint on the map"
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
            className={`mt-2.5 flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-[11px] font-medium transition-colors hover:border-[#3F3F46] ${peakHazard.className}`}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <AlertTriangle
                className={`h-3 w-3 shrink-0 ${peakHazard.iconClassName}`}
              />
              <span className="truncate">{peakHazard.label}</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-0.5 font-mono text-[10px] text-[#A1A1AA]">
              Inspect
              <ArrowUpRight className="h-3 w-3" />
            </span>
          </div>
        )}

        {/* Horizontal Stacked Risk Mileage Bar */}
        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between text-[10px] text-[#71717A]">
            <span className="uppercase tracking-[0.06em]">Risk Exposure</span>
            <span className="font-mono tabular-nums">
              {route.checkpoints.length} checkpoints
            </span>
          </div>

          <div className="flex h-1.5 w-full overflow-hidden rounded-[2px] bg-[#27272A]">
            {totalTierMiles > 0 ? (
              tiers.map((tier) => {
                if (tier.miles <= 0) return null;
                const pct = (tier.miles / totalTierMiles) * 100;
                return (
                  <div
                    key={tier.key}
                    style={{ width: `${pct}%` }}
                    title={`${tier.label}: ${tier.miles.toFixed(1)} mi (${pct.toFixed(0)}%)`}
                    className={`${tier.barClass} h-full`}
                  />
                );
              })
            ) : (
              <div className="h-full w-full bg-[#3F3F46]" />
            )}
          </div>

          {/* Non-Zero Tier Mileage Breakdown */}
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px]">
            {tiers
              .filter((tier) => tier.miles > 0)
              .map((tier) => (
                <div
                  key={tier.key}
                  className="flex items-center gap-1.5 text-[#71717A]"
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${tier.dotClass}`}
                  />
                  <span>{tier.label}</span>
                  <span className="font-mono font-medium tabular-nums text-[#E4E4E7]">
                    {tier.miles.toFixed(1)} mi
                  </span>
                </div>
              ))}
          </div>
        </div>
      </div>

      {/* Clean 3-Column Tabular-Mono Footer Row */}
      <div className="grid grid-cols-3 divide-x divide-[#27272A] border-t border-[#27272A] bg-[#111114]/60 py-2">
        <div className="px-3">
          <div className="text-[10px] uppercase tracking-[0.06em] text-[#71717A]">
            Distance
          </div>
          <div className="mt-0.5 font-mono text-xs font-medium tabular-nums text-[#FAFAFA]">
            {route.total_distance_miles.toFixed(1)} mi
          </div>
        </div>

        <div className="px-3">
          <div className="text-[10px] uppercase tracking-[0.06em] text-[#71717A]">
            Duration
          </div>
          <div className="mt-0.5 font-mono text-xs font-medium tabular-nums text-[#FAFAFA]">
            {formatDuration(route.total_duration_minutes)}
          </div>
        </div>

        <div className="px-3">
          <div className="text-[10px] uppercase tracking-[0.06em] text-[#71717A]">
            Final ETA
          </div>
          <div className="mt-0.5 truncate font-mono text-[11px] font-medium tabular-nums text-[#D4D4D8]">
            {formatFinalEta(route)}
          </div>
        </div>
      </div>
    </button>
  );
}
