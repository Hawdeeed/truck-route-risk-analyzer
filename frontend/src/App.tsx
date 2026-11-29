import { useRef, useState } from "react";
import { ShieldCheck, Truck } from "lucide-react";
import { API_BASE_URL, ApiError, analyzeRoutes } from "./api/routes";
import DispatchForm from "./components/DispatchForm";
import RouteCardList from "./components/RouteCardList";
import RouteMap from "./components/RouteMap";
import type {
  AnalyzedCheckpoint,
  RouteAnalyzeRequest,
  RouteAnalyzeResponse,
} from "./types/routing";

export interface FocusedCheckpointTarget {
  routeId: string;
  checkpoint: AnalyzedCheckpoint;
  nonce: number;
}

export interface DispatchErrorState {
  title: string;
  message: string;
  status?: number;
}

function formatApiError(err: ApiError): DispatchErrorState {
  if (err.status === 0) {
    return {
      title: "Backend Connection Failed",
      message: err.message,
      status: 0,
    };
  }
  if (err.status === 422 || err.errorCode === "unreachable_route") {
    return {
      title: "Unreachable Corridor",
      message: err.message,
      status: err.status,
    };
  }
  if (err.status === 504 || err.errorCode?.endsWith("_timeout")) {
    return {
      title: "Upstream Service Timed Out",
      message: err.message,
      status: err.status,
    };
  }
  if (err.status === 502) {
    return {
      title: "Upstream Service Unavailable",
      message: err.message,
      status: err.status,
    };
  }
  if (err.errorCode === "address_not_found") {
    return {
      title: "Location Not Found",
      message: err.message,
      status: err.status,
    };
  }
  return {
    title: "Invalid Request Parameters",
    message: err.message,
    status: err.status,
  };
}

export default function App() {
  const [analysis, setAnalysis] = useState<RouteAnalyzeResponse | null>(null);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [focusedCheckpoint, setFocusedCheckpoint] =
    useState<FocusedCheckpointTarget | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<DispatchErrorState | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  async function handleAnalyze(payload: RouteAnalyzeRequest) {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError(null);
    setFocusedCheckpoint(null);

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
        setError(formatApiError(err));
      } else {
        setError({
          title: "Unexpected Error",
          message: "An unexpected error occurred while analyzing routes.",
        });
      }
    } finally {
      if (abortControllerRef.current === controller) {
        setIsLoading(false);
      }
    }
  }

  function handleFocusCheckpoint(
    routeId: string,
    checkpoint: AnalyzedCheckpoint,
  ) {
    setSelectedRouteId(routeId);
    setFocusedCheckpoint({ routeId, checkpoint, nonce: Date.now() });
  }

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
            onFocusCheckpoint={handleFocusCheckpoint}
          />
        </aside>

        {/* Right Full-Height Interactive Map Canvas */}
        <main className="relative min-h-[380px] flex-1 overflow-hidden bg-slate-950">
          <RouteMap
            analysis={analysis}
            selectedRouteId={selectedRouteId}
            focusedCheckpoint={focusedCheckpoint}
            onSelectRoute={setSelectedRouteId}
          />
        </main>
      </div>
    </div>
  );
}
