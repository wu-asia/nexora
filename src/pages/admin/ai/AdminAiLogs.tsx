import { useCallback, useEffect, useState, type FormEvent } from "react";
import { adminAiLogs, adminAiProviders, type AiLogEntry, type AiProvider } from "../../../api/admin";
import {
  AiAlert,
  AiBadge,
  AiCard,
  AiEmpty,
  AiLoading,
  AiPageHeader,
  aiGhostButton,
  aiInput,
  aiLabel,
  formatCount,
  formatTimestamp,
} from "../../../components/admin/ai/AiUi";

const STATUSES = ["", "success", "failed", "timeout", "cancelled"];

export default function AdminAiLogs() {
  const [logs, setLogs] = useState<AiLogEntry[]>([]);
  const [providers, setProviders] = useState<AiProvider[]>([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 25, total: 0, totalPages: 1 });
  const [status, setStatus] = useState("");
  const [streaming, setStreaming] = useState("");
  const [providerId, setProviderId] = useState("");
  const [userId, setUserId] = useState("");
  const [requestId, setRequestId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [applied, setApplied] = useState({
    status: "", streaming: "", providerId: "", userId: "", requestId: "", from: "", to: "", page: 1,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    void adminAiProviders().then((result) => {
      if (result.ok) setProviders(result.providers);
    });
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams();
    params.set("page", String(applied.page));
    params.set("page_size", "25");
    if (applied.status) params.set("status", applied.status);
    if (applied.streaming) params.set("streaming", applied.streaming);
    if (applied.providerId) params.set("provider_id", applied.providerId);
    if (applied.userId) params.set("user_id", applied.userId);
    if (applied.requestId) params.set("request_id", applied.requestId);
    if (applied.from) params.set("from", applied.from);
    if (applied.to) params.set("to", applied.to);
    const result = await adminAiLogs(`?${params.toString()}`);
    setLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setLogs(result.logs);
    setPagination(result.pagination);
  }, [applied]);

  useEffect(() => {
    void load();
  }, [load]);

  function apply(event: FormEvent) {
    event.preventDefault();
    setApplied({
      status, streaming, providerId, userId, requestId: requestId.trim(), from, to, page: 1,
    });
  }

  function goTo(page: number) {
    setApplied((prev) => ({ ...prev, page }));
  }

  return (
    <div className="space-y-6">
      <AiPageHeader
        eyebrow="AI · Telemetry"
        title="Request logs"
        description="Paginated upstream request records with desensitised operator fields. The server uses an explicit field allowlist, so keys, sessions, CSRF tokens and conversation bodies can never appear here."
      />

      <form onSubmit={apply} noValidate className="grid gap-4 rounded-xl border border-slate-800 bg-slate-900 p-5 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label htmlFor="ai-log-status" className={aiLabel}>Status</label>
          <select id="ai-log-status" value={status} onChange={(e) => setStatus(e.target.value)} className={aiInput}>
            {STATUSES.map((s) => <option key={s} value={s}>{s || "All statuses"}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="ai-log-streaming" className={aiLabel}>Request type</label>
          <select id="ai-log-streaming" value={streaming} onChange={(e) => setStreaming(e.target.value)} className={aiInput}>
            <option value="">All types</option>
            <option value="false">Standard</option>
            <option value="true">Streaming (SSE)</option>
          </select>
        </div>
        <div>
          <label htmlFor="ai-log-provider" className={aiLabel}>Provider</label>
          <select id="ai-log-provider" value={providerId} onChange={(e) => setProviderId(e.target.value)} className={aiInput}>
            <option value="">All providers</option>
            {providers.map((p) => <option key={p.id} value={p.id}>{p.display_name || p.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="ai-log-user" className={aiLabel}>User ID</label>
          <input id="ai-log-user" type="number" min="1" value={userId} onChange={(e) => setUserId(e.target.value)} placeholder="e.g. 12" className={aiInput} />
        </div>
        <div>
          <label htmlFor="ai-log-request-id" className={aiLabel}>Request ID (exact)</label>
          <input id="ai-log-request-id" type="text" value={requestId} onChange={(e) => setRequestId(e.target.value)} placeholder="Exact request_id" className={aiInput} />
        </div>
        <div>
          <label htmlFor="ai-log-from" className={aiLabel}>From (UTC)</label>
          <input id="ai-log-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={aiInput} />
        </div>
        <div>
          <label htmlFor="ai-log-to" className={aiLabel}>To (UTC)</label>
          <input id="ai-log-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className={aiInput} />
        </div>
        <div className="flex items-end">
          <button type="submit" className={aiGhostButton}>Apply filters</button>
        </div>
      </form>

      {error && <AiAlert>{error}</AiAlert>}

      <AiCard
        title="Requests"
        aside={<span className="text-xs text-slate-500">{loading ? "Loading…" : `${formatCount(pagination.total)} records`}</span>}
      >
        {loading ? (
          <AiLoading label="Loading request logs…" />
        ) : logs.length === 0 ? (
          <AiEmpty>No request logs match the current filters. Logs appear once AI chat requests are made.</AiEmpty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1080px] text-left text-sm">
              <thead className="bg-slate-950/60 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">Time (UTC)</th>
                  <th scope="col" className="px-4 py-3 font-medium">Request ID</th>
                  <th scope="col" className="px-4 py-3 font-medium">User</th>
                  <th scope="col" className="px-4 py-3 font-medium">Provider</th>
                  <th scope="col" className="px-4 py-3 font-medium">Model</th>
                  <th scope="col" className="px-4 py-3 font-medium">Type</th>
                  <th scope="col" className="px-4 py-3 font-medium">Status</th>
                  <th scope="col" className="px-4 py-3 font-medium">HTTP</th>
                  <th scope="col" className="px-4 py-3 font-medium">Error</th>
                  <th scope="col" className="px-4 py-3 font-medium">Tokens</th>
                  <th scope="col" className="px-4 py-3 font-medium">Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {logs.map((log) => (
                  <tr key={log.id}>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-400">{formatTimestamp(log.created_at)}</td>
                    <td className="max-w-[160px] truncate px-4 py-3 font-mono text-xs text-slate-400" title={log.request_id ?? undefined}>
                      {log.request_id ?? "—"}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-400">{log.user_ref ?? "—"}</td>
                    <td className="px-4 py-3 text-xs text-slate-300">{log.provider_name ?? "—"}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-300">{log.model_name ?? "—"}</td>
                    <td className="px-4 py-3 text-xs text-slate-400">{log.request_type ?? (log.streaming ? "streaming" : "standard")}</td>
                    <td className="px-4 py-3">
                      <AiBadge tone={log.status === "success" ? "good" : "bad"}>{log.status ?? "—"}</AiBadge>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-400">{log.http_status ?? "—"}</td>
                    <td className="max-w-[180px] truncate px-4 py-3 font-mono text-xs text-rose-300" title={log.error_summary ?? undefined}>
                      {log.error_summary || log.error_code || log.error_category || "—"}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-400">{formatCount(log.total_tokens)}</td>
                    <td className="px-4 py-3 text-xs text-slate-400">{log.latency_ms ?? "—"} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!loading && logs.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 px-5 py-3 text-xs text-slate-400">
            <span>Page {pagination.page} of {pagination.totalPages}</span>
            <div className="flex gap-2">
              <button type="button" disabled={pagination.page <= 1} onClick={() => goTo(pagination.page - 1)} className={aiGhostButton}>Previous</button>
              <button
                type="button"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => goTo(pagination.page + 1)}
                className={aiGhostButton}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </AiCard>
    </div>
  );
}
