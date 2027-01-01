import { useCallback, useEffect, useState } from "react";
import { adminAiStatistics, type AiStatisticsResult } from "../../../api/admin";
import {
  AiAlert,
  AiBadge,
  AiCard,
  AiEmpty,
  AiLoading,
  AiMetric,
  AiPageHeader,
  AiRangeSelector,
  formatCount,
  type AiRangePreset,
} from "../../../components/admin/ai/AiUi";
import AiTrendChart, { type TrendMetric } from "../../../components/admin/ai/AiTrendChart";

type Breakdown = Array<Record<string, unknown>>;

function cell(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return formatCount(value);
  return String(value);
}

function BreakdownTable({ rows, label }: { rows: Breakdown; label: string }) {
  if (rows.length === 0) return <AiEmpty>No {label.toLowerCase()} data for this period.</AiEmpty>;
  const keys = Object.keys(rows[0]);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[420px] text-left text-sm">
        <thead className="bg-slate-950/60 text-xs uppercase tracking-wide text-slate-500">
          <tr>
            {keys.map((k) => <th scope="col" key={k} className="px-4 py-3 font-medium">{k.replace(/_/g, " ")}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800">
          {rows.map((row, index) => (
            <tr key={index}>
              {keys.map((k) => (
                <td key={k} className="px-4 py-3 text-xs text-slate-300">{cell(row[k])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function AdminAiStatistics() {
  const [preset, setPreset] = useState<AiRangePreset>("30d");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [applied, setApplied] = useState({ preset: "30d" as AiRangePreset, from: "", to: "" });
  const [metric, setMetric] = useState<TrendMetric>("total_tokens");
  const [data, setData] = useState<AiStatisticsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const query = useCallback(() => {
    const params = new URLSearchParams();
    if (applied.preset !== "custom" && applied.preset !== "all") {
      params.set("range", applied.preset);
    }
    if (applied.preset === "custom") {
      if (applied.from) params.set("from", applied.from);
      if (applied.to) params.set("to", applied.to);
    }
    const q = params.toString();
    return q ? `?${q}` : "";
  }, [applied]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const result = await adminAiStatistics(query());
    setLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setData(result);
  }, [query]);

  useEffect(() => {
    void load();
  }, [load]);

  function applyRange() {
    setApplied({ preset, from, to });
  }

  const summary = data?.summary;
  const hasData = Boolean(summary && summary.total_requests > 0);
  const latency = (value: number | null | undefined) =>
    value === null || value === undefined ? "—" : `${formatCount(value)} ms`;

  return (
    <div className="space-y-6">
      <AiPageHeader
        eyebrow="AI · Telemetry"
        title="Usage statistics"
        description="Aggregated request, token, latency and anomaly telemetry with UTC time presets. With no recorded requests the page shows an empty state instead of estimated figures."
      />

      <AiRangeSelector
        preset={preset}
        from={from}
        to={to}
        onPreset={(value) => {
          setPreset(value);
          if (value !== "custom") setApplied({ preset: value, from: "", to: "" });
        }}
        onFrom={setFrom}
        onTo={setTo}
        onApply={applyRange}
      />

      {error && <AiAlert>{error}</AiAlert>}

      {loading ? (
        <AiLoading label="Loading usage statistics…" />
      ) : !data ? null : (
        <>
          <p className="text-xs text-slate-500">
            Range: {data.period.from || "earliest"} → {data.period.to || "latest"} · Timezone: {data.period.timezone}
            {data.period.basis ? ` · ${data.period.basis}` : ""}
          </p>

          {!hasData ? (
            <AiCard title="Summary">
              <AiEmpty>
                No usage has been recorded for this period. All aggregate figures are derived from
                stored request logs and token usage events — nothing is estimated or prefilled.
              </AiEmpty>
            </AiCard>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <AiMetric label="Total requests" value={formatCount(summary!.total_requests)} />
              <AiMetric label="Success rate" value={`${summary!.success_rate}%`} tone="good" />
              <AiMetric label="Failure rate" value={`${Number((100 - summary!.success_rate).toFixed(2))}%`} />
              <AiMetric label="Total tokens" value={formatCount(summary!.total_tokens)} />
              <AiMetric label="Prompt tokens" value={formatCount(summary!.prompt_tokens)} />
              <AiMetric label="Completion tokens" value={formatCount(summary!.completion_tokens)} />
              <AiMetric label="Active users" value={formatCount(summary!.active_users)} />
              <AiMetric label="Avg / P50 / P95 latency" value={`${latency(summary!.avg_latency_ms)} / ${latency(summary!.p50_latency_ms)} / ${latency(summary!.p95_latency_ms)}`} />
              <AiMetric label="Timeouts" value={formatCount(summary!.timeout_count)} tone="warn" />
              <AiMetric label="Cancelled" value={formatCount(summary!.cancelled_count)} />
              <AiMetric label="Usage-event tokens" value={formatCount(summary!.usage_event_tokens ?? 0)} />
              <AiMetric
                label="Ledger consistency"
                value={summary!.token_basis_consistent === false ? "Mismatch" : "Consistent"}
                tone={summary!.token_basis_consistent === false ? "bad" : "good"}
              />
            </div>
          )}

          <AiCard title="Daily trend" aside={<span className="text-xs text-slate-500">UTC aggregation</span>}>
            <AiTrendChart points={data.trend ?? []} metric={metric} onMetricChange={setMetric} />
          </AiCard>

          <AiCard title="Anomaly breakdown">
            {!data.anomalies || data.anomalies.length === 0 ? (
              <AiEmpty>No anomaly categories for this period.</AiEmpty>
            ) : (
              <ul className="divide-y divide-slate-800">
                {data.anomalies.map((a) => (
                  <li key={a.key} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                    <div>
                      <p className="text-slate-200">{a.label}</p>
                      <p className="text-xs text-slate-500">
                        {a.provider_fault ? "Provider-side" : "Non-provider"} ·{" "}
                        {a.recoverable ? "Recoverable" : "Action required"}
                      </p>
                    </div>
                    <AiBadge tone={a.provider_fault ? "bad" : "neutral"}>{formatCount(a.count)}</AiBadge>
                  </li>
                ))}
              </ul>
            )}
          </AiCard>

          <div className="grid gap-6 lg:grid-cols-2">
            <AiCard title="By model"><BreakdownTable rows={data.by_model} label="By model" /></AiCard>
            <AiCard title="By error category"><BreakdownTable rows={data.by_error_category} label="By error category" /></AiCard>
          </div>
          <AiCard title="By day (usage ledger)"><BreakdownTable rows={data.by_day} label="By day" /></AiCard>
        </>
      )}
    </div>
  );
}
