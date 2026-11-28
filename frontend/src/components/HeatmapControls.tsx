import { CloudRain, Flame, Pause, Play, ShieldAlert, Wind } from "lucide-react";

export type HeatmapMetric = "wind" | "precip" | "combined";

interface HeatmapControlsProps {
  hours: string[];
  hourIndex: number;
  isPlaying: boolean;
  visible: boolean;
  metric: HeatmapMetric;
  onHourChange: (index: number) => void;
  onTogglePlay: () => void;
  onToggleVisible: () => void;
  onMetricChange: (metric: HeatmapMetric) => void;
}

const METRIC_OPTIONS: {
  id: HeatmapMetric;
  label: string;
  Icon: typeof Wind;
}[] = [
  { id: "wind", label: "Wind", Icon: Wind },
  { id: "precip", label: "Precip", Icon: CloudRain },
  { id: "combined", label: "Combined Risk", Icon: ShieldAlert },
];

function formatForecastTimestamp(isoString?: string): string {
  if (!isoString) return "—";
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return isoString;
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function HeatmapControls({
  hours,
  hourIndex,
  isPlaying,
  visible,
  metric,
  onHourChange,
  onTogglePlay,
  onToggleVisible,
  onMetricChange,
}: HeatmapControlsProps) {
  const maxHour = Math.max(0, Math.min(48, hours.length - 1));
  const clampedIndex = Math.min(hourIndex, maxHour);
  const currentIso = hours[clampedIndex];

  return (
    <div className="pointer-events-auto absolute bottom-4 left-1/2 z-20 w-[min(94%,640px)] -translate-x-1/2 rounded-2xl border border-slate-700/80 bg-slate-900/90 px-4 py-3 shadow-2xl backdrop-blur-md">
      {/* Top Row: Heatmap Toggle, Metric Pills, and Forecast Timestamp */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Show/Hide Heatmap Switch */}
        <button
          type="button"
          role="switch"
          aria-checked={visible}
          onClick={onToggleVisible}
          className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-200 transition hover:text-white"
        >
          <span
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
              visible
                ? "border-sky-400/60 bg-sky-500"
                : "border-slate-700 bg-slate-800"
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                visible ? "translate-x-4" : "translate-x-0.5"
              }`}
            />
          </span>
          <span className="flex items-center gap-1">
            <Flame
              className={`h-3.5 w-3.5 ${visible ? "text-amber-400" : "text-slate-500"}`}
            />
            Weather Heatmap
          </span>
        </button>

        {/* Metric Selector Pills */}
        <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/90 p-0.5">
          {METRIC_OPTIONS.map(({ id, label, Icon }) => {
            const active = metric === id;
            return (
              <button
                key={id}
                type="button"
                disabled={!visible}
                onClick={() => onMetricChange(id)}
                className={`flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${
                  active
                    ? "bg-sky-500 text-slate-950 shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Icon className="h-3 w-3" />
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom Row: Play/Pause + 0-48h Range Scrubber + Timestamp */}
      <div
        className={`mt-2.5 flex items-center gap-3 transition-opacity ${
          visible ? "opacity-100" : "opacity-45"
        }`}
      >
        <button
          type="button"
          disabled={!visible || maxHour === 0}
          onClick={onTogglePlay}
          aria-label={isPlaying ? "Pause forecast playback" : "Play forecast playback"}
          className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-sky-500/40 bg-sky-500/15 text-sky-300 transition hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {isPlaying ? (
            <Pause className="h-3.5 w-3.5 fill-current" />
          ) : (
            <Play className="h-3.5 w-3.5 translate-x-[1px] fill-current" />
          )}
        </button>

        <div className="flex flex-1 flex-col gap-1">
          <input
            type="range"
            min={0}
            max={maxHour}
            step={1}
            value={clampedIndex}
            disabled={!visible || maxHour === 0}
            onChange={(e) => onHourChange(Number(e.target.value))}
            aria-label="Forecast hour offset"
            className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-slate-700 accent-sky-400 disabled:cursor-not-allowed"
          />
          <div className="flex items-center justify-between font-mono text-[10px] text-slate-500">
            <span>+0h</span>
            <span>+12h</span>
            <span>+24h</span>
            <span>+36h</span>
            <span>+{maxHour}h</span>
          </div>
        </div>

        <div className="flex shrink-0 flex-col items-end">
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] font-bold text-sky-300">
            +{clampedIndex}h
          </span>
          <span className="mt-0.5 font-mono text-[10px] text-slate-400">
            {formatForecastTimestamp(currentIso)}
          </span>
        </div>
      </div>
    </div>
  );
}

