import { useState, type FormEvent } from "react";
import { AlertCircle, Loader2, Route } from "lucide-react";
import type { DispatchErrorState } from "../App";
import type {
  RouteAnalyzeRequest,
  SamplingIntervalMiles,
} from "../types/routing";

interface DispatchFormProps {
  onSubmit: (payload: RouteAnalyzeRequest) => Promise<void>;
  isLoading: boolean;
  error: DispatchErrorState | null;
}

interface CorridorPreset {
  label: string;
  origin: string;
  destination: string;
}

const CORRIDOR_PRESETS: CorridorPreset[] = [
  {
    label: "Chicago → St. Louis",
    origin: "Chicago, IL",
    destination: "St. Louis, MO",
  },
  {
    label: "Denver → Cheyenne",
    origin: "Denver, CO",
    destination: "Cheyenne, WY",
  },
  {
    label: "Chicago → Minneapolis",
    origin: "Chicago, IL",
    destination: "Minneapolis, MN",
  },
];

const LOAD_PRESETS = [
  { label: "Empty", detail: "15,000 lb", value: 15000 },
  { label: "Mid", detail: "35,000 lb", value: 35000 },
  { label: "Heavy", detail: "44,000 lb", value: 44000 },
] as const;

const INTERVAL_OPTIONS: SamplingIntervalMiles[] = [10, 25, 50];

function getDefaultLocalDateTime(): string {
  const now = new Date();
  const offsetMs = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 16);
}

