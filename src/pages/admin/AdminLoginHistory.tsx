import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import {
  adminLoginHistory,
  adminMe,
  type AuditOutcome,
  type LoginHistoryEntry,
} from "../../api/admin";

const EVENT_LABELS: Record<string, string> = {
  login_success: "Signed in",
  login_failure: "Sign-in failed",
  logout: "Signed out",
  session_revoked: "Session revoked",
  password_changed: "Password changed",
  password_reset: "Password reset",
  account_suspended: "Account suspended",
  account_restored: "Account restored",
};

const RESULT_LABELS: Record<AuditOutcome, string> = {
  success: "Success",
  failure: "Failed",
  revoked: "Revoked",
};

function short(value: string | null | undefined, length = 12) {
  return value && value.length > length ? `${value.slice(0, length)}…` : value || "—";
}

export default function AdminLoginHistory() {
  const [searchParams] = useSearchParams();
  const [isOwner, setIsOwner] = useState(false);
  const [adminId, setAdminId] = useState(searchParams.get("adminId") || "");
  const [event, setEvent] = useState("");
  const [result, setResult] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [limit] = useState(20);
  const [offset, setOffset] = useState(0);
  const [entries, setEntries] = useState<LoginHistoryEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [scope, setScope] = useState<"all" | "self">("self");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (adminId) params.set("adminId", adminId);
    if (event) params.set("event", event);
    if (result) params.set("result", result);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    params.set("limit", String(limit));
    params.set("offset", String(offset));
    return `?${params.toString()}`;
  }, [adminId, event, result, from, to, limit, offset]);

  useEffect(() => {
    adminMe().then((identity) => {
      if (identity.ok) setIsOwner(identity.admin.role === "owner");
    });
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    adminLoginHistory(query).then((response) => {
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

  function apply(event_: FormEvent) {
    event_.preventDefault();
    setOffset(0);
  }

  const badgeClass = (value: AuditOutcome) =>
    value === "success"
      ? "bg-emerald-500/15 text-emerald-300"
      : value === "failure"
        ? "bg-rose-500/15 text-rose-300"
        : "bg-amber-500/15 text-amber-300";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Login history</h1>
        <p className="mt-1 text-sm text-slate-400">
          {scope === "self"
            ? "Your own sign-ins and security events. Other administrators' history is never available here."
            : "Security events across administrator accounts. Secrets are never stored in this trail."}
        </p>
      </div>
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}

      <form onSubmit={apply} className="flex flex-wrap gap-2" aria-label="Login history filters">
        {isOwner && (
          <input
            aria-label="Administrator ID"
            value={adminId}
            onChange={(e) => setAdminId(e.target.value)}
            placeholder="Admin ID"
            className="w-32 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
          />
        )}
        <select
          aria-label="Event type"
          value={event}
          onChange={(e) => setEvent(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        >
          <option value="">All events</option>
          {Object.entries(EVENT_LABELS).map(([key, label]) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </select>
        <select
          aria-label="Result"
          value={result}
          onChange={(e) => setResult(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        >
          <option value="">All results</option>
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
        <p role="status" className="text-sm text-slate-400">Loading login history…</p>
      ) : entries.length === 0 ? (
        <p className="rounded-xl border border-slate-800 bg-slate-900 p-5 text-sm text-slate-400">
          No login history matches these filters.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="p-3">Time</th>
                <th className="p-3">Administrator</th>
                <th className="p-3">Event</th>
                <th className="p-3">Result</th>
                <th className="p-3">Method</th>
                <th className="p-3">Reason</th>
                <th className="p-3">Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="p-3 text-xs text-slate-400">{entry.at}</td>
                  <td className="p-3">
                    {entry.admin?.displayName || entry.admin?.username || "Unknown account"}
                    <span className="block text-xs text-slate-500">
                      {entry.admin?.email || entry.emailAttempt || `#${entry.adminId ?? "—"}`}
                    </span>
                  </td>
                  <td className="p-3">{EVENT_LABELS[entry.event] || entry.event}</td>
                  <td className="p-3">
                    <span className={`rounded-full px-2 py-0.5 text-xs ${badgeClass(entry.result)}`}>
                      {RESULT_LABELS[entry.result]}
                    </span>
                  </td>
                  <td className="p-3 text-xs text-slate-400">{entry.method || "—"}</td>
                  <td className="p-3 text-xs text-slate-400">{entry.reason || "—"}</td>
                  <td className="p-3 text-xs text-slate-500" title={entry.userAgent || ""}>
                    IP {short(entry.ipHash, 10)} · UA {short(entry.userAgent, 24)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-center justify-between text-sm text-slate-400">
        <span>
          {total} record{total === 1 ? "" : "s"} · showing {offset + 1}–{Math.min(offset + limit, total)}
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
