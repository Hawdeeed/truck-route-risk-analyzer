import { useState, type FormEvent } from "react";
import {
  AlertCircle,
  CalendarClock,
  Loader2,
  MapPin,
  Navigation,
  Route,
  Scale,
  SlidersHorizontal,
} from "lucide-react";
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
    label: "Chicago, IL → St. Louis, MO",
    origin: "Chicago, IL",
    destination: "St. Louis, MO",
  },
  {
    label: "Denver, CO → Cheyenne, WY",
    origin: "Denver, CO",
    destination: "Cheyenne, WY",
  },
  {
    label: "Chicago, IL → Minneapolis, MN",
    origin: "Chicago, IL",
    destination: "Minneapolis, MN",
  },
];

const LOAD_PRESETS = [
  { label: "Empty", detail: "15,000 lbs", value: 15000 },
  { label: "Mid", detail: "35,000 lbs", value: 35000 },
  { label: "Heavy", detail: "44,000 lbs", value: 44000 },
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
    <section className="rounded-xl border border-slate-800 bg-slate-950/80 p-4 shadow-lg">
      <div className="mb-3.5 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-sky-400" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
            Dispatch Parameters
          </h2>
        </div>
        <span className="font-mono text-[11px] text-slate-500">
          {intervalMiles} mi grid
        </span>
      </div>

      <form onSubmit={handleSubmit} noValidate className="space-y-3.5">
        {/* Origin & Destination */}
        <div className="space-y-2.5">
          <div>
            <label
              htmlFor="origin-input"
              className="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-slate-400"
            >
              <MapPin className="h-3.5 w-3.5 text-emerald-400" />
              Origin
            </label>
            <input
              id="origin-input"
              type="text"
              value={origin}
              onChange={(e) => setOrigin(e.target.value)}
              placeholder="e.g., Chicago, IL"
              disabled={isLoading}
              className="w-full rounded-lg border border-slate-700/80 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 transition focus:border-sky-500 focus:ring-2 focus:ring-sky-500/25 focus:outline-none disabled:opacity-60"
            />
          </div>

          <div>
            <label
              htmlFor="destination-input"
              className="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-slate-400"
            >
              <Navigation className="h-3.5 w-3.5 text-sky-400" />
              Destination
            </label>
            <input
              id="destination-input"
              type="text"
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              placeholder="e.g., St. Louis, MO"
              disabled={isLoading}
              className="w-full rounded-lg border border-slate-700/80 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 transition focus:border-sky-500 focus:ring-2 focus:ring-sky-500/25 focus:outline-none disabled:opacity-60"
            />
          </div>

          {/* 3 One-Click Preset Corridors */}
          <div className="pt-0.5">
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Quick Test Corridors
            </p>
            <div className="flex flex-wrap gap-1.5">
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
                    className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
                      isActive
                        ? "border-sky-500/60 bg-sky-500/15 text-sky-300"
                        : "border-slate-800 bg-slate-900/90 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Departure Date & Time */}
        <div>
          <label
            htmlFor="departure-input"
            className="mb-1 flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-slate-400"
          >
            <span className="flex items-center gap-1.5">
              <CalendarClock className="h-3.5 w-3.5 text-amber-400" />
              Departure (Local Time)
            </span>
            <span className="font-mono text-[10px] normal-case text-slate-500">
              Sent as ISO UTC
            </span>
          </label>
          <input
            id="departure-input"
            type="datetime-local"
            value={departureLocal}
            onChange={(e) => setDepartureLocal(e.target.value)}
            disabled={isLoading}
            className="w-full rounded-lg border border-slate-700/80 bg-slate-900 px-3 py-2 text-sm text-slate-100 transition [color-scheme:dark] focus:border-sky-500 focus:ring-2 focus:ring-sky-500/25 focus:outline-none disabled:opacity-60"
          />
        </div>

        {/* Load Weight (lbs) + Quick-Select Chips */}
        <div>
          <label
            htmlFor="load-weight-input"
            className="mb-1 flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-slate-400"
          >
            <span className="flex items-center gap-1.5">
              <Scale className="h-3.5 w-3.5 text-orange-400" />
              Load Weight (lbs)
            </span>
            {numericWeight > 40000 ? (
              <span className="font-mono text-[10px] normal-case text-orange-400">
                &gt;40k wind override active
              </span>
            ) : numericWeight > 30000 ? (
              <span className="font-mono text-[10px] normal-case text-amber-400">
                &gt;30k severe wind override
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
            className="w-full rounded-lg border border-slate-700/80 bg-slate-900 px-3 py-2 font-mono text-sm text-slate-100 placeholder-slate-500 transition focus:border-sky-500 focus:ring-2 focus:ring-sky-500/25 focus:outline-none disabled:opacity-60"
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
                  className={`cursor-pointer rounded-md border px-2 py-1.5 text-center transition disabled:cursor-not-allowed disabled:opacity-50 ${
                    isSelected
                      ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                      : "border-slate-800 bg-slate-900/90 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                  }`}
                >
                  <div className="text-[11px] font-semibold">{preset.label}</div>
                  <div className="font-mono text-[10px] text-slate-400">
                    {preset.detail}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Checkpoint Interval Segmented Toggle */}
        <div>
          <span className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-slate-400">
            <Route className="h-3.5 w-3.5 text-sky-400" />
            Checkpoint Interval
          </span>
          <div className="grid grid-cols-3 rounded-lg border border-slate-800 bg-slate-900 p-1">
            {INTERVAL_OPTIONS.map((interval) => {
              const isActive = intervalMiles === interval;
              return (
                <button
                  key={interval}
                  type="button"
                  disabled={isLoading}
                  onClick={() => setIntervalMiles(interval)}
                  className={`cursor-pointer rounded-md py-1.5 font-mono text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
                    isActive
                      ? "bg-sky-500 text-slate-950 shadow-sm"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {interval} mi
                </button>
              );
            })}
          </div>
        </div>

        {/* Inline Error Banner */}
        {displayError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-red-500/45 bg-red-950/65 px-3 py-2.5 text-xs text-red-100"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-red-200">
                  {displayError.title}
                </span>
                {displayError.status ? (
                  <span className="rounded bg-red-900/80 px-1.5 py-0.5 font-mono text-[10px] text-red-200">
                    HTTP {displayError.status}
                  </span>
                ) : null}
              </div>
              <p className="mt-0.5 leading-relaxed text-red-200/90">
                {displayError.message}
              </p>
            </div>
          </div>
        )}

        {/* Submit Button */}
        <button
          type="submit"
          disabled={isLoading}
          className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 shadow-md shadow-sky-500/15 transition hover:bg-sky-400 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-sky-500/50 disabled:text-slate-900"
        >
          {isLoading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Analyzing Corridor Weather…
            </>
          ) : (
            <>
              <Route className="h-4 w-4" />
              Analyze Routes
            </>
          )}
        </button>
      </form>
    </section>
  );
}

