import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  adminAiHealth,
  adminAiLogs,
  adminAiProviders,
  adminAiSettings,
  adminAiStatistics,
  type AiHealthResult,
  type AiLogEntry,
  type AiProvider,
  type AiSettingsResult,
  type AiStatisticsResult,
} from "../../../api/admin";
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
  formatTimestamp,
  type AiRangePreset,
} from "../../../components/admin/ai/AiUi";
import AiTrendChart, { type TrendMetric } from "../../../components/admin/ai/AiTrendChart";

/**
 * Owner AI Operations Dashboard. Every number comes from the server; with no
 * request data the page renders an explicit empty state instead of inventing
 * statistics. All ranges use UTC to match the SQLite ledger timestamps.
 */
export default function AdminAiDashboard() {
  const [preset, setPreset] = useState<AiRangePreset>("7d");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [applied, setApplied] = useState({ preset: "7d" as AiRangePreset, from: "", to: "" });
  const [metric, setMetric] = useState<TrendMetric>("requests");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [health, setHealth] = useState<AiHealthResult | null>(null);
  const [stats, setStats] = useState<AiStatisticsResult | null>(null);
  const [settings, setSettings] = useState<AiSettingsResult | null>(null);
  const [providers, setProviders] = useState<AiProvider[]>([]);
  const [recentErrors, setRecentErrors] = useState<AiLogEntry[]>([]);

  const rangeQuery = useCallback(() => {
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
    const rq = rangeQuery();
    const [h, s, cfg, p, logs] = await Promise.all([
      adminAiHealth(),
      adminAiStatistics(rq),
      adminAiSettings(),
      adminAiProviders(),
      adminAiLogs("?page_size=10"),
    ]);
    const failed = [h, s, cfg, p, logs].find((r) => !r.ok);
    if (failed && !failed.ok) {
      setError(failed.message);
      setLoading(false);
      return;
    }
    if (h.ok) setHealth(h);
    if (s.ok) setStats(s);
    if (cfg.ok) setSettings(cfg);
    if (p.ok) setProviders(p.providers);
    if (logs.ok) setRecentErrors(logs.logs.filter((l) => l.status !== "success").slice(0, 5));
    setLoading(false);
  }, [rangeQuery]);

  useEffect(() => {
    void load();
  }, [load]);

  function applyRange(nextPreset = preset) {
    setApplied({ preset: nextPreset, from, to });
  }

  const summary = stats?.summary;
  const total = summary?.total_requests ?? 0;
  const successRate = summary ? summary.success_rate : 0;
  const period = stats?.period;
  const latency = (value: number | null | undefined) =>
    value === null || value === undefined ? "—" : `${formatCount(value)} ms`;

  return (
    <div className="space-y-6">
      <AiPageHeader
        title="AI Dashboard"
        description="Live operator overview: request volume, token usage, latency distribution, provider health and anomalies. Every figure is read from the server; empty data is shown as an empty state."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link to="/admin/ai/users" className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800">
              User quotas →
            </Link>
            <button
              type="button"
              onClick={() => void load()}
              className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800"
            >
              Refresh
            </button>
          </div>
        }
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
        onApply={() => applyRange()}
      />

      {error && <AiAlert>{error}</AiAlert>}

      {loading ? (
        <AiLoading label="Loading AI dashboard…" />
      ) : (
        <>
          <p className="text-xs text-slate-500">
            Range: {period?.from || "earliest"} → {period?.to || "latest"} · Timezone: {period?.timezone || "UTC"}
            {period?.basis ? ` · ${period.basis}` : ""}
          </p>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <AiMetric label="Service status" value={health?.status ?? "—"} tone={health?.status === "ready" ? "good" : health?.status === "disabled" ? "bad" : "warn"} />
            <AiMetric label="Total requests" value={formatCount(total)} />
            <AiMetric label="Success rate" value={total ? `${successRate}%` : "—"} tone={total ? "good" : "neutral"} />
            <AiMetric label="Total tokens" value={formatCount(summary?.total_tokens ?? 0)} />
          </div>

          <AiCard title="Request telemetry">
            {total === 0 ? (
              <AiEmpty>
                No AI requests have been recorded yet. Statistics will appear here once the first
                chat request is logged — no sample or estimated numbers are shown.
              </AiEmpty>
            ) : (
              <>
                <dl className="grid gap-4 px-5 py-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  <Telemetry label="Successes" value={formatCount(summary?.success_count ?? 0)} />
                  <Telemetry label="Failed requests" value={formatCount(summary?.failed_count ?? 0)} />
                  <Telemetry label="Timeouts" value={formatCount(summary?.timeout_count ?? 0)} />
                  <Telemetry label="Cancelled by user" value={formatCount(summary?.cancelled_count ?? 0)} />
                  <Telemetry label="Prompt tokens" value={formatCount(summary?.prompt_tokens ?? 0)} />
                  <Telemetry label="Completion tokens" value={formatCount(summary?.completion_tokens ?? 0)} />
                  <Telemetry label="Avg latency" value={latency(summary?.avg_latency_ms)} />
                  <Telemetry label="P50 / P95 latency" value={`${latency(summary?.p50_latency_ms)} / ${latency(summary?.p95_latency_ms)}`} />
                </dl>
                {summary?.token_basis_consistent === false && (
                  <p className="px-5 pb-4 text-xs text-amber-300">
                    Request-log tokens ({formatCount(summary.total_tokens)}) differ from usage ledger
                    tokens ({formatCount(summary.usage_event_tokens ?? 0)}). Review retries or ledger reconciliation.
                  </p>
                )}
              </>
            )}
          </AiCard>

          <div className="grid gap-6 lg:grid-cols-2">
            <AiCard title="Daily trend" aside={<span className="text-xs text-slate-500">{total ? `${formatCount(total)} requests` : "No data"}</span>}>
              <AiTrendChart points={stats?.trend ?? []} metric={metric} onMetricChange={setMetric} />
            </AiCard>

            <AiCard title="Anomalies & stability" aside={<Link to="/admin/ai/logs" className="text-xs text-brand-300 hover:underline">All logs →</Link>}>
              {!stats?.anomalies || stats.anomalies.length === 0 ? (
                <AiEmpty>No anomaly categories for this period.</AiEmpty>
              ) : (
                <ul className="divide-y divide-slate-800">
                  {stats.anomalies.map((a) => (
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
          </div>

          <AiCard title="Routing" aside={<Link to="/admin/ai/routing" className="text-xs text-brand-300 hover:underline">Configure →</Link>}>
            <dl className="grid gap-4 px-5 py-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-xs text-slate-500">Default model</dt>
                <dd className="mt-1 font-mono text-slate-100">
                  {settings?.resolved?.default_model?.model_id ?? "Not configured"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Fallback model</dt>
                <dd className="mt-1 font-mono text-slate-100">
                  {settings?.resolved?.fallback_model?.model_id ?? "Not configured"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Global AI switch</dt>
                <dd className="mt-1">
                  <AiBadge tone={health?.chat_enabled ? "good" : "warn"}>
                    {health?.chat_enabled ? "Enabled" : "Disabled"}
                  </AiBadge>
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Scheduling</dt>
                <dd className="mt-1">
                  <AiBadge tone={health?.scheduling_enabled ? "good" : "warn"}>
                    {health?.scheduling_enabled ? "Active" : "Inactive"}
                  </AiBadge>
                </dd>
              </div>
            </dl>
          </AiCard>

          <div className="grid gap-6 lg:grid-cols-2">
            <AiCard title="Provider health" aside={<Link to="/admin/ai/providers" className="text-xs text-brand-300 hover:underline">Manage →</Link>}>
              {providers.length === 0 ? (
                <AiEmpty>No providers are configured yet. Add the NJFU AI Hub provider to get started.</AiEmpty>
              ) : (
                <ul className="divide-y divide-slate-800">
                  {providers.map((p) => {
                    const h = health?.providers?.find((entry) => entry.id === p.id);
                    const stateLabel = h?.state === "insufficient_data"
                      ? "Insufficient data"
                      : h?.state === "config_incomplete"
                        ? "Config incomplete"
                        : h?.state ?? (p.enabled ? "Enabled" : "Disabled");
                    return (
                      <li key={p.id} className="px-5 py-3 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-medium text-slate-100">{p.display_name || p.name}</p>
                          <div className="flex items-center gap-2">
                            <AiBadge tone={h?.state === "healthy" ? "good" : h?.state === "degraded" ? "warn" : "neutral"}>
                              {stateLabel}
                            </AiBadge>
                            <AiBadge tone={p.secret ? "good" : "warn"}>{p.secret ? "Key set" : "No key"}</AiBadge>
                          </div>
                        </div>
                        <p className="mt-1 font-mono text-xs text-slate-500">{p.base_url}</p>
                        {h && (
                          <p className="mt-1 text-xs text-slate-400">
                            7d success: {h.success_rate === null ? "—" : `${h.success_rate}%`} · avg: {latency(h.avg_latency_ms)} ·
                            last success: {formatTimestamp(h.last_success_at)} · last error: {h.last_error_category ?? "—"}
                            {h.persistent_issue ? " · persistent issue" : ""}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </AiCard>

            <AiCard title="Recent errors" aside={<Link to="/admin/ai/logs" className="text-xs text-brand-300 hover:underline">All logs →</Link>}>
              {recentErrors.length === 0 ? (
                <AiEmpty>No failed requests in the most recent log entries.</AiEmpty>
              ) : (
                <ul className="divide-y divide-slate-800">
                  {recentErrors.map((log) => (
                    <li key={log.id} className="px-5 py-3 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-xs text-rose-300">
                          {log.error_code || log.error_category || log.status || "failed"}
                        </span>
                        <span className="text-xs text-slate-500">{formatTimestamp(log.created_at)}</span>
                      </div>
                      <p className="mt-1 text-xs text-slate-400">
                        HTTP {log.http_status ?? "—"} ·{" "}
                        {/* A failed attempt without a response has no HTTP
                            status and (before the telemetry fix) no measured
                            latency; never render a missing value as 0. */}
                        {log.latency_ms ?? "—"} ms
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </AiCard>
          </div>
        </>
      )}
    </div>
  );
}

function Telemetry({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-1 text-base font-semibold text-slate-100">{value}</dd>
    </div>
  );
}
