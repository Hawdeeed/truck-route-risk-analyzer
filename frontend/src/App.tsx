import { useRef, useState } from "react";
import { Layers, ShieldCheck, Truck } from "lucide-react";
import { API_BASE_URL, ApiError, analyzeRoutes } from "./api/routes";
import DispatchForm from "./components/DispatchForm";
import RouteCardList from "./components/RouteCardList";
import type {
  RouteAnalyzeRequest,
  RouteAnalyzeResponse,
} from "./types/routing";

export default function App() {
  const [analysis, setAnalysis] = useState<RouteAnalyzeResponse | null>(null);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  async function handleAnalyze(payload: RouteAnalyzeRequest) {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError(null);

    try {
      const response = await analyzeRoutes(payload, {
        signal: controller.signal,
      });
      setAnalysis(response);
      setSelectedRouteId(
        response.recommended_route_id ?? response.routes[0]?.route_id ?? null,
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("An unexpected error occurred while analyzing routes.");
      }
    } finally {
      if (abortControllerRef.current === controller) {
        setIsLoading(false);
      }
    }
  }

  const activeRoute =
    analysis?.routes.find((r) => r.route_id === selectedRouteId) ?? null;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      {/* Top Dispatch Header Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-800 bg-slate-900/90 px-4 backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-sky-500/30 bg-sky-500/15 text-sky-400">
            <Truck className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight text-slate-100">
                RouteGuard Dispatch
              </h1>
              <span className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider text-sky-400">
                Weather-Aware Routing
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Corridor Weather Risk &amp; Heavy-Load Viability Console
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <div className="hidden items-center gap-2 rounded-md border border-slate-800 bg-slate-950/80 px-2.5 py-1.5 font-mono text-slate-400 sm:flex">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            <span>API: {API_BASE_URL}</span>
          </div>
          <div className="flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950/80 px-2.5 py-1.5 text-slate-300">
            <ShieldCheck className="h-3.5 w-3.5 text-sky-400" />
            <span className="font-medium">Dispatch Ready</span>
          </div>
        </div>
      </header>

      {/* Two-Column Main Workspace */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Left Fixed-Width Scrollable Sidebar (~420px on desktop) */}
        <aside className="dispatch-scroll flex w-full shrink-0 flex-col gap-4 overflow-y-auto border-b border-slate-800 bg-slate-900/70 p-4 lg:h-full lg:w-[420px] lg:border-r lg:border-b-0">
          <DispatchForm
            onSubmit={handleAnalyze}
            isLoading={isLoading}
            error={error}
          />

          <RouteCardList
            analysis={analysis}
            selectedRouteId={selectedRouteId}
            isLoading={isLoading}
            onSelectRoute={setSelectedRouteId}
          />
        </aside>

        {/* Right Full-Height Map Container Placeholder */}
        <main className="relative flex min-h-[360px] flex-1 flex-col items-center justify-center overflow-hidden bg-slate-950">
          {/* Subtle tactical dispatch grid backdrop */}
          <div
            className="pointer-events-none absolute inset-0 opacity-20"
            style={{
              backgroundImage:
                "linear-gradient(to right, #1e293b 1px, transparent 1px), linear-gradient(to bottom, #1e293b 1px, transparent 1px)",
              backgroundSize: "40px 40px",
            }}
          />

          <div className="relative z-10 mx-4 flex max-w-md flex-col items-center rounded-2xl border border-slate-800 bg-slate-900/90 px-8 py-7 text-center shadow-2xl backdrop-blur-md">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-sky-500/30 bg-sky-500/10 text-sky-400">
              <Layers className="h-6 w-6" />
            </div>
            <h2 className="text-base font-semibold text-slate-100">
              Interactive Corridor Map Canvas
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              MapLibre GL WebGL container reserved for multi-route polylines,
              severity-coded checkpoints, and the 0–48h corridor weather
              heatmap.
            </p>

            {activeRoute && (
              <div className="mt-4 w-full rounded-lg border border-sky-500/30 bg-sky-950/30 px-3.5 py-2.5 font-mono text-xs text-sky-200">
                Active Selection:{" "}
                <span className="font-semibold text-sky-300">
                  {activeRoute.route_id}
                </span>{" "}
                · {activeRoute.total_distance_miles.toFixed(1)} mi ·{" "}
                {activeRoute.checkpoints.length} checkpoints
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-[11px]">
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-emerald-300">
                Low
              </span>
              <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-amber-300">
                Moderate
              </span>
              <span className="rounded-full border border-orange-500/30 bg-orange-500/10 px-2.5 py-0.5 text-orange-300">
                High
              </span>
              <span className="rounded-full border border-red-500/30 bg-red-500/10 px-2.5 py-0.5 text-red-300">
                Severe
              </span>
              <span className="rounded-full border border-rose-700/60 bg-rose-950/90 px-2.5 py-0.5 text-rose-200">
                No Travel
              </span>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
