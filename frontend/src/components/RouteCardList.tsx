import { useEffect, useState } from "react";
import { AlertTriangle, Server } from "lucide-react";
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
    <section className="flex flex-1 flex-col p-4">
      <div className="mb-3.5 flex items-baseline justify-between">
        <h2 className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#71717A]">
          Route Alternatives
        </h2>
        <span className="font-mono text-[11px] tabular-nums text-[#71717A]">
          {analysis
            ? `${routeCount} route${routeCount === 1 ? "" : "s"}`
            : "Up to 3"}
        </span>
      </div>

      {/* Prominent Red Alert Banner if all routes fail viability */}
      {!isLoading && analysis?.critical_warning && (
        <div
          role="alert"
          className="mb-3.5 flex items-start gap-2.5 rounded-md border border-red-500/45 bg-red-950/45 p-3 text-xs text-red-100"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <div>
            <p className="font-medium uppercase tracking-wide text-red-300">
              Critical Safety Warning
            </p>
            <p className="mt-0.5 leading-snug text-red-100/90">
              {analysis.critical_warning}
            </p>
          </div>
        </div>
      )}

      {/* Render Free-Tier Cold-Start Reassurance Banner (shown after 5s of loading) */}
      {isLoading && showColdStartHint && (
        <div
          role="status"
          className="mb-3.5 flex items-start gap-2 rounded-md border border-[#27272A] bg-[#141418] px-3 py-2.5 text-[11px] text-[#A1A1AA]"
        >
          <Server className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#71717A]" />
          <p className="leading-snug">
            Waking up cloud backend — the first request after 15 mins of idle
            time can take ~30 seconds. Subsequent requests are cached.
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
              className="animate-pulse overflow-hidden rounded-md border border-[#27272A] bg-[#141418]"
            >
              <div className="p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="h-4 w-5 rounded bg-[#27272A]" />
                    <div className="h-4 w-20 rounded bg-[#27272A]" />
                  </div>
                  <div className="h-4 w-14 rounded bg-[#27272A]" />
                </div>
                <div className="mt-3 h-1.5 w-full rounded-[2px] bg-[#27272A]" />
              </div>
              <div className="grid grid-cols-3 gap-2 border-t border-[#27272A] bg-[#111114]/60 px-3 py-2">
                <div className="h-6 rounded bg-[#18181B]" />
                <div className="h-6 rounded bg-[#18181B]" />
                <div className="h-6 rounded bg-[#18181B]" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Clean Empty State */}
      {!isLoading && !analysis && (
        <div className="flex flex-1 flex-col items-center justify-center rounded-md border border-dashed border-[#27272A] bg-[#141418]/50 px-4 py-10 text-center">
          <p className="text-xs font-medium text-[#D4D4D8]">
            No corridor analyzed
          </p>
          <p className="mt-1 max-w-[260px] text-[11px] leading-snug text-[#71717A]">
            Enter an origin, destination, and load weight above to evaluate
            route alternatives and ETA weather risk.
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
