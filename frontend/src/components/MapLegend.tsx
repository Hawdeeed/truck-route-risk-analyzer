import type { HeatmapMetric } from "./HeatmapControls";

interface MapLegendProps {
  heatmapVisible: boolean;
  metric: HeatmapMetric;
  hasHeatmapData: boolean;
}

const RISK_ITEMS: readonly [string, string][] = [
  ["Low", "#10b981"],
  ["Moderate", "#f59e0b"],
  ["High", "#f97316"],
  ["Severe", "#ef4444"],
  ["No Travel", "#7f1d1d"],
];

const METRIC_SCALE_LABELS: Record<
  HeatmapMetric,
  { title: string; min: string; mid: string; max: string }
> = {
  wind: {
    title: "Wind Intensity",
    min: "0 mph",
    mid: "30 mph",
    max: "60+ mph",
  },
  precip: {
    title: "Precip Intensity",
    min: "0 in/h",
    mid: "Mod",
    max: "Extreme",
  },
  combined: {
    title: "Combined Risk",
    min: "Clear",
    mid: "Elevated",
    max: "No Travel",
  },
};

export default function MapLegend({
  heatmapVisible,
  metric,
  hasHeatmapData,
}: MapLegendProps) {
  const scale = METRIC_SCALE_LABELS[metric];

  return (
    <div className="pointer-events-auto absolute top-20 right-3 z-10 w-48 rounded-xl border border-slate-800 bg-slate-900/90 p-3 text-[11px] shadow-xl backdrop-blur-md">
      {/* Checkpoint Risk Levels */}
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        Checkpoint Risk
      </div>
      <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
        {RISK_ITEMS.map(([label, hex]) => (
          <div key={label} className="flex items-center gap-1.5 text-slate-200">
            <span
              className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
              style={{
                backgroundColor: hex,
                boxShadow:
                  label === "No Travel" ? "0 0 0 1.5px #fda4af" : undefined,
              }}
            />
            <span className="truncate">{label}</span>
          </div>
        ))}
        <div className="flex items-center gap-1.5 text-slate-400">
          <span className="inline-block w-3 shrink-0 border-t-2 border-dashed border-slate-500" />
          <span className="truncate">Alt Route</span>
        </div>
      </div>

      {/* Heatmap Intensity Gradient Scale */}
      {hasHeatmapData && (
        <div
          className={`mt-3 border-t border-slate-800 pt-2.5 transition-opacity ${
            heatmapVisible ? "opacity-100" : "opacity-45"
          }`}
        >
          <div className="mb-1.5 flex items-center justify-between text-[10px]">
            <span className="font-semibold uppercase tracking-wider text-slate-400">
              {scale.title}
            </span>
            {!heatmapVisible && (
              <span className="font-mono text-[9px] text-slate-500">OFF</span>
            )}
          </div>
          <div
            className="h-2 w-full rounded-full"
            style={{
              background:
                "linear-gradient(to right, rgba(56,189,248,0.25), #10b981, #f59e0b, #f97316, #ef4444, #991b1b)",
            }}
          />
          <div className="mt-1 flex items-center justify-between font-mono text-[9px] text-slate-400">
            <span>{scale.min}</span>
            <span>{scale.mid}</span>
            <span>{scale.max}</span>
          </div>
        </div>
      )}
    </div>
  );
}

