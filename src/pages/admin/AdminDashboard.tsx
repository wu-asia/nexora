import { useEffect, useState } from "react";
import { adminDashboard, type DashboardData } from "../../api/admin";

const CARDS = [
  { key: "total", label: "Total tickets" },
  { key: "new", label: "Unassigned" },
  { key: "open", label: "Open" },
  { key: "resolved", label: "Resolved" },
  { key: "today", label: "New today" },
];

export default function AdminDashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    adminDashboard().then((result) => {
      if (result.ok) setData(result);
      else setError(result.message);
    });
  }, []);

  if (error) return <p className="text-sm text-rose-300">{error}</p>;
  if (!data) return <p className="text-sm text-slate-400">Loading…</p>;

  return (
    <div className="space-y-8">
      <section>
        <h1 className="mb-4 text-2xl font-semibold">Overview</h1>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {CARDS.map((card) => (
            <div key={card.key} className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <p className="text-xs uppercase tracking-wide text-slate-400">{card.label}</p>
              <p className="mt-2 text-2xl font-semibold">{data.tickets[card.key] ?? 0}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
          <h2 className="mb-3 text-lg font-semibold">Email delivery</h2>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-slate-400">Sent</dt><dd className="text-lg">{data.mail.sent ?? 0}</dd></div>
            <div><dt className="text-slate-400">Failed</dt><dd className="text-lg">{data.mail.failed ?? 0}</dd></div>
            <div><dt className="text-slate-400">Sent today</dt><dd className="text-lg">{data.mail.today ?? 0}</dd></div>
            <div><dt className="text-slate-400">Failed today</dt><dd className="text-lg">{data.mail.failedToday ?? 0}</dd></div>
          </dl>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
          <h2 className="mb-3 text-lg font-semibold">Recent activity</h2>
          {data.recentActivity.length === 0 ? (
            <p className="text-sm text-slate-400">No activity recorded yet.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {data.recentActivity.map((entry) => (
                <li key={entry.id} className="flex justify-between gap-3 border-b border-slate-800 pb-2 last:border-0">
                  <span className="text-slate-300">{entry.actor} · {entry.action}</span>
                  <span className="shrink-0 text-slate-500">{entry.at}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
