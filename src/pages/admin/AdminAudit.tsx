import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  adminAudit,
  adminMe,
  type AuditEntry,
  type AuditOutcome,
} from "../../api/admin";

const OUTCOME_LABEL: Record<AuditOutcome, string> = {
  success: "Success",
  failure: "Failed",
  revoked: "Revoked",
};

const OUTCOME_CLASS: Record<AuditOutcome, string> = {
  success: "bg-emerald-500/15 text-emerald-300",
  failure: "bg-rose-500/15 text-rose-300",
  revoked: "bg-amber-500/15 text-amber-300",
};

function snapshotLabel(entry: AuditEntry) {
  return (
    entry.actorSnapshot?.displayName ||
    entry.actorSnapshot?.username ||
    entry.actor ||
    "System"
  );
}

export default function AdminAudit() {
  const [isOwner, setIsOwner] = useState(false);
  const [adminId, setAdminId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [action, setAction] = useState("");
  const [outcome, setOutcome] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [limit] = useState(20);
  const [offset, setOffset] = useState(0);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [scope, setScope] = useState<"all" | "self">("self");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (adminId) params.set("adminId", adminId);
    if (targetId) params.set("targetId", targetId);
    if (action) params.set("action", action);
    if (outcome) params.set("outcome", outcome);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    params.set("limit", String(limit));
    params.set("offset", String(offset));
    return `?${params.toString()}`;
  }, [adminId, targetId, action, outcome, from, to, limit, offset]);

  useEffect(() => {
    adminMe().then((identity) => {
      if (identity.ok) setIsOwner(identity.admin.role === "owner");
    });
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    adminAudit(query).then((response) => {
      if (!active) return;
      setLoading(false);
      if (response.ok) {
        setEntries(response.entries);
        setTotal(response.total);
        setScope(response.scope);
        setError("");
      } else {
        setError(response.message);
      }
    });
    return () => {
      active = false;
    };
  }, [query]);

  function apply(event: FormEvent) {
    event.preventDefault();
    setOffset(0);
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Operation audit</h1>
        <p className="mt-1 text-sm text-slate-400">
          {scope === "self"
            ? "Your own privileged actions. audit.view never unlocks other administrators' activity."
            : "Administrator operations with actor snapshots, targets, outcomes and change summaries."}
        </p>
      </div>
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}

      <form onSubmit={apply} className="flex flex-wrap gap-2" aria-label="Audit filters">
        {isOwner && (
          <>
            <input
              aria-label="Actor admin ID"
              value={adminId}
              onChange={(e) => setAdminId(e.target.value)}
              placeholder="Actor ID"
              className="w-32 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
            />
            <input
              aria-label="Target admin ID"
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              placeholder="Target ID"
              className="w-32 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
            />
          </>
        )}
        <input
          aria-label="Operation type"
          value={action}
          onChange={(e) => setAction(e.target.value)}
          placeholder="Action"
          className="w-40 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        />
        <select
          aria-label="Outcome"
          value={outcome}
          onChange={(e) => setOutcome(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        >
          <option value="">All outcomes</option>
          <option value="success">Success</option>
          <option value="failure">Failed</option>
          <option value="revoked">Revoked</option>
        </select>
        <input
          aria-label="From date"
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        />
        <input
          aria-label="To date"
          type="date"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        />
        <button type="submit" className="rounded-lg bg-brand-500 px-4 py-2 text-sm">Apply filters</button>
      </form>

      {loading ? (
        <p role="status" className="text-sm text-slate-400">Loading audit log…</p>
      ) : entries.length === 0 ? (
        <p className="rounded-xl border border-slate-800 bg-slate-900 p-5 text-sm text-slate-400">
          No audit entries match these filters.
        </p>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
          <ul className="divide-y divide-slate-800">
            {entries.map((entry) => (
              <li key={entry.id} className="p-4 text-sm">
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="font-medium">
                    {snapshotLabel(entry)} · {entry.action}
                  </span>
                  <span className="text-xs text-slate-500">{entry.at}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-400">
                  <span className={`rounded-full px-2 py-0.5 ${OUTCOME_CLASS[entry.outcome] || ""}`}>
                    {OUTCOME_LABEL[entry.outcome] || entry.outcome}
                  </span>
                  <span>
                    {entry.targetType
                      ? `${entry.targetType}: ${entry.targetId || "—"}`
                      : "—"}
                  </span>
                  {entry.targetSnapshot?.displayName && (
                    <span>target: {entry.targetSnapshot.displayName}</span>
                  )}
                </div>
                {entry.changeSummary !== null && entry.changeSummary !== undefined && (
                  <pre className="mt-2 overflow-x-auto rounded-lg bg-slate-950/60 p-2 text-xs text-slate-500">
                    {JSON.stringify(entry.changeSummary)}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex items-center justify-between text-sm text-slate-400">
        <span>
          {total} entr{total === 1 ? "y" : "ies"} · showing {offset + 1}–{Math.min(offset + limit, total)}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - limit))}
            className="rounded-lg border border-slate-700 px-3 py-1.5 disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={offset + limit >= total}
            onClick={() => setOffset(offset + limit)}
            className="rounded-lg border border-slate-700 px-3 py-1.5 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}
