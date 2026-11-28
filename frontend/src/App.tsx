import {
  CloudLightning,
  Compass,
  Layers,
  MapPin,
  ShieldCheck,
  SlidersHorizontal,
  Truck,
} from "lucide-react";
import { API_BASE_URL } from "./api/routes";

export default function App() {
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
          {/* Dispatch Parameters Placeholder */}
          <section className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 text-sky-400" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Route Parameters
                </h2>
              </div>
              <span className="font-mono text-[11px] text-slate-500">
                25 mi default
              </span>
            </div>
            <div className="rounded-lg border border-dashed border-slate-800 bg-slate-900/40 px-4 py-6 text-center">
              <MapPin className="mx-auto mb-2 h-5 w-5 text-slate-500" />
              <p className="text-xs font-medium text-slate-300">
                Origin, destination, departure &amp; load weight form
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Ready to connect to <code className="text-sky-400">analyzeRoutes()</code>
              </p>
            </div>
          </section>

          {/* Route Comparison & Risk Breakdown Placeholder */}
          <section className="flex flex-1 flex-col rounded-xl border border-slate-800 bg-slate-950/70 p-4">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CloudLightning className="h-4 w-4 text-amber-400" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Route Alternatives &amp; Risk Ranking
                </h2>
              </div>
              <span className="font-mono text-[11px] text-slate-500">
                Up to 3 routes
              </span>
            </div>
            <div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-slate-900/40 px-4 py-10 text-center">
              <Compass className="mb-2 h-6 w-6 text-slate-500" />
              <p className="text-xs font-medium text-slate-300">
                No corridor analyzed yet
              </p>
              <p className="mt-1 max-w-[260px] text-[11px] text-slate-500">
                Ranked route cards, load-override warnings, and checkpoint risk breakdowns will appear here.
              </p>
            </div>
          </section>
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
              severity-coded checkpoints, and the 0–48h corridor weather heatmap.
            </p>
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
              <span className="rounded-full border border-fuchsia-500/30 bg-fuchsia-500/10 px-2.5 py-0.5 text-fuchsia-300">
                No Travel
              </span>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

