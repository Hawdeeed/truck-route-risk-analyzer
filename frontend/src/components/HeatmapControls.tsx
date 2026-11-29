import { Pause, Play } from "lucide-react";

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

const METRIC_OPTIONS: { id: HeatmapMetric; label: string }[] = [
  { id: "wind", label: "Wind" },
  { id: "precip", label: "Precip" },
  { id: "combined", label: "Combined" },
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
  const progressPct = maxHour > 0 ? (clampedIndex / maxHour) * 100 : 0;

  return (
    <div className="pointer-events-auto absolute bottom-4 left-1/2 z-20 w-[min(94%,620px)] -translate-x-1/2 rounded-md border border-[#27272A] bg-[#111114]/90 px-3.5 py-2.5 backdrop-blur-md">
      {/* Top Row: Heatmap Toggle & Metric Segmented Control */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          role="switch"
          aria-checked={visible}
          onClick={onToggleVisible}
          className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[#FAFAFA] transition-colors hover:text-white"
        >
          <span
            className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors ${
              visible
                ? "border-[#FAFAFA] bg-[#FAFAFA]"
                : "border-[#3F3F46] bg-[#18181B]"
            }`}
          >
            <span
              className={`inline-block h-3 w-3 transform rounded-full transition-transform ${
                visible
                  ? "translate-x-3 bg-[#09090B]"
                  : "translate-x-0.5 bg-[#A1A1AA]"
              }`}
            />
          </span>
          <span>Weather Heatmap</span>
        </button>

        {/* Monochrome Metric Segmented Control */}
        <div className="flex gap-0.5 rounded border border-[#27272A] bg-[#18181B] p-0.5">
          {METRIC_OPTIONS.map(({ id, label }) => {
            const active = metric === id;
            return (
              <button
                key={id}
                type="button"
                disabled={!visible}
                onClick={() => onMetricChange(id)}
                className={`cursor-pointer rounded border px-2.5 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                  active
                    ? "border-[#3F3F46] bg-[#27272A] text-[#FAFAFA]"
                    : "border-transparent bg-transparent text-[#71717A] hover:text-[#FAFAFA]"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom Row: Monochrome Play/Pause + 0-48h Range Scrubber + Timestamp */}
      <div
        className={`mt-2.5 flex items-center gap-3 transition-opacity ${
          visible ? "opacity-100" : "opacity-40"
        }`}
      >
        <button
          type="button"
          disabled={!visible || maxHour === 0}
          onClick={onTogglePlay}
          aria-label={isPlaying ? "Pause forecast playback" : "Play forecast playback"}
          className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded border border-[#27272A] bg-[#18181B] text-[#FAFAFA] transition-colors hover:border-[#3F3F46] hover:bg-[#27272A] disabled:cursor-not-allowed disabled:opacity-40"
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
            className="ops-range w-full cursor-pointer disabled:cursor-not-allowed"
            style={{
              background: `linear-gradient(to right, #FAFAFA 0%, #FAFAFA ${progressPct}%, #27272A ${progressPct}%, #27272A 100%)`,
            }}
          />
          <div className="flex items-center justify-between font-mono text-[10px] tabular-nums text-[#71717A]">
            <span>+0h</span>
            <span>+12h</span>
            <span>+24h</span>
            <span>+36h</span>
            <span>+{maxHour}h</span>
          </div>
        </div>

        <div className="flex shrink-0 flex-col items-end">
          <span className="font-mono text-xs font-medium tabular-nums text-[#FAFAFA]">
            +{clampedIndex}h
          </span>
          <span className="font-mono text-[10px] tabular-nums text-[#71717A]">
            {formatForecastTimestamp(currentIso)}
          </span>
        </div>
      </div>
    </div>
  );
}
