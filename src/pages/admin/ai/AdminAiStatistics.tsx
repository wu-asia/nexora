import { useCallback, useEffect, useState, type FormEvent } from "react";
import { adminAiStatistics, type AiStatisticsResult } from "../../../api/admin";
import {
  AiAlert,
  AiCard,
  AiEmpty,
  AiLoading,
  AiPageHeader,
  aiGhostButton,
  aiInput,
  aiLabel,
  formatCount,
} from "../../../components/admin/ai/AiUi";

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
  const [data, setData] = useState<AiStatisticsResult | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [applied, setApplied] = useState({ from: "", to: "" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams();
    if (applied.from) params.set("from", applied.from);
    if (applied.to) params.set("to", applied.to);
    const query = params.toString();
    const result = await adminAiStatistics(query ? `?${query}` : "");
    setLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setData(result);
  }, [applied]);

  useEffect(() => {
    void load();
  }, [load]);

  function apply(event: FormEvent) {
    event.preventDefault();
    setApplied({ from, to });
  }

  const summary = data?.summary;
  const hasData = Boolean(summary && summary.total_requests > 0);

  return (
    <div className="space-y-6">
      <AiPageHeader
        eyebrow="AI · Telemetry"
        title="Usage statistics"
        description="Aggregated request, token and cost telemetry with an optional time range. With no recorded requests the page shows an empty state instead of estimated figures."
      />

      <form onSubmit={apply} noValidate className="grid gap-4 rounded-xl border border-slate-800 bg-slate-900 p-5 sm:grid-cols-3">
        <div>
          <label htmlFor="ai-stats-from" className={aiLabel}>From</label>
          <input id="ai-stats-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={aiInput} />
        </div>
        <div>
          <label htmlFor="ai-stats-to" className={aiLabel}>To</label>
          <input id="ai-stats-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className={aiInput} />
        </div>
        <div className="flex items-end">
          <button type="submit" className={aiGhostButton}>Apply range</button>
        </div>
      </form>

      {error && <AiAlert>{error}</AiAlert>}

      {loading ? (
        <AiLoading label="Loading usage statistics…" />
      ) : !data ? null : (
        <>
          {!hasData ? (
            <AiCard title="Summary">
              <AiEmpty>
                No usage has been recorded for this period. All aggregate figures are derived from
                stored request logs and token usage events — nothing is estimated or prefilled.
              </AiEmpty>
            </AiCard>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label="Total requests" value={formatCount(summary!.total_requests)} />
              <Stat label="Success rate" value={`${summary!.success_rate}%`} />
              <Stat label="Failure rate" value={`${Number((100 - summary!.success_rate).toFixed(2))}%`} />
              <Stat label="Total tokens" value={formatCount(summary!.total_tokens)} />
              <Stat label="Prompt tokens" value={formatCount(summary!.prompt_tokens)} />
              <Stat label="Completion tokens" value={formatCount(summary!.completion_tokens)} />
              <Stat label="Active users" value={formatCount(summary!.active_users)} />
              <Stat label="Avg latency" value={summary!.avg_latency_ms === null ? "—" : `${summary!.avg_latency_ms} ms`} />
            </div>
          )}

          <div className="grid gap-6 lg:grid-cols-2">
            <AiCard title="By model"><BreakdownTable rows={data.by_model} label="By model" /></AiCard>
            <AiCard title="By error category"><BreakdownTable rows={data.by_error_category} label="By error category" /></AiCard>
          </div>
          <AiCard title="By day"><BreakdownTable rows={data.by_day} label="By day" /></AiCard>
        </>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-2 text-xl font-semibold text-slate-100">{value}</p>
    </div>
  );
}
