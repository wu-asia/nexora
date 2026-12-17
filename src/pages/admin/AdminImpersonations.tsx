import { useCallback, useEffect, useState } from "react";
import {
  adminImpersonations,
  type ImpersonationState,
} from "../../api/admin";

const PAGE_SIZE = 20;

function format(value: string | null): string {
  if (!value) return "—";
  const parsed = Date.parse(value.replace(" ", "T") + "Z");
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString() : value;
}

/** Owner-only history of impersonation sessions with filters and pagination. */
export default function AdminImpersonations() {
  const [entries, setEntries] = useState<ImpersonationState[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [ownerId, setOwnerId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
    if (/^\d+$/.test(ownerId)) params.set("ownerAdminId", ownerId);
    if (/^\d+$/.test(targetId)) params.set("targetAdminId", targetId);
    const result = await adminImpersonations(`?${params.toString()}`);
    if (!result.ok) setError(result.message);
    else {
      setEntries(result.entries);
      setTotal(result.total);
    }
    setLoading(false);
  }, [offset, ownerId, targetId]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Impersonation history</h1>
        <p className="mt-1 text-sm text-slate-400">
          Owner-only record of every impersonation session, including who started it, the target and
          why it ended.
        </p>
      </div>
      {error && (
        <p role="alert" className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-200">
          {error}
        </p>
      )}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          setOffset(0);
          load();
        }}
        className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-800 bg-slate-900 p-4"
      >
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          Owner ID
          <input
            aria-label="Filter by owner id"
            value={ownerId}
            onChange={(event) => setOwnerId(event.target.value)}
            placeholder="any"
            className="w-28 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-slate-100"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          Target Admin ID
          <input
            aria-label="Filter by target admin id"
            value={targetId}
            onChange={(event) => setTargetId(event.target.value)}
            placeholder="any"
            className="w-28 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-sm text-slate-100"
          />
        </label>
        <button type="submit" className="rounded-lg bg-brand-500 px-3 py-1.5 text-sm">
          Apply filters
        </button>
      </form>

      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
        {loading ? (
          <p className="p-5 text-sm text-slate-400">Loading…</p>
        ) : entries.length === 0 ? (
          <p className="p-5 text-sm text-slate-400">No impersonation sessions found.</p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {entries.map((entry) => (
              <li key={entry.id} className="space-y-1 p-4 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">
                    #{entry.id} · {entry.owner?.displayName || entry.owner?.email || `Owner #${entry.ownerAdminId}`}
                    {" → "}
                    {entry.target?.displayName || entry.target?.email || `Admin #${entry.targetAdminId}`}
                  </span>
                  <span
                    className={`rounded px-2 py-0.5 text-xs ${
                      entry.status === "active"
                        ? "bg-amber-500/20 text-amber-200"
                        : entry.status === "ended"
                          ? "bg-slate-700 text-slate-300"
                          : "bg-rose-500/20 text-rose-200"
                    }`}
                  >
                    {entry.status}
                    {entry.readOnly ? " · read-only" : ""}
                  </span>
                </div>
                <p className="text-xs text-slate-400">
                  Reason: {entry.reason} · Started {format(entry.startedAt)} · Expires{" "}
                  {format(entry.expiresAt)} · Ended {format(entry.endedAt)}
                  {entry.endReason ? ` (${entry.endReason}${entry.voluntaryEnd ? ", voluntary" : ""})` : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-center justify-between text-sm text-slate-400">
        <span>Total: {total}</span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={offset === 0}
            onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))}
            className="rounded-lg border border-slate-700 px-3 py-1.5 disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={offset + PAGE_SIZE >= total}
            onClick={() => setOffset((value) => value + PAGE_SIZE)}
            className="rounded-lg border border-slate-700 px-3 py-1.5 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}
