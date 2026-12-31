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
  AiPageHeader,
  formatCount,
  formatTimestamp,
} from "../../../components/admin/ai/AiUi";

/**
 * Owner AI Dashboard. Every number comes from the server; with no request
 * data the page renders an explicit empty state instead of inventing stats.
 */
export default function AdminAiDashboard() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [health, setHealth] = useState<AiHealthResult | null>(null);
  const [stats, setStats] = useState<AiStatisticsResult | null>(null);
  const [settings, setSettings] = useState<AiSettingsResult | null>(null);
  const [providers, setProviders] = useState<AiProvider[]>([]);
  const [recentErrors, setRecentErrors] = useState<AiLogEntry[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const [h, s, cfg, p, logs] = await Promise.all([
      adminAiHealth(),
      adminAiStatistics(),
      adminAiSettings(),
      adminAiProviders(),
      adminAiLogs("?limit=5"),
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
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const summary = stats?.summary;
  const total = summary?.total_requests ?? 0;
  const successRate = summary ? summary.success_rate : 0;
  const failureRate = total ? Number((100 - successRate).toFixed(2)) : 0;

  return (
    <div className="space-y-6">
      <AiPageHeader
        title="AI Dashboard"
        description="Live provider health, scheduling state and request telemetry. All figures are read from the server; empty data is shown as an empty state."
        actions={
          <button
            type="button"
            onClick={() => void load()}
            className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800"
          >
            Refresh
          </button>
        }
      />

      {error && <AiAlert>{error}</AiAlert>}

      {loading ? (
        <AiLoading label="Loading AI dashboard…" />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Metric label="Service status" value={health?.status ?? "—"} tone={health?.status} />
            <Metric label="Providers enabled" value={health ? `${health.providers_enabled}/${health.providers_total}` : "—"} />
            <Metric label="Models enabled" value={health ? `${health.models_enabled}/${health.models_total}` : "—"} />
            <Metric label="Keys configured" value={health ? formatCount(health.secrets_configured) : "—"} />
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

          <AiCard title="Request telemetry">
            {total === 0 ? (
              <AiEmpty>
                No AI requests have been recorded yet. Statistics will appear here once the first
                chat request is logged — no sample or estimated numbers are shown.
              </AiEmpty>
            ) : (
              <dl className="grid gap-4 px-5 py-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <dt className="text-xs text-slate-500">Total requests</dt>
                  <dd className="mt-1 text-lg font-semibold text-slate-100">{formatCount(total)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Success rate</dt>
                  <dd className="mt-1 text-lg font-semibold text-emerald-300">{successRate}%</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Failure rate</dt>
                  <dd className="mt-1 text-lg font-semibold text-rose-300">{failureRate}%</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Total tokens</dt>
                  <dd className="mt-1 text-lg font-semibold text-slate-100">
                    {formatCount(summary?.total_tokens ?? 0)}
                  </dd>
                </div>
              </dl>
            )}
          </AiCard>

          <div className="grid gap-6 lg:grid-cols-2">
            <AiCard title="Provider status" aside={<Link to="/admin/ai/providers" className="text-xs text-brand-300 hover:underline">Manage →</Link>}>
              {providers.length === 0 ? (
                <AiEmpty>No providers are configured yet. Add the NJFU AI Hub provider to get started.</AiEmpty>
              ) : (
                <ul className="divide-y divide-slate-800">
                  {providers.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                      <div>
                        <p className="font-medium text-slate-100">{p.display_name || p.name}</p>
                        <p className="mt-0.5 font-mono text-xs text-slate-500">{p.base_url}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <AiBadge tone={p.enabled ? "good" : "warn"}>{p.enabled ? "Enabled" : "Disabled"}</AiBadge>
                        <AiBadge tone={p.secret ? "good" : "neutral"}>{p.secret ? "Key set" : "No key"}</AiBadge>
                      </div>
                    </li>
                  ))}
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

function Metric({ label, value, tone }: { label: string; value: string; tone?: string }) {
  const colour =
    tone === "ready"
      ? "text-emerald-300"
      : tone === "degraded"
        ? "text-amber-300"
        : tone === "disabled"
          ? "text-rose-300"
          : "text-slate-100";
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={`mt-2 text-xl font-semibold capitalize ${colour}`}>{value}</p>
    </div>
  );
}
