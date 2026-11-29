import { useEffect, useState } from "react";
import { AlertTriangle, CloudLightning, Compass, Server } from "lucide-react";
import type {
  AnalyzedCheckpoint,
  RouteAnalyzeResponse,
} from "../types/routing";
import RouteCard from "./RouteCard";

interface RouteCardListProps {
  analysis: RouteAnalyzeResponse | null;
  selectedRouteId: string | null;
  isLoading: boolean;
  onSelectRoute: (routeId: string) => void;
  onFocusCheckpoint: (routeId: string, checkpoint: AnalyzedCheckpoint) => void;
}

export default function RouteCardList({
  analysis,
  selectedRouteId,
  isLoading,
  onSelectRoute,
  onFocusCheckpoint,
}: RouteCardListProps) {
  const [showColdStartHint, setShowColdStartHint] = useState(false);

  useEffect(() => {
    if (!isLoading) {
      setShowColdStartHint(false);
      return;
    }

    const timer = window.setTimeout(() => {
      setShowColdStartHint(true);
    }, 5000);

    return () => window.clearTimeout(timer);
  }, [isLoading]);

  const routeCount = analysis?.routes.length ?? 0;

  return (
    <section className="flex flex-1 flex-col rounded-xl border border-slate-800 bg-slate-950/80 p-4 shadow-lg">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <CloudLightning className="h-4 w-4 text-amber-400" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
            Route Alternatives &amp; Risk Ranking
          </h2>
        </div>
        <span className="font-mono text-[11px] text-slate-500">
          {analysis
            ? `${routeCount} route${routeCount === 1 ? "" : "s"}`
            : "Up to 3 routes"}
        </span>
      </div>

      {/* Prominent Red Alert Banner if all routes fail viability */}
      {!isLoading && analysis?.critical_warning && (
        <div
          role="alert"
          className="mb-3 flex items-start gap-2.5 rounded-xl border border-red-500/60 bg-red-950/80 p-3 text-xs text-red-100 shadow-md shadow-red-950/50"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <div>
            <p className="font-semibold uppercase tracking-wide text-red-300">
              Critical Safety Warning
            </p>
            <p className="mt-0.5 leading-relaxed text-red-100/90">
              {analysis.critical_warning}
            </p>
          </div>
        </div>
      )}

      {/* Render Free-Tier Cold-Start Reassurance Banner (shown after 5s of loading) */}
      {isLoading && showColdStartHint && (
        <div
          role="status"
          className="mb-3 flex items-start gap-2 rounded-xl border border-sky-500/35 bg-sky-950/40 px-3 py-2.5 text-[11px] text-sky-200"
        >
          <Server className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-pulse text-sky-400" />
          <p className="leading-relaxed">
            Waking up cloud backend server — the first request after 15 mins of
            inactivity can take ~30 seconds. Subsequent requests are cached and
            instant.
          </p>
        </div>
      )}

      {/* Animated Loading Skeletons for 3 Route Comparison Cards */}
      {isLoading && (
        <div
          className="space-y-3"
          aria-busy="true"
          aria-label="Loading route analysis"
        >
          {[1, 2, 3].map((item) => (
            <div
              key={item}
              className="animate-pulse rounded-xl border border-slate-800 bg-slate-900/70 p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="h-6 w-6 rounded-md bg-slate-800" />
                  <div className="h-4 w-24 rounded bg-slate-800" />
                  {item === 1 && (
                    <div className="h-4 w-24 rounded-full bg-emerald-950/80" />
                  )}
                </div>
                <div className="h-5 w-16 rounded-md bg-slate-800" />
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-slate-800/70 bg-slate-950/60 px-2.5 py-2.5">
                <div className="space-y-1.5">
                  <div className="h-2.5 w-12 rounded bg-slate-800" />
                  <div className="h-3.5 w-16 rounded bg-slate-700/80" />
                </div>
                <div className="space-y-1.5">
                  <div className="h-2.5 w-14 rounded bg-slate-800" />
                  <div className="h-3.5 w-14 rounded bg-slate-700/80" />
                </div>
                <div className="space-y-1.5">
                  <div className="h-2.5 w-12 rounded bg-slate-800" />
                  <div className="h-3.5 w-20 rounded bg-slate-700/80" />
                </div>
              </div>
              <div className="mt-3 space-y-2">
                <div className="h-2.5 w-full rounded-full bg-slate-800" />
                <div className="flex gap-3">
                  <div className="h-2.5 w-16 rounded bg-slate-800" />
                  <div className="h-2.5 w-20 rounded bg-slate-800" />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Empty State */}
      {!isLoading && !analysis && (
        <div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-slate-900/40 px-4 py-10 text-center">
          <Compass className="mb-2 h-6 w-6 text-slate-500" />
          <p className="text-xs font-medium text-slate-300">
            No corridor analyzed yet
          </p>
          <p className="mt-1 max-w-[260px] text-[11px] text-slate-500">
            Select a preset corridor or enter your origin, destination, and load
            weight above to evaluate weather risk.
          </p>
        </div>
      )}

      {/* Ranked Route Cards */}
      {!isLoading && analysis && analysis.routes.length > 0 && (
        <div className="space-y-3">
          {analysis.routes.map((route) => {
            const isRecommended =
              route.route_id === analysis.recommended_route_id;
            return (
              <RouteCard
                key={route.route_id}
                route={route}
                isRecommended={isRecommended}
                isSelected={route.route_id === selectedRouteId}
                recommendationReason={
                  isRecommended ? analysis.recommendation_reason : undefined
                }
                onSelect={onSelectRoute}
                onFocusCheckpoint={onFocusCheckpoint}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}
