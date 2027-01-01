import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  adminAiAdjustQuotaUserTokens,
  adminAiGlobalQuota,
  adminAiQuotaDebts,
  adminAiQuotaUserDetail,
  adminAiQuotaUsers,
  adminAiSetQuotaUserPolicy,
  adminAiUpdateGlobalQuota,
  adminAiWaiveQuotaUserDebt,
  type AiGlobalQuotaResult,
  type AiQuotaDebtsResult,
  type AiQuotaMode,
  type AiQuotaUserDetail,
  type AiQuotaUsersResult,
} from "../../../api/admin";
import {
  AiAlert,
  AiBadge,
  AiCard,
  AiEmpty,
  AiLoading,
  AiPageHeader,
  aiButton,
  aiGhostButton,
  aiInput,
  aiLabel,
  formatCount,
  formatTimestamp,
} from "../../../components/admin/ai/AiUi";

function newKey(prefix: string): string {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${random}`;
}

const MODE_TONE: Record<AiQuotaMode, "neutral" | "good" | "warn" | "bad"> = {
  inherit: "neutral",
  custom: "warn",
  unlimited: "good",
  disabled: "bad",
};

const MODE_LABELS: Record<AiQuotaMode, string> = {
  inherit: "Inherit global",
  custom: "Custom limits",
  unlimited: "Unlimited",
  disabled: "Disabled",
};

const BLOCK_LABELS: Record<string, string> = {
  user_disabled: "AI disabled for user",
  user_quota: "Daily requests exhausted",
  token_debt: "Token debt outstanding",
  token_quota: "Daily tokens exhausted",
};

function blockLabel(reason: string | null | undefined): string {
  if (!reason) return "—";
  return BLOCK_LABELS[reason] ?? reason;
}

export default function AdminAiQuota() {
  const [globalQuota, setGlobalQuota] = useState<AiGlobalQuotaResult | null>(null);
  const [debts, setDebts] = useState<AiQuotaDebtsResult | null>(null);
  const [users, setUsers] = useState<AiQuotaUsersResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [globalForm, setGlobalForm] = useState({
    daily_requests_per_user: "",
    daily_tokens_per_user: "",
    daily_requests_global: "",
    max_output_tokens: "",
    quota_timezone: "UTC",
    chat_enabled: true,
  });
  const [savingGlobal, setSavingGlobal] = useState(false);

  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState({ filter: "all", q: "", page: 1 });

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<AiQuotaUserDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [policyMode, setPolicyMode] = useState<AiQuotaMode>("inherit");
  const [limitRequests, setLimitRequests] = useState("");
  const [limitTokens, setLimitTokens] = useState("");
  const [policyReason, setPolicyReason] = useState("");
  const [savingPolicy, setSavingPolicy] = useState(false);

  const [adjustAmount, setAdjustAmount] = useState("");
  const [adjustReason, setAdjustReason] = useState("");
  const [adjustKey, setAdjustKey] = useState(() => newKey("adjust"));
  const [savingAdjust, setSavingAdjust] = useState(false);

  const [waiveAmount, setWaiveAmount] = useState("");
  const [waiveReason, setWaiveReason] = useState("");
  const [waiveKey, setWaiveKey] = useState(() => newKey("waive"));
  const [savingWaive, setSavingWaive] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (applied.filter !== "all") params.set("filter", applied.filter);
    if (applied.q) params.set("q", applied.q);
    params.set("page", String(applied.page));
    params.set("pageSize", "20");
    const [globalRes, debtsRes, usersRes] = await Promise.all([
      adminAiGlobalQuota(),
      adminAiQuotaDebts(),
      adminAiQuotaUsers(`?${params.toString()}`),
    ]);
    setLoading(false);
    if (!globalRes.ok) {
      setError(globalRes.message);
    } else {
      setGlobalQuota(globalRes);
      const q = globalRes.quota;
      setGlobalForm({
        daily_requests_per_user: String(q.daily_requests_per_user),
        daily_tokens_per_user: String(q.daily_tokens_per_user),
        daily_requests_global: String(q.daily_requests_global),
        max_output_tokens: String(q.max_output_tokens),
        quota_timezone: q.quota_timezone,
        chat_enabled: q.chat_enabled,
      });
    }
    if (!debtsRes.ok) setError(debtsRes.message);
    else setDebts(debtsRes);
    if (!usersRes.ok) setError(usersRes.message);
    else setUsers(usersRes);
  }, [applied]);

  const loadDetail = useCallback(async (userId: number) => {
    setDetailLoading(true);
    const result = await adminAiQuotaUserDetail(userId);
    setDetailLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setDetail(result);
    setPolicyMode(result.policy.mode);
    setLimitRequests(result.policy.daily_requests_limit != null ? String(result.policy.daily_requests_limit) : "");
    setLimitTokens(result.policy.daily_tokens_limit != null ? String(result.policy.daily_tokens_limit) : "");
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (selectedId !== null) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  async function refreshAll(userId: number | null = selectedId) {
    await loadOverview();
    if (userId !== null) await loadDetail(userId);
  }

  function applyFilters(event: FormEvent) {
    event.preventDefault();
    setApplied({ filter, q: search.trim(), page: 1 });
  }

  function inspect(userId: number) {
    setError("");
    setNotice("");
    setSelectedId(userId);
  }

  async function saveGlobal(event: FormEvent) {
    event.preventDefault();
    setError("");
    setNotice("");
    setSavingGlobal(true);
    const result = await adminAiUpdateGlobalQuota({
      daily_requests_per_user: Number(globalForm.daily_requests_per_user),
      daily_tokens_per_user: Number(globalForm.daily_tokens_per_user),
      daily_requests_global: Number(globalForm.daily_requests_global),
      max_output_tokens: Number(globalForm.max_output_tokens),
      quota_timezone: globalForm.quota_timezone.trim(),
      chat_enabled: globalForm.chat_enabled,
    });
    setSavingGlobal(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    const changed = Object.keys(result.changes ?? {});
    setNotice(
      changed.length === 0
        ? "Global quota saved; no effective values changed."
        : `Global quota updated (${changed.join(", ")}). Inheriting users adopt the new defaults immediately.`
    );
    await refreshAll();
  }

  async function savePolicy(event: FormEvent) {
    event.preventDefault();
    if (selectedId === null) return;
    setError("");
    setNotice("");
    setSavingPolicy(true);
    const body: {
      mode: AiQuotaMode;
      daily_requests_limit?: number | null;
      daily_tokens_limit?: number | null;
      reason?: string;
    } = { mode: policyMode };
    if (policyMode === "custom") {
      body.daily_requests_limit = limitRequests.trim() === "" ? null : Number(limitRequests);
      body.daily_tokens_limit = limitTokens.trim() === "" ? null : Number(limitTokens);
    }
    if (policyReason.trim()) body.reason = policyReason.trim();
    const result = await adminAiSetQuotaUserPolicy(selectedId, body);
    setSavingPolicy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setPolicyReason("");
    setNotice(
      result.unchanged
        ? "Policy unchanged."
        : `Policy set to ${result.after.mode}. Existing debt is preserved and never erased by a policy change.`
    );
    await refreshAll();
  }

  async function submitAdjust(event: FormEvent) {
    event.preventDefault();
    if (selectedId === null) return;
    setError("");
    setNotice("");
    setSavingAdjust(true);
    const result = await adminAiAdjustQuotaUserTokens(selectedId, {
      amount: Number(adjustAmount),
      reason: adjustReason.trim(),
      idempotency_key: adjustKey.trim(),
    });
    setSavingAdjust(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setAdjustAmount("");
    setAdjustReason("");
    setAdjustKey(newKey("adjust"));
    setNotice(
      result.idempotent_replay
        ? "Idempotent replay: this adjustment was already applied; no second credit/debit occurred."
        : `Today's available tokens adjusted; balance is now ${formatCount(result.today.tokens_balance)} and debt ${formatCount(result.today.tokens_debt)}.`
    );
    await refreshAll();
  }

  async function submitWaive(event: FormEvent) {
    event.preventDefault();
    if (selectedId === null) return;
    setError("");
    setNotice("");
    setSavingWaive(true);
    const payload: { amount?: number; reason: string; idempotency_key: string } = {
      reason: waiveReason.trim(),
      idempotency_key: waiveKey.trim(),
    };
    if (waiveAmount.trim() !== "") payload.amount = Number(waiveAmount);
    const result = await adminAiWaiveQuotaUserDebt(selectedId, payload);
    setSavingWaive(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setWaiveAmount("");
    setWaiveReason("");
    setWaiveKey(newKey("waive"));
    setNotice(
      result.idempotent_replay
        ? "Idempotent replay: this debt waiver was already recorded."
        : `Debt waived. Outstanding debt is now ${formatCount(result.today.tokens_debt)}.`
    );
    await refreshAll();
  }

  const quota = globalQuota?.quota;
  const usersList = users?.users ?? [];

  return (
    <div className="space-y-6">
      <AiPageHeader
        eyebrow="AI · Quota & debt"
        title="Dual-bucket quota & token debt operations"
        description="Owner-only operations for the daily request bucket and daily token bucket. Debt is always computed from immutable usage, survives policy changes and is only cleared by allowance auto-repayment or an audited waiver."
      />

      {error && <AiAlert>{error}</AiAlert>}
      {notice && <AiAlert kind="success">{notice}</AiAlert>}

      <AiCard
        title="Global quota defaults"
        aside={
          quota && (
            <span className="text-xs text-slate-500">
              Quota day {quota.quota_day} · {quota.quota_timezone} · resets {formatTimestamp(quota.next_reset_at)} UTC
            </span>
          )
        }
      >
        {loading && !quota ? (
          <AiLoading label="Loading global quota…" />
        ) : !quota ? (
          <AiEmpty>Global quota could not be loaded.</AiEmpty>
        ) : (
          <>
            <div className="grid gap-3 border-b border-slate-800 px-5 py-4 text-xs text-slate-400 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <p className="text-slate-500">Policies</p>
                <p className="mt-1 text-slate-200">
                  inherit {quota.policies.inherit} · custom {quota.policies.custom} · unlimited {quota.policies.unlimited} · disabled {quota.policies.disabled}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Outstanding debt</p>
                <p className="mt-1 text-slate-200">
                  {formatCount(quota.outstanding_debt_tokens)} tokens across {quota.debtors_count} user(s)
                </p>
              </div>
              <div>
                <p className="text-slate-500">Per-user defaults</p>
                <p className="mt-1 text-slate-200">
                  {formatCount(quota.daily_requests_per_user)} requests · {formatCount(quota.daily_tokens_per_user)} tokens
                </p>
              </div>
              <div>
                <p className="text-slate-500">Global daily cap</p>
                <p className="mt-1 text-slate-200">{formatCount(quota.daily_requests_global)} requests</p>
              </div>
            </div>
            <form onSubmit={saveGlobal} className="grid gap-4 px-5 py-4 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label htmlFor="ai-gq-req-user" className={aiLabel}>Daily requests per user</label>
                <input
                  id="ai-gq-req-user"
                  type="number"
                  min={1}
                  max={100000}
                  required
                  value={globalForm.daily_requests_per_user}
                  onChange={(e) => setGlobalForm({ ...globalForm, daily_requests_per_user: e.target.value })}
                  className={aiInput}
                />
              </div>
              <div>
                <label htmlFor="ai-gq-tok-user" className={aiLabel}>Daily tokens per user</label>
                <input
                  id="ai-gq-tok-user"
                  type="number"
                  min={1}
                  max={100000000}
                  required
                  value={globalForm.daily_tokens_per_user}
                  onChange={(e) => setGlobalForm({ ...globalForm, daily_tokens_per_user: e.target.value })}
                  className={aiInput}
                />
              </div>
              <div>
                <label htmlFor="ai-gq-req-global" className={aiLabel}>Global daily request cap</label>
                <input
                  id="ai-gq-req-global"
                  type="number"
                  min={1}
                  max={10000000}
                  required
                  value={globalForm.daily_requests_global}
                  onChange={(e) => setGlobalForm({ ...globalForm, daily_requests_global: e.target.value })}
                  className={aiInput}
                />
              </div>
              <div>
                <label htmlFor="ai-gq-max-output" className={aiLabel}>Max tokens per single response</label>
                <input
                  id="ai-gq-max-output"
                  type="number"
                  min={1}
                  max={32768}
                  required
                  value={globalForm.max_output_tokens}
                  onChange={(e) => setGlobalForm({ ...globalForm, max_output_tokens: e.target.value })}
                  className={aiInput}
                />
              </div>
              <div>
                <label htmlFor="ai-gq-timezone" className={aiLabel}>Quota timezone (IANA)</label>
                <input
                  id="ai-gq-timezone"
                  list="ai-gq-timezone-list"
                  value={globalForm.quota_timezone}
                  onChange={(e) => setGlobalForm({ ...globalForm, quota_timezone: e.target.value })}
                  required
                  className={aiInput}
                />
                <datalist id="ai-gq-timezone-list">
                  {quota.supported_timezones.map((zone) => (
                    <option key={zone} value={zone} />
                  ))}
                </datalist>
              </div>
              <div className="flex items-end">
                <label className="flex items-center gap-2 text-sm text-slate-300">
                  <input
                    type="checkbox"
                    checked={globalForm.chat_enabled}
                    onChange={(e) => setGlobalForm({ ...globalForm, chat_enabled: e.target.checked })}
                  />
                  AI chat enabled
                </label>
              </div>
              <div className="sm:col-span-2 lg:col-span-3">
                <button type="submit" disabled={savingGlobal} className={aiButton}>
                  {savingGlobal ? "Saving…" : "Save global quota"}
                </button>
              </div>
            </form>
          </>
        )}
      </AiCard>

      <AiCard
        title="Outstanding token debt"
        aside={
          debts && (
            <span className="text-xs text-slate-500">
              {debts.summary.debtors_count} debtor(s) · {formatCount(debts.summary.total_outstanding_debt_tokens)} tokens · day {debts.summary.quota_day} ({debts.summary.timezone})
            </span>
          )
        }
      >
        {!debts ? (
          <AiLoading label="Loading debt overview…" />
        ) : debts.debtors.length === 0 ? (
          <AiEmpty>No user currently carries token debt.</AiEmpty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead className="bg-slate-950/60 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">User</th>
                  <th scope="col" className="px-4 py-3 font-medium">Outstanding debt</th>
                  <th scope="col" className="px-4 py-3 font-medium">Opening debt</th>
                  <th scope="col" className="px-4 py-3 font-medium">Allowance</th>
                  <th scope="col" className="px-4 py-3 font-medium">Policy</th>
                  <th scope="col" className="px-4 py-3 font-medium">Blocked</th>
                  <th scope="col" className="px-4 py-3 font-medium">Days to clear</th>
                  <th scope="col" className="px-4 py-3 font-medium">Latest day</th>
                  <th scope="col" className="px-4 py-3 font-medium">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {debts.debtors.map((debtor) => (
                  <tr key={debtor.user_id}>
                    <td className="px-4 py-3 font-mono text-xs text-slate-200">{debtor.user_ref}</td>
                    <td className="px-4 py-3 text-xs font-semibold text-rose-300">{formatCount(debtor.debt_tokens)}</td>
                    <td className="px-4 py-3 text-xs text-slate-300">{formatCount(debtor.debt_opening_tokens)}</td>
                    <td className="px-4 py-3 text-xs text-slate-300">{formatCount(debtor.allowance_tokens)}</td>
                    <td className="px-4 py-3"><AiBadge tone={MODE_TONE[debtor.policy_mode]}>{debtor.policy_mode}</AiBadge></td>
                    <td className="px-4 py-3 text-xs text-amber-200">{blockLabel(debtor.blocked_reason)}</td>
                    <td className="px-4 py-3 text-xs text-slate-300">{debtor.days_until_clear ?? "—"}</td>
                    <td className="px-4 py-3 text-xs text-slate-400">{debtor.latest_day}</td>
                    <td className="px-4 py-3">
                      <button type="button" onClick={() => inspect(debtor.user_id)} className={aiGhostButton}>Inspect</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AiCard>

      <AiCard title="User quotas">
        <form onSubmit={applyFilters} className="flex flex-wrap items-end gap-3 border-b border-slate-800 px-5 py-4">
          <div>
            <label htmlFor="ai-quota-filter" className={aiLabel}>Filter</label>
            <select id="ai-quota-filter" value={filter} onChange={(e) => setFilter(e.target.value)} className={aiInput}>
              <option value="all">All users</option>
              <option value="debt">With token debt</option>
              <option value="blocked">Blocked</option>
              <option value="inherit">Inherit global</option>
              <option value="custom">Custom limits</option>
              <option value="unlimited">Unlimited</option>
              <option value="disabled">Disabled</option>
            </select>
          </div>
          <div className="min-w-[180px] flex-1">
            <label htmlFor="ai-quota-search" className={aiLabel}>Search user</label>
            <input
              id="ai-quota-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="u#12, user id or email"
              className={aiInput}
            />
          </div>
          <button type="submit" className={aiGhostButton}>Apply filters</button>
        </form>

        {!users ? (
          <AiLoading label="Loading users…" />
        ) : usersList.length === 0 ? (
          <AiEmpty>No users match this filter.</AiEmpty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1120px] text-left text-sm">
              <thead className="bg-slate-950/60 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">User</th>
                  <th scope="col" className="px-4 py-3 font-medium">Policy</th>
                  <th scope="col" className="px-4 py-3 font-medium">Effective limits</th>
                  <th scope="col" className="px-4 py-3 font-medium">Today requests</th>
                  <th scope="col" className="px-4 py-3 font-medium">Today tokens</th>
                  <th scope="col" className="px-4 py-3 font-medium">Balance</th>
                  <th scope="col" className="px-4 py-3 font-medium">Debt</th>
                  <th scope="col" className="px-4 py-3 font-medium">Blocked</th>
                  <th scope="col" className="px-4 py-3 font-medium">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {usersList.map((user) => (
                  <tr key={user.user_id} className={selectedId === user.user_id ? "bg-slate-800/40" : undefined}>
                    <td className="px-4 py-3 font-mono text-xs text-slate-200">{user.user_ref}</td>
                    <td className="px-4 py-3">
                      <AiBadge tone={MODE_TONE[user.policy_mode]}>{MODE_LABELS[user.policy_mode]}</AiBadge>
                      <p className="mt-1 text-[11px] text-slate-500">
                        req: {user.policy.request_source} · tok: {user.policy.token_source}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-300">
                      {user.policy.effective_requests_limit == null ? "∞" : formatCount(user.policy.effective_requests_limit)} req ·{" "}
                      {user.policy.effective_tokens_limit == null ? "∞" : formatCount(user.policy.effective_tokens_limit)} tok
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-300">
                      {formatCount(user.today.requests_used)} / {user.today.requests_limit == null ? "∞" : formatCount(user.today.requests_limit)}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-300">
                      {formatCount(user.today.tokens_used)} / {user.today.tokens_allowance == null ? "∞" : formatCount(user.today.tokens_allowance)}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-300">
                      {user.today.tokens_balance == null ? "∞" : formatCount(user.today.tokens_balance)}
                    </td>
                    <td className={`px-4 py-3 text-xs ${user.today.tokens_debt > 0 ? "text-rose-300" : "text-slate-300"}`}>
                      {formatCount(user.today.tokens_debt)}
                      <p className="text-[11px] text-slate-500">
                        opening {formatCount(user.today.tokens_debt_opening)} · repaid via daily grant
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {user.blocked ? (
                        <span className="text-amber-200">{blockLabel(user.blocked.reason)}</span>
                      ) : (
                        <span className="text-emerald-300">—</span>
                      )}
                      {user.recovery && (
                        <p className="mt-1 text-[11px] text-slate-500">
                          {user.recovery.kind === "debt_repayment"
                            ? `~${user.recovery.days_until_clear} day(s) to clear`
                            : `resets ${formatTimestamp(user.recovery.estimated_at)}`}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <button type="button" onClick={() => inspect(user.user_id)} className={aiGhostButton}>
                        {selectedId === user.user_id ? "Selected" : "Inspect"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {users && users.pagination.totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-slate-800 px-5 py-3 text-xs text-slate-400">
            <span>
              Page {users.pagination.page} / {users.pagination.totalPages} · {users.pagination.total} user(s)
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                disabled={applied.page <= 1}
                onClick={() => setApplied((prev) => ({ ...prev, page: Math.max(1, prev.page - 1) }))}
                className={aiGhostButton}
              >
                Previous
              </button>
              <button
                type="button"
                disabled={applied.page >= users.pagination.totalPages}
                onClick={() => setApplied((prev) => ({ ...prev, page: prev.page + 1 }))}
                className={aiGhostButton}
              >
                Next
              </button>
            </span>
          </div>
        )}
      </AiCard>

      {selectedId !== null && (
        <div className="space-y-6">
          <AiCard
            title={`User ${detail?.user_ref ?? `#${selectedId}`} · quota detail`}
            aside={detail && <AiBadge tone={MODE_TONE[detail.policy.mode]}>{MODE_LABELS[detail.policy.mode]}</AiBadge>}
          >
            {detailLoading || !detail ? (
              <AiLoading label="Loading user quota detail…" />
            ) : (
              <div className="space-y-4 px-5 py-4">
                <div className="flex flex-wrap gap-2 text-xs">
                  <AiBadge tone={detail.blocked ? "warn" : "good"}>
                    {detail.blocked ? blockLabel(detail.blocked.reason) : "Can send"}
                  </AiBadge>
                  <AiBadge>quota day {detail.quota_day}</AiBadge>
                  <AiBadge>{detail.timezone}</AiBadge>
                  {detail.recovery && (
                    <AiBadge tone="warn">
                      {detail.recovery.kind === "debt_repayment"
                        ? `debt clears in ~${detail.recovery.days_until_clear} day(s)`
                        : `recovery at ${formatTimestamp(detail.recovery.estimated_at)}`}
                    </AiBadge>
                  )}
                </div>

                <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <dt className="text-xs text-slate-500">Today requests</dt>
                    <dd className="mt-1 text-slate-100">
                      {formatCount(detail.today.requests_used)}
                      {detail.today.requests_unlimited
                        ? " (unlimited)"
                        : ` / ${detail.today.requests_limit == null ? "∞" : formatCount(detail.today.requests_limit)}`}
                    </dd>
                    <p className="text-xs text-slate-500">remaining {detail.today.requests_remaining == null ? "∞" : formatCount(detail.today.requests_remaining)}</p>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Today tokens</dt>
                    <dd className="mt-1 text-slate-100">
                      {formatCount(detail.today.tokens_used)} used
                      {detail.today.tokens_unlimited
                        ? " (unlimited)"
                        : ` / ${detail.today.tokens_allowance == null ? "∞" : formatCount(detail.today.tokens_allowance)}`}
                    </dd>
                    <p className="text-xs text-slate-500">
                      balance {detail.today.tokens_balance == null ? "∞" : formatCount(detail.today.tokens_balance)} · adjustment{" "}
                      {formatCount(detail.today.adjustment_tokens)} · waived {formatCount(detail.today.waived_tokens)}
                    </p>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Token debt</dt>
                    <dd className={`mt-1 font-semibold ${detail.today.tokens_debt > 0 ? "text-rose-300" : "text-slate-100"}`}>
                      {formatCount(detail.debt.outstanding_tokens)}
                    </dd>
                    <p className="text-xs text-slate-500">
                      opening {formatCount(detail.debt.opening_tokens)} · formed {detail.debt.formed_day ?? "—"}
                    </p>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Lifetime ledger totals</dt>
                    <dd className="mt-1 text-xs text-slate-300">
                      granted {formatCount(detail.debt.granted_total_tokens)} · used {formatCount(detail.debt.used_total_tokens)} · repaid{" "}
                      {formatCount(detail.debt.repaid_total_tokens)} · waived {formatCount(detail.debt.waived_total_tokens)} · adjusted{" "}
                      {formatCount(detail.debt.adjusted_total_tokens)}
                    </dd>
                    <p className="text-xs text-slate-500">
                      policy limits: req {detail.policy.daily_requests_limit ?? "inherit"} · tok {detail.policy.daily_tokens_limit ?? "inherit"}
                    </p>
                  </div>
                </dl>
              </div>
            )}
          </AiCard>

          <div className="grid gap-6 xl:grid-cols-3">
            <AiCard title="Set quota policy">
              <form onSubmit={savePolicy} className="space-y-4 px-5 py-4">
                <p className="text-xs text-slate-400">
                  Changing the policy never clears existing token debt or edits historical usage. Inherit adopts the
                  current global defaults; unlimited is not a zero limit; disabled blocks all AI chat.
                </p>
                <div>
                  <label htmlFor="ai-policy-mode" className={aiLabel}>Policy mode</label>
                  <select
                    id="ai-policy-mode"
                    value={policyMode}
                    onChange={(e) => setPolicyMode(e.target.value as AiQuotaMode)}
                    className={aiInput}
                  >
                    {(Object.keys(MODE_LABELS) as AiQuotaMode[]).map((mode) => (
                      <option key={mode} value={mode}>{MODE_LABELS[mode]}</option>
                    ))}
                  </select>
                </div>
                {policyMode === "custom" && (
                  <>
                    <div>
                      <label htmlFor="ai-policy-req-limit" className={aiLabel}>Daily request limit (blank = inherit)</label>
                      <input
                        id="ai-policy-req-limit"
                        type="number"
                        min={1}
                        max={100000}
                        value={limitRequests}
                        onChange={(e) => setLimitRequests(e.target.value)}
                        className={aiInput}
                      />
                    </div>
                    <div>
                      <label htmlFor="ai-policy-tok-limit" className={aiLabel}>Daily token limit (blank = inherit)</label>
                      <input
                        id="ai-policy-tok-limit"
                        type="number"
                        min={1}
                        max={100000000}
                        value={limitTokens}
                        onChange={(e) => setLimitTokens(e.target.value)}
                        className={aiInput}
                      />
                    </div>
                  </>
                )}
                <div>
                  <label htmlFor="ai-policy-reason" className={aiLabel}>Reason (optional, 3–300 chars)</label>
                  <input
                    id="ai-policy-reason"
                    value={policyReason}
                    onChange={(e) => setPolicyReason(e.target.value)}
                    maxLength={300}
                    className={aiInput}
                  />
                </div>
                <button type="submit" disabled={savingPolicy} className={aiButton}>
                  {savingPolicy ? "Saving…" : "Apply policy"}
                </button>
              </form>
            </AiCard>

            <AiCard title="Adjust today's available tokens">
              <form onSubmit={submitAdjust} className="space-y-4 px-5 py-4">
                <p className="text-xs text-slate-400">
                  Adds a signed adjustment to today's bucket only (positive credit or negative debit). This is not a
                  policy change and does not modify usage events. Use a waiver to forgive outstanding debt.
                </p>
                <div>
                  <label htmlFor="ai-adjust-amount" className={aiLabel}>Amount (signed integer, non-zero)</label>
                  <input
                    id="ai-adjust-amount"
                    type="number"
                    required
                    value={adjustAmount}
                    onChange={(e) => setAdjustAmount(e.target.value)}
                    className={aiInput}
                  />
                </div>
                <div>
                  <label htmlFor="ai-adjust-reason" className={aiLabel}>Reason (3–300 chars)</label>
                  <input
                    id="ai-adjust-reason"
                    type="text"
                    required
                    minLength={3}
                    maxLength={300}
                    value={adjustReason}
                    onChange={(e) => setAdjustReason(e.target.value)}
                    className={aiInput}
                  />
                </div>
                <div>
                  <label htmlFor="ai-adjust-key" className={aiLabel}>Idempotency key</label>
                  <input
                    id="ai-adjust-key"
                    type="text"
                    required
                    minLength={8}
                    maxLength={128}
                    value={adjustKey}
                    onChange={(e) => setAdjustKey(e.target.value)}
                    className={aiInput}
                  />
                </div>
                <button type="submit" disabled={savingAdjust} className={aiButton}>
                  {savingAdjust ? "Saving…" : "Apply token adjustment"}
                </button>
              </form>
            </AiCard>

            <AiCard title="Waive token debt">
              <form onSubmit={submitWaive} className="space-y-4 px-5 py-4">
                <p className="text-xs text-slate-400">
                  Forgives outstanding token debt (capped at the current debt). Leave the amount blank to waive the full
                  outstanding balance. A reason is mandatory and the waiver is audited.
                </p>
                <div>
                  <label htmlFor="ai-waive-amount" className={aiLabel}>Amount (optional positive integer)</label>
                  <input
                    id="ai-waive-amount"
                    type="number"
                    min={1}
                    value={waiveAmount}
                    onChange={(e) => setWaiveAmount(e.target.value)}
                    className={aiInput}
                  />
                </div>
                <div>
                  <label htmlFor="ai-waive-reason" className={aiLabel}>Reason (required, 3–300 chars)</label>
                  <input
                    id="ai-waive-reason"
                    type="text"
                    required
                    minLength={3}
                    maxLength={300}
                    value={waiveReason}
                    onChange={(e) => setWaiveReason(e.target.value)}
                    className={aiInput}
                  />
                </div>
                <div>
                  <label htmlFor="ai-waive-key" className={aiLabel}>Idempotency key</label>
                  <input
                    id="ai-waive-key"
                    type="text"
                    required
                    minLength={8}
                    maxLength={128}
                    value={waiveKey}
                    onChange={(e) => setWaiveKey(e.target.value)}
                    className={aiInput}
                  />
                </div>
                <button type="submit" disabled={savingWaive} className={aiButton}>
                  {savingWaive ? "Saving…" : "Waive debt"}
                </button>
              </form>
            </AiCard>
          </div>

          {detail && (
            <div className="grid gap-6 xl:grid-cols-2">
              <AiCard title="Daily buckets (allowance / debt / usage)">
                {detail.buckets.length === 0 ? (
                  <AiEmpty>No metered bucket has been materialised yet.</AiEmpty>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[760px] text-left text-xs">
                      <thead className="bg-slate-950/60 uppercase tracking-wide text-slate-500">
                        <tr>
                          <th scope="col" className="px-4 py-2 font-medium">Day</th>
                          <th scope="col" className="px-4 py-2 font-medium">Mode</th>
                          <th scope="col" className="px-4 py-2 font-medium">Allowance</th>
                          <th scope="col" className="px-4 py-2 font-medium">Opening debt</th>
                          <th scope="col" className="px-4 py-2 font-medium">Adjustment</th>
                          <th scope="col" className="px-4 py-2 font-medium">Waived</th>
                          <th scope="col" className="px-4 py-2 font-medium">Used</th>
                          <th scope="col" className="px-4 py-2 font-medium">Balance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800 text-slate-300">
                        {detail.buckets.map((bucket) => (
                          <tr key={bucket.quota_day}>
                            <td className="px-4 py-2 font-mono">{bucket.quota_day}</td>
                            <td className="px-4 py-2">{bucket.policy_mode}</td>
                            <td className="px-4 py-2">{formatCount(bucket.allowance_tokens)}</td>
                            <td className="px-4 py-2">{formatCount(bucket.debt_opening)}</td>
                            <td className="px-4 py-2">{formatCount(bucket.adjustment_tokens)}</td>
                            <td className="px-4 py-2">{formatCount(bucket.waived_tokens)}</td>
                            <td className="px-4 py-2">{formatCount(bucket.used_tokens)}</td>
                            <td className={`px-4 py-2 ${bucket.balance_tokens < 0 ? "text-rose-300" : "text-slate-100"}`}>
                              {formatCount(bucket.balance_tokens)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </AiCard>

              <AiCard title="Token ledger (append-only)">
                {detail.ledger.length === 0 ? (
                  <AiEmpty>No ledger entries yet.</AiEmpty>
                ) : (
                  <div className="max-h-96 overflow-auto">
                    <table className="w-full min-w-[720px] text-left text-xs">
                      <thead className="sticky top-0 bg-slate-950/80 uppercase tracking-wide text-slate-500">
                        <tr>
                          <th scope="col" className="px-4 py-2 font-medium">Day / type</th>
                          <th scope="col" className="px-4 py-2 font-medium">Amount</th>
                          <th scope="col" className="px-4 py-2 font-medium">Request / admin</th>
                          <th scope="col" className="px-4 py-2 font-medium">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800 text-slate-300">
                        {detail.ledger.map((entry) => (
                          <tr key={entry.id}>
                            <td className="px-4 py-2">
                              <p className="font-mono">{entry.quota_day}</p>
                              <p className="text-slate-500">{entry.entry_type}</p>
                            </td>
                            <td className="px-4 py-2">{formatCount(entry.amount)}</td>
                            <td className="px-4 py-2">
                              {entry.request_id && <p className="font-mono">{entry.request_id}</p>}
                              {entry.admin_username && <p className="text-slate-500">{entry.admin_username}</p>}
                              {!entry.request_id && !entry.admin_username && "—"}
                            </td>
                            <td className="px-4 py-2">{entry.reason ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </AiCard>

              <AiCard title="Recent request reservations">
                {detail.reservations.length === 0 ? (
                  <AiEmpty>No reservations recorded for this user.</AiEmpty>
                ) : (
                  <div className="max-h-96 overflow-auto">
                    <table className="w-full min-w-[860px] text-left text-xs">
                      <thead className="sticky top-0 bg-slate-950/80 uppercase tracking-wide text-slate-500">
                        <tr>
                          <th scope="col" className="px-4 py-2 font-medium">Request</th>
                          <th scope="col" className="px-4 py-2 font-medium">Day</th>
                          <th scope="col" className="px-4 py-2 font-medium">Status</th>
                          <th scope="col" className="px-4 py-2 font-medium">Policy</th>
                          <th scope="col" className="px-4 py-2 font-medium">Charged</th>
                          <th scope="col" className="px-4 py-2 font-medium">Usage source</th>
                          <th scope="col" className="px-4 py-2 font-medium">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800 text-slate-300">
                        {detail.reservations.map((row) => (
                          <tr key={row.request_id}>
                            <td className="px-4 py-2 font-mono">{row.request_id}</td>
                            <td className="px-4 py-2 font-mono">{row.quota_day}</td>
                            <td className="px-4 py-2">{row.status}</td>
                            <td className="px-4 py-2">
                              {row.policy_mode ?? "—"}
                              <p className="text-slate-500">
                                {row.daily_requests_limit ?? "∞"} req · {row.daily_tokens_limit ?? "∞"} tok
                              </p>
                            </td>
                            <td className="px-4 py-2">{formatCount(row.charged_tokens)}</td>
                            <td className="px-4 py-2">{row.usage_source ?? "—"}</td>
                            <td className="px-4 py-2">{row.release_reason ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </AiCard>

              <AiCard title="Daily debt history (auto repayment / waiver / adjustment)">
                {!debts || debts.history.length === 0 ? (
                  <AiEmpty>No daily grant, repayment, waiver or adjustment history yet.</AiEmpty>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[640px] text-left text-xs">
                      <thead className="bg-slate-950/60 uppercase tracking-wide text-slate-500">
                        <tr>
                          <th scope="col" className="px-4 py-2 font-medium">Day</th>
                          <th scope="col" className="px-4 py-2 font-medium">Granted</th>
                          <th scope="col" className="px-4 py-2 font-medium">Auto-repaid</th>
                          <th scope="col" className="px-4 py-2 font-medium">Waived</th>
                          <th scope="col" className="px-4 py-2 font-medium">Adjusted</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800 text-slate-300">
                        {debts.history.map((row) => (
                          <tr key={row.quota_day}>
                            <td className="px-4 py-2 font-mono">{row.quota_day}</td>
                            <td className="px-4 py-2">{formatCount(row.granted_tokens)}</td>
                            <td className="px-4 py-2">{formatCount(row.repaid_tokens)}</td>
                            <td className="px-4 py-2">{formatCount(row.waived_tokens)}</td>
                            <td className="px-4 py-2">{formatCount(row.adjusted_tokens)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </AiCard>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
