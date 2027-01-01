import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  adminAiAdjustUserQuota,
  adminAiUserQuota,
  adminAiUsers,
  type AiUserQuotaDetailResult,
  type AiUserQuotaResult,
} from "../../../api/admin";
import {
  AiAlert,
  AiBadge,
  AiCard,
  AiEmpty,
  AiLoading,
  AiPageHeader,
  AiRangeSelector,
  aiButton,
  aiGhostButton,
  aiInput,
  aiLabel,
  formatCount,
  formatTimestamp,
  type AiRangePreset,
} from "../../../components/admin/ai/AiUi";

function newIdempotencyKey(): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `quota-${random}`;
}

/**
 * Owner-only user quota & usage management.
 *
 * Consumption is read from ai_usage_events; adjustments write an override and
 * an append-only adjustment audit record, never a fabricated usage event.
 * No conversation content is requested or displayed.
 */
export default function AdminAiUsers() {
  const [preset, setPreset] = useState<AiRangePreset>("30d");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [applied, setApplied] = useState({ preset: "30d" as AiRangePreset, from: "", to: "" });
  const [overview, setOverview] = useState<AiUserQuotaResult | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<AiUserQuotaDetailResult | null>(null);
  const [field, setField] = useState<"daily_tokens_per_user" | "daily_requests_per_user">("daily_tokens_per_user");
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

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

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError("");
    const result = await adminAiUsers(query());
    setLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setOverview(result);
  }, [query]);

  const loadDetail = useCallback(async (userId: number) => {
    setDetailLoading(true);
    const result = await adminAiUserQuota(userId, query());
    setDetailLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setDetail(result);
  }, [query]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (selectedId === null && overview && overview.users.length > 0) {
      setSelectedId(overview.users[0].user_id);
    }
  }, [overview, selectedId]);

  useEffect(() => {
    if (selectedId !== null) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  function applyRange() {
    setApplied({ preset, from, to });
    setNotice("");
  }

  async function submitAdjustment(event: FormEvent) {
    event.preventDefault();
    if (selectedId === null) return;
    setError("");
    setNotice("");
    const numeric = Number(value);
    setSaving(true);
    const result = await adminAiAdjustUserQuota(selectedId, {
      field,
      value: numeric,
      reason: reason.trim(),
      idempotency_key: idempotencyKey.trim(),
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNotice(
      result.idempotent_replay
        ? "Idempotent replay: this adjustment was already recorded; no duplicate change was made."
        : `Allowance updated from ${formatCount(result.adjustment.before_value)} to ${formatCount(result.adjustment.after_value)}. Audit recorded; usage events untouched.`
    );
    setValue("");
    setReason("");
    setIdempotencyKey(newIdempotencyKey());
    await Promise.all([loadOverview(), loadDetail(selectedId)]);
  }

  return (
    <div className="space-y-6">
      <AiPageHeader
        eyebrow="AI · Quota"
        title="User quotas & usage"
        description="Owner-only per-user allowance management. Consumption comes from the immutable usage ledger; quota adjustments change the daily allowance only and are recorded with before/after values, reason and operator."
      />

      <AiRangeSelector
        preset={preset}
        from={from}
        to={to}
        onPreset={(next) => {
          setPreset(next);
          if (next !== "custom") setApplied({ preset: next, from: "", to: "" });
        }}
        onFrom={setFrom}
        onTo={setTo}
        onApply={applyRange}
      />

      {error && <AiAlert>{error}</AiAlert>}
      {notice && <AiAlert kind="success">{notice}</AiAlert>}

      <AiCard title="Users with AI usage" aside={<span className="text-xs text-slate-500">UTC daily quota day</span>}>
        {loading ? (
          <AiLoading label="Loading user quotas…" />
        ) : !overview || overview.users.length === 0 ? (
          <AiEmpty>No user AI usage recorded for this period. Quota overrides can still be managed once a user has a ledger entry.</AiEmpty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] text-left text-sm">
              <thead className="bg-slate-950/60 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">User</th>
                  <th scope="col" className="px-4 py-3 font-medium">Period tokens</th>
                  <th scope="col" className="px-4 py-3 font-medium">Cumulative requests</th>
                  <th scope="col" className="px-4 py-3 font-medium">Today tokens</th>
                  <th scope="col" className="px-4 py-3 font-medium">Daily token allowance</th>
                  <th scope="col" className="px-4 py-3 font-medium">Remaining</th>
                  <th scope="col" className="px-4 py-3 font-medium">Override</th>
                  <th scope="col" className="px-4 py-3 font-medium">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {overview.users.map((u) => (
                  <tr key={u.user_id}>
                    <td className="px-4 py-3 font-mono text-xs text-slate-200">{u.user_ref}</td>
                    <td className="px-4 py-3 text-xs text-slate-300">{formatCount(u.period_total_tokens)}</td>
                    <td className="px-4 py-3 text-xs text-slate-300">{formatCount(u.cumulative_requests)}</td>
                    <td className="px-4 py-3 text-xs text-slate-300">{formatCount(u.daily_tokens_used)}</td>
                    <td className="px-4 py-3 text-xs text-slate-300">{formatCount(u.daily_tokens_allowance)}</td>
                    <td className="px-4 py-3 text-xs text-slate-300">{formatCount(u.daily_tokens_remaining)}</td>
                    <td className="px-4 py-3">
                      <AiBadge tone={u.override_active ? "warn" : "neutral"}>
                        {u.override_active ? "Custom" : "Global default"}
                      </AiBadge>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => setSelectedId(u.user_id)}
                        className={aiGhostButton}
                        aria-pressed={selectedId === u.user_id}
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AiCard>

      {selectedId !== null && (
        <div className="grid gap-6 lg:grid-cols-2">
          <AiCard title={`User ${detail?.user_ref ?? `#${selectedId}`} · quota usage`}>
            {detailLoading || !detail ? (
              <AiLoading label="Loading user quota details…" />
            ) : (
              <div className="space-y-4 px-5 py-4 text-sm">
                <p className="text-xs text-slate-500">
                  UTC quota day {detail.daily_quota_day_utc} · Range {detail.period.from || "earliest"} → {detail.period.to || "latest"}
                </p>
                <dl className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <dt className="text-xs text-slate-500">Daily token allowance</dt>
                    <dd className="mt-1 font-semibold text-slate-100">
                      {formatCount(detail.allowance.daily_tokens_per_user)} {detail.allowance.is_overridden ? "(custom)" : "(global)"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Daily request allowance</dt>
                    <dd className="mt-1 font-semibold text-slate-100">{formatCount(detail.allowance.daily_requests_per_user)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Today tokens used / remaining</dt>
                    <dd className="mt-1 text-slate-200">{formatCount(detail.daily_usage.tokens)} / {formatCount(detail.daily_usage.tokens_remaining)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Today requests used / remaining</dt>
                    <dd className="mt-1 text-slate-200">{formatCount(detail.daily_usage.requests)} / {formatCount(detail.daily_usage.requests_remaining)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Cumulative tokens</dt>
                    <dd className="mt-1 text-slate-200">{formatCount(detail.cumulative_usage.total_tokens)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Usage events</dt>
                    <dd className="mt-1 text-slate-200">{formatCount(detail.cumulative_usage.events)}</dd>
                  </div>
                </dl>

                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Recent requests (no content)</h3>
                  {detail.recent_requests.length === 0 ? (
                    <AiEmpty>No request logs for this user.</AiEmpty>
                  ) : (
                    <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800">
                      {detail.recent_requests.slice(0, 8).map((row) => (
                        <li key={String(row.id)} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs text-slate-400">
                          <span>{formatTimestamp(String(row.created_at))} · {String(row.status)} · {String(row.model_name ?? "—")}</span>
                          <span>{formatCount(Number(row.total_tokens ?? 0))} tokens · {String(row.latency_ms ?? "—")} ms</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Usage events (ledger)</h3>
                  {detail.usage_events.length === 0 ? (
                    <AiEmpty>No usage events in this range.</AiEmpty>
                  ) : (
                    <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800">
                      {detail.usage_events.slice(0, 8).map((row) => (
                        <li key={String(row.id)} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs text-slate-400">
                          <span>{String(row.quota_day)} · {String(row.event_type)}</span>
                          <span>{formatCount(Number(row.total_tokens ?? 0))} tokens</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </AiCard>

          <div className="space-y-6">
            <AiCard title="Adjust daily allowance">
              <form onSubmit={submitAdjustment} className="space-y-4 px-5 py-4">
                <p className="text-xs text-slate-400">
                  This changes the user's daily allowance override only. It never modifies ai_usage_events
                  and never alters actual recorded token consumption.
                </p>
                <div>
                  <label htmlFor="ai-quota-field" className={aiLabel}>Quota field</label>
                  <select
                    id="ai-quota-field"
                    value={field}
                    onChange={(e) => setField(e.target.value as typeof field)}
                    className={aiInput}
                  >
                    <option value="daily_tokens_per_user">Daily tokens</option>
                    <option value="daily_requests_per_user">Daily requests</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="ai-quota-value" className={aiLabel}>New allowance (integer)</label>
                  <input
                    id="ai-quota-value"
                    type="number"
                    min={field === "daily_tokens_per_user" ? 1000 : 1}
                    max={field === "daily_tokens_per_user" ? 10000000 : 10000}
                    required
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    className={aiInput}
                  />
                </div>
                <div>
                  <label htmlFor="ai-quota-reason" className={aiLabel}>Reason (3–300 characters)</label>
                  <input
                    id="ai-quota-reason"
                    type="text"
                    minLength={3}
                    maxLength={300}
                    required
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Document why the allowance changed"
                    className={aiInput}
                  />
                </div>
                <div>
                  <label htmlFor="ai-quota-key" className={aiLabel}>Idempotency key</label>
                  <input
                    id="ai-quota-key"
                    type="text"
                    minLength={8}
                    maxLength={128}
                    required
                    value={idempotencyKey}
                    onChange={(e) => setIdempotencyKey(e.target.value)}
                    className={aiInput}
                  />
                </div>
                <button type="submit" disabled={saving} className={aiButton}>
                  {saving ? "Saving…" : "Apply allowance change"}
                </button>
              </form>
            </AiCard>

            <AiCard title="Adjustment audit trail">
              {!detail || detail.adjustments.length === 0 ? (
                <AiEmpty>No quota adjustments have been recorded for this user.</AiEmpty>
              ) : (
                <ul className="divide-y divide-slate-800">
                  {detail.adjustments.map((row) => (
                    <li key={String(row.id)} className="px-5 py-3 text-xs text-slate-400">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-slate-200">{String(row.field)}</span>
                        <span>{formatTimestamp(String(row.created_at))}</span>
                      </div>
                      <p className="mt-1">
                        {formatCount(Number(row.before_value))} → {formatCount(Number(row.after_value))}
                      </p>
                      <p className="mt-1 text-slate-500">{String(row.reason)}</p>
                    </li>
                  ))}
                </ul>
              )}
            </AiCard>
          </div>
        </div>
      )}
    </div>
  );
}
