import { useEffect, useState } from "react";
import { adminAudit, type AuditEntry } from "../../api/admin";

export default function AdminAudit() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [action, setAction] = useState("");
  const [error, setError] = useState("");

  function load() {
    const query = action ? `?action=${encodeURIComponent(action)}` : "";
    adminAudit(query).then((result) => {
      if (result.ok) setEntries(result.entries);
      else setError(result.message);
    });
  }

  useEffect(load, []);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Audit log</h1>
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      <div className="flex gap-2">
        <input
          aria-label="Filter by action"
          value={action}
          onChange={(event) => setAction(event.target.value)}
          placeholder="e.g. ticket_reply"
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        />
        <button type="button" onClick={load} className="rounded-lg bg-brand-500 px-4 py-2 text-sm">Filter</button>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
        {entries.length === 0 ? (
          <p className="p-5 text-sm text-slate-400">No entries yet.</p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {entries.map((entry) => (
              <li key={entry.id} className="p-4 text-sm">
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="font-medium">{entry.actor} · {entry.action}</span>
                  <span className="text-xs text-slate-500">{entry.at}</span>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  {entry.targetType ? `${entry.targetType}: ${entry.targetId || "—"}` : "—"}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