export default function DispatchForm({
  onSubmit,
  isLoading,
  error,
}: DispatchFormProps) {
  const [origin, setOrigin] = useState("Chicago, IL");
  const [destination, setDestination] = useState("St. Louis, MO");
  const [departureLocal, setDepartureLocal] = useState(getDefaultLocalDateTime);
  const [loadWeight, setLoadWeight] = useState<string>("35000");
  const [intervalMiles, setIntervalMiles] =
    useState<SamplingIntervalMiles>(25);
  const [localError, setLocalError] = useState<string | null>(null);

  const numericWeight = Number(loadWeight);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);

    const trimmedOrigin = origin.trim();
    const trimmedDest = destination.trim();

    if (!trimmedOrigin || !trimmedDest) {
      setLocalError("Please enter both an origin and a destination.");
      return;
    }

    if (!Number.isFinite(numericWeight) || numericWeight <= 0) {
      setLocalError("Load weight must be a positive number in lbs.");
      return;
    }

    const parsedDate = departureLocal ? new Date(departureLocal) : new Date();
    if (Number.isNaN(parsedDate.getTime())) {
      setLocalError("Please provide a valid departure date and time.");
      return;
    }

    await onSubmit({
      origin: trimmedOrigin,
      destination: trimmedDest,
      departure_datetime: parsedDate.toISOString(),
      load_weight_lbs: numericWeight,
      interval_miles: intervalMiles,
    });
  }

  function applyCorridorPreset(preset: CorridorPreset) {
    setOrigin(preset.origin);
    setDestination(preset.destination);
    setLocalError(null);
  }

  const displayError: DispatchErrorState | null = localError
    ? { title: "Validation Error", message: localError }
    : error;

  return (
    <form onSubmit={handleSubmit} noValidate className="bg-[#111114]">
      {/* Zone 1: Corridor */}
      <div className="border-b border-[#1E1E22] p-4">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#71717A]">
            Corridor
          </h2>
          <span className="font-mono text-[10px] text-[#71717A]">
            ORIGIN / DEST
          </span>
        </div>

        <div className="space-y-2.5">
          <div>
            <label
              htmlFor="origin-input"
              className="mb-1 block text-[11px] font-medium text-[#A1A1AA]"
            >
              Origin
            </label>
            <input
              id="origin-input"
              type="text"
              value={origin}
              onChange={(e) => setOrigin(e.target.value)}
              placeholder="City, State"
              disabled={isLoading}
              className="w-full rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1.5 text-sm text-[#FAFAFA] placeholder-[#52525B] transition-colors hover:border-[#3F3F46] focus:border-[#52525B] focus:outline-none disabled:opacity-60"
            />
          </div>

          <div>
            <label
              htmlFor="destination-input"
              className="mb-1 block text-[11px] font-medium text-[#A1A1AA]"
            >
              Destination
            </label>
            <input
              id="destination-input"
              type="text"
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              placeholder="City, State"
              disabled={isLoading}
              className="w-full rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1.5 text-sm text-[#FAFAFA] placeholder-[#52525B] transition-colors hover:border-[#3F3F46] focus:border-[#52525B] focus:outline-none disabled:opacity-60"
            />
          </div>

          {/* Compact Preset Corridor Chips */}
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {CORRIDOR_PRESETS.map((preset) => {
              const isActive =
                origin.trim().toLowerCase() === preset.origin.toLowerCase() &&
                destination.trim().toLowerCase() ===
                  preset.destination.toLowerCase();
              return (
                <button
                  key={preset.label}
                  type="button"
                  disabled={isLoading}
                  onClick={() => applyCorridorPreset(preset)}
                  className={`cursor-pointer rounded border px-2 py-1 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    isActive
                      ? "border-[#3F3F46] bg-[#27272A] text-[#FAFAFA]"
                      : "border-[#27272A] bg-[#18181B] text-[#A1A1AA] hover:border-[#3F3F46] hover:text-[#FAFAFA]"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Zone 2: Schedule & Payload */}
      <div className="border-b border-[#1E1E22] p-4">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#71717A]">
            Schedule &amp; Payload
          </h2>
          <span className="font-mono text-[11px] tabular-nums text-[#71717A]">
            {intervalMiles} mi grid
          </span>
        </div>

        <div className="space-y-3">
          {/* Departure Date & Time */}
          <div>
            <label
              htmlFor="departure-input"
              className="mb-1 flex items-baseline justify-between text-[11px] font-medium text-[#A1A1AA]"
            >
              <span>Departure (Local)</span>
              <span className="font-mono text-[10px] text-[#71717A]">UTC ISO</span>
            </label>
            <input
              id="departure-input"
              type="datetime-local"
              value={departureLocal}
              onChange={(e) => setDepartureLocal(e.target.value)}
              disabled={isLoading}
              className="w-full rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#FAFAFA] transition-colors [color-scheme:dark] hover:border-[#3F3F46] focus:border-[#52525B] focus:outline-none disabled:opacity-60"
            />
          </div>

          {/* Load Weight + Presets */}
          <div>
            <label
              htmlFor="load-weight-input"
              className="mb-1 flex items-baseline justify-between text-[11px] font-medium text-[#A1A1AA]"
            >
              <span>Load Weight (lbs)</span>
              {numericWeight > 40000 ? (
                <span className="font-mono text-[10px] text-[#F59E0B]">
                  &gt;40k wind rule active
                </span>
              ) : numericWeight > 30000 ? (
                <span className="font-mono text-[10px] text-[#F59E0B]">
                  &gt;30k wind rule active
                </span>
              ) : null}
            </label>
            <input
              id="load-weight-input"
              type="number"
              min={1}
              step={1}
              value={loadWeight}
              onChange={(e) => setLoadWeight(e.target.value)}
              placeholder="35000"
              disabled={isLoading}
              className="w-full rounded-md border border-[#27272A] bg-[#18181B] px-2.5 py-1.5 font-mono text-sm tabular-nums text-[#FAFAFA] placeholder-[#52525B] transition-colors hover:border-[#3F3F46] focus:border-[#52525B] focus:outline-none disabled:opacity-60"
            />
            <div className="mt-1.5 grid grid-cols-3 gap-1.5">
              {LOAD_PRESETS.map((preset) => {
                const isSelected = numericWeight === preset.value;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    disabled={isLoading}
                    onClick={() => setLoadWeight(String(preset.value))}
                    className={`cursor-pointer rounded border px-2 py-1 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                      isSelected
                        ? "border-[#3F3F46] bg-[#27272A] text-[#FAFAFA]"
                        : "border-[#27272A] bg-[#18181B] text-[#A1A1AA] hover:border-[#3F3F46] hover:text-[#FAFAFA]"
                    }`}
                  >
                    <div className="text-[11px] font-medium">{preset.label}</div>
                    <div className="font-mono text-[10px] tabular-nums text-[#71717A]">
                      {preset.detail}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Checkpoint Interval Segmented Control */}
          <div>
            <span className="mb-1 block text-[11px] font-medium text-[#A1A1AA]">
              Checkpoint Interval
            </span>
            <div className="grid grid-cols-3 gap-1 rounded-md border border-[#27272A] bg-[#18181B] p-0.5">
              {INTERVAL_OPTIONS.map((interval) => {
                const isActive = intervalMiles === interval;
                return (
                  <button
                    key={interval}
                    type="button"
                    disabled={isLoading}
                    onClick={() => setIntervalMiles(interval)}
                    className={`cursor-pointer rounded border py-1 font-mono text-xs font-medium tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                      isActive
                        ? "border-[#3F3F46] bg-[#27272A] text-[#FAFAFA]"
                        : "border-transparent bg-transparent text-[#71717A] hover:text-[#FAFAFA]"
                    }`}
                  >
                    {interval} mi
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Zone 3: Action */}
      <div className="space-y-3 border-b border-[#1E1E22] p-4">
        {displayError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-red-500/35 bg-red-950/35 px-3 py-2 text-xs text-red-100"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-medium text-red-200">
                  {displayError.title}
                </span>
                {displayError.status ? (
                  <span className="font-mono text-[10px] tabular-nums text-red-300">
                    HTTP {displayError.status}
                  </span>
                ) : null}
              </div>
              <p className="mt-0.5 leading-snug text-red-200/80">
                {displayError.message}
              </p>
            </div>
          </div>
        )}

        <button
          type="submit"
          disabled={isLoading}
          className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-md bg-[#FAFAFA] px-4 py-2 text-sm font-medium text-[#09090B] transition-colors hover:bg-[#E4E4E7] disabled:cursor-not-allowed disabled:opacity-55"
        >
          {isLoading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Analyzing Routes...
            </>
          ) : (
            <>
              <Route className="h-4 w-4" />
              Analyze Routes
            </>
          )}
        </button>
      </div>
    </form>
  );
}
