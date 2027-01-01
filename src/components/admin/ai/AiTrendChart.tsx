import type { AiTrendPoint } from "../../../api/admin";
import { AiEmpty, formatCount } from "./AiUi";

export type TrendMetric =
  | "requests"
  | "total_tokens"
  | "success_rate"
  | "avg_latency_ms"
  | "failures";

const METRICS: Array<{ key: TrendMetric; label: string; unit: string }> = [
  { key: "requests", label: "Requests", unit: "requests" },
  { key: "total_tokens", label: "Tokens", unit: "tokens" },
  { key: "success_rate", label: "Success rate", unit: "%" },
  { key: "avg_latency_ms", label: "Avg latency", unit: "ms" },
  { key: "failures", label: "Failures", unit: "failures" },
];

function valueOf(point: AiTrendPoint, metric: TrendMetric): number | null {
  const raw = point[metric];
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return null;
  return raw;
}

/**
 * Dependency-free SVG trend chart for Owner AI telemetry.
 *
 * Guards against empty series, malformed numbers, zero-scale days and very
 * large ranges (callers pass already aggregated daily buckets). Every bar is
 * labelled with its exact value so the chart stays readable without tooltips.
 */
export default function AiTrendChart({
  points,
  metric,
  onMetricChange,
}: {
  points: AiTrendPoint[];
  metric: TrendMetric;
  onMetricChange?: (metric: TrendMetric) => void;
}) {
  const safePoints = Array.isArray(points) ? points.slice(-31) : [];
  const activeMetric = METRICS.find((m) => m.key === metric) ?? METRICS[0];
  const values = safePoints.map((p) => valueOf(p, activeMetric.key));
  const max = Math.max(0, ...values.map((v) => v ?? 0));
  const nonZero = values.some((v) => v !== null && v > 0);

  return (
    <div className="px-5 py-4">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {METRICS.map((m) => (
          <button
            key={m.key}
            type="button"
            onClick={() => onMetricChange?.(m.key)}
            aria-pressed={m.key === activeMetric.key}
            className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
              m.key === activeMetric.key
                ? "border-brand-500/60 bg-brand-500/20 text-brand-200"
                : "border-slate-700 text-slate-400 hover:bg-slate-800"
            }`}
          >
            {m.label}
          </button>
        ))}
        <span className="ml-auto text-xs text-slate-500">UTC days · {activeMetric.unit}</span>
      </div>

      {safePoints.length === 0 || !nonZero ? (
        <AiEmpty>
          No {activeMetric.label.toLowerCase()} data for this period. Trend bars are drawn only
          from recorded request logs — missing values are never invented.
        </AiEmpty>
      ) : (
        <figure className="w-full overflow-x-auto" aria-label={`Daily ${activeMetric.label} trend`}>
          <svg
            viewBox={`0 0 ${Math.max(320, safePoints.length * 44)} 180`}
            className="min-w-[320px] w-full"
            role="img"
            aria-label={`Daily ${activeMetric.label} trend`}
          >
            <title>{`Daily ${activeMetric.label} (UTC)`}</title>
            <line x1="0" y1="140" x2={Math.max(320, safePoints.length * 44)} y2="140" stroke="#334155" strokeWidth="1" />
            {safePoints.map((point, index) => {
              const value = values[index] ?? 0;
              const height = max > 0 ? Math.max(2, Math.round((value / max) * 112)) : 0;
              const x = index * 44 + 8;
              return (
                <g key={`${point.day}-${index}`}>
                  <rect
                    x={x}
                    y={140 - height}
                    width="28"
                    height={height}
                    rx="3"
                    fill={activeMetric.key === "failures" ? "#fb7185" : "#c69a6b"}
                  />
                  <text x={x + 14} y={132 - height} textAnchor="middle" fontSize="9" fill="#cbd5e1">
                    {activeMetric.key === "avg_latency_ms"
                      ? formatCount(Math.round(value))
                      : activeMetric.key === "success_rate"
                        ? `${value}%`
                        : formatCount(Math.round(value))}
                  </text>
                  <text x={x + 14} y="158" textAnchor="middle" fontSize="9" fill="#64748b">
                    {String(point.day).slice(5)}
                  </text>
                </g>
              );
            })}
          </svg>
          <figcaption className="mt-2 text-xs text-slate-500">
            Aggregated from ai_request_logs by UTC day; null latency measurements are excluded.
          </figcaption>
        </figure>
      )}
    </div>
  );
}
