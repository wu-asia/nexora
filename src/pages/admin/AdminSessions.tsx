import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import {
  adminMe,
  adminRevokeSession,
  adminSessions,
  type AdminSessionEntry,
} from "../../api/admin";

function short(value: string | null | undefined, length = 14) {
  return value && value.length > length ? `${value.slice(0, length)}…` : value || "—";
}

const STATUS_CLASS: Record<string, string> = {
  active: "bg-emerald-500/15 text-emerald-300",
  revoked: "bg-amber-500/15 text-amber-300",
  expired: "bg-slate-600/30 text-slate-300",
};

export default function AdminSessions() {
  const [searchParams] = useSearchParams();
  const [isOwner, setIsOwner] = useState(false);
  const [adminId, setAdminId] = useState(searchParams.get("adminId") || "");
  const [status, setStatus] = useState("active");
  const [limit] = useState(20);
  const [offset, setOffset] = useState(0);
  const [sessions, setSessions] = useState<AdminSessionEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [scope, setScope] = useState<"all" | "self">("self");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);

  async function load() {
    const params = new URLSearchParams();
    if (isOwner && adminId) params.set("adminId", adminId);
    params.set("status", status);
    params.set("limit", String(limit));
    params.set("offset", String(offset));
    setLoading(true);
    const response = await adminSessions(`?${params.toString()}`);
    setLoading(false);
    if (response.ok) {
      setSessions(response.sessions);
      setTotal(response.total);
      setScope(response.scope);
      setError("");
    } else {
      setError(response.message);
    }
  }

  useEffect(() => {
    adminMe().then((identity) => {
      if (identity.ok) setIsOwner(identity.admin.role === "owner");
    });
  }, []);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOwner, adminId, status, limit, offset]);

  async function revoke(session: AdminSessionEntry) {
    const label = session.admin?.email || `session ${short(session.id)}`;
    if (!window.confirm(`Revoke this session for ${label}? The user will be signed out immediately.`)) {
      return;
    }
    setError("");
    setNotice("");
    const response = await adminRevokeSession(session.id);
    if (!response.ok) {
      setError(response.message);
      return;
    }
    setNotice("Session revoked. It can no longer authenticate.");
    await load();
  }

  function apply(event: FormEvent) {
    event.preventDefault();
    setOffset(0);
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Sessions</h1>
        <p className="mt-1 text-sm text-slate-400">
          {scope === "self"
            ? "Only your own sessions are visible. You may revoke any of them."
            : "Active and historical administrator sessions. Owner sessions are protected from management revocation."}
        </p>
      </div>
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-300">{notice}</p>}

      <form onSubmit={apply} className="flex flex-wrap gap-2" aria-label="Session filters">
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
          aria-label="Session status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        >
          <option value="active">Active</option>
          <option value="revoked">Revoked</option>
          <option value="expired">Expired</option>
          <option value="all">All</option>
        </select>
        <button type="submit" className="rounded-lg bg-brand-500 px-4 py-2 text-sm">Apply filters</button>
      </form>

      {loading ? (
        <p role="status" className="text-sm text-slate-400">Loading sessions…</p>
      ) : sessions.length === 0 ? (
        <p className="rounded-xl border border-slate-800 bg-slate-900 p-5 text-sm text-slate-400">
          No sessions match these filters.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="p-3">Administrator</th>
                <th className="p-3">Status</th>
                <th className="p-3">Created</th>
                <th className="p-3">Last active</th>
                <th className="p-3">Session ID</th>
                <th className="p-3">Source</th>
                <th className="p-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {sessions.map((session) => (
                <tr key={session.id}>
                  <td className="p-3">
                    {session.admin?.displayName || session.admin?.username || "Unknown"}
                    <span className="block text-xs text-slate-500">{session.admin?.email || `#${session.adminId}`}</span>
                  </td>
                  <td className="p-3">
                    <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_CLASS[session.status] || ""}`}>
                      {session.status === "revoked" ? "Revoked" : session.status === "expired" ? "Expired" : "Active"}
                    </span>
                  </td>
                  <td className="p-3 text-xs text-slate-400">{session.createdAt}</td>
                  <td className="p-3 text-xs text-slate-400">{session.lastSeenAt}</td>
                  <td className="p-3 text-xs text-slate-500" title={session.id}>{short(session.id, 10)}</td>
                  <td className="p-3 text-xs text-slate-500" title={session.userAgent || ""}>
                    IP {short(session.ipHash, 10)} · UA {short(session.userAgent, 20)}
                  </td>
                  <td className="p-3">
                    {session.status === "active" ? (
                      <button
                        type="button"
                        onClick={() => revoke(session)}
                        className="rounded-lg border border-rose-500/40 px-2 py-1 text-xs text-rose-300"
                      >
                        Revoke
                      </button>
                    ) : (
                      <span className="text-xs text-slate-600">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-center justify-between text-sm text-slate-400">
        <span>
          {total} session{total === 1 ? "" : "s"} · showing {offset + 1}–{Math.min(offset + limit, total)}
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
