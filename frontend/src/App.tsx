import { useRef, useState } from "react";
import { Truck } from "lucide-react";
import { ApiError, analyzeRoutes } from "./api/routes";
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
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#09090B] text-[#FAFAFA]">
      {/* Monochrome Base Header */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-[#27272A] bg-[#09090B] px-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex items-center gap-2">
            <Truck className="h-4 w-4 shrink-0 text-[#FAFAFA]" />
            <h1 className="text-sm font-semibold tracking-tight text-[#FAFAFA]">
              RouteGuard
            </h1>
          </div>
          <span className="h-3.5 w-px bg-[#27272A]" aria-hidden="true" />
          <p className="truncate text-xs text-[#71717A]">
            Weather-Aware Truck Route Dispatch
          </p>
        </div>
      </header>

      {/* Two-Column Main Workspace */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Left Fixed-Width Scrollable Sidebar */}
        <aside className="dispatch-scroll flex w-full shrink-0 flex-col overflow-y-auto border-b border-[#27272A] bg-[#111114] lg:h-full lg:w-[420px] lg:border-r lg:border-b-0">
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
        <main className="relative min-h-[380px] flex-1 overflow-hidden bg-[#09090B]">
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
