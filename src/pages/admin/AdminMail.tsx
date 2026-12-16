import { useEffect, useState, type FormEvent } from "react";
import {
  adminDeleteOverride,
  adminMail,
  adminSetOverride,
  adminUpdatePolicy,
  type MailOverview,
} from "../../api/admin";

const POLICY_FIELDS = [
  { key: "daily_limit_per_email", label: "Daily limit per email" },
  { key: "cooldown_seconds", label: "Cooldown (seconds)" },
  { key: "ip_send_limit", label: "Sends per IP" },
  { key: "ip_window_seconds", label: "IP window (seconds)" },
  { key: "global_daily_limit", label: "Global daily limit (0 = none)" },
  { key: "paused", label: "Pause sending (0/1)" },
];

export default function AdminMail() {
  const [data, setData] = useState<MailOverview | null>(null);
  const [form, setForm] = useState<Record<string, number>>({});
  const [overrideEmail, setOverrideEmail] = useState("");
  const [overrideLimit, setOverrideLimit] = useState("");
  const [overrideCooldown, setOverrideCooldown] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function load() {
    adminMail().then((result) => {
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setData(result);
      setForm(
        Object.fromEntries(
          POLICY_FIELDS.map((field) => [field.key, Number(result.policy[field.key] ?? 0)])
        )
      );
    });
  }

  useEffect(load, []);

  async function savePolicy(event: FormEvent) {
    event.preventDefault();
    setError("");
    setNotice("");
    const result = await adminUpdatePolicy(form);
    if (!result.ok) setError(result.message);
    else {
      setNotice("Email policy updated and written to the audit log.");
      load();
    }
  }

  async function saveOverride(event: FormEvent) {
    event.preventDefault();
    setError("");
    const result = await adminSetOverride({
      email: overrideEmail,
      dailyLimit: overrideLimit === "" ? null : Number(overrideLimit),
      cooldownSeconds: overrideCooldown === "" ? null : Number(overrideCooldown),
    });
    if (!result.ok) setError(result.message);
    else {
      setOverrideEmail("");
      setOverrideLimit("");
      setOverrideCooldown("");
      load();
    }
  }

  async function removeOverride(email: string) {
    const result = await adminDeleteOverride(email);
    if (!result.ok) setError(result.message);
    else load();
  }

  if (!data) return <p className="text-sm text-slate-400">{error || "Loading…"}</p>;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Email</h1>
      {error && <p role="alert" className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-200">{error}</p>}
      {notice && <p className="rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-200">{notice}</p>}

      <section className="rounded-xl border border-slate-800 bg-slate-900 p-5">
        <h2 className="mb-1 text-lg font-semibold">Sending policy</h2>
        <p className="mb-4 text-xs text-slate-400">Defaults: at most 3 sends per address per day, with a 5-minute gap. Only an owner can change these.</p>
        <form onSubmit={savePolicy} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {POLICY_FIELDS.map((field) => (
            <label key={field.key} className="text-sm">
              <span className="mb-1 block text-slate-400">{field.label}</span>
              <input
                type="number"
                min={0}
                value={form[field.key] ?? 0}
                onChange={(event) => setForm({ ...form, [field.key]: Number(event.target.value) })}
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2"
              />
            </label>
          ))}
          <div className="flex items-end">
            <button type="submit" className="rounded-lg bg-brand-500 px-4 py-2 text-sm">Save policy</button>
          </div>
        </form>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
          <h2 className="mb-4 text-lg font-semibold">Send log</h2>
          <div className="mb-3 flex gap-4 text-sm text-slate-400">
            <span>Total {data.stats.total ?? 0}</span>
            <span>Sent {data.stats.sent ?? 0}</span>
            <span>Failed {data.stats.failed ?? 0}</span>
            <span>Today {data.stats.today ?? 0}</span>
          </div>
          <ul className="max-h-80 space-y-2 overflow-y-auto text-sm">
            {data.logs.items.length === 0 && <li className="text-slate-400">No sends recorded yet.</li>}
            {data.logs.items.map((row) => (
              <li key={String(row.id)} className="flex justify-between gap-2 border-b border-slate-800 pb-2">
                <span>{String(row.email)}</span>
                <span className={row.outcome === "failed" ? "text-rose-300" : "text-emerald-300"}>
                  {String(row.outcome)} · {String(row.created_at)}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
          <h2 className="mb-4 text-lg font-semibold">Address quotas and overrides</h2>
          <ul className="mb-4 max-h-48 space-y-2 overflow-y-auto text-sm">
            {data.addresses.items.length === 0 && <li className="text-slate-400">No sends recorded yet.</li>}
            {data.addresses.items.map((row) => (
              <li key={String(row.email)} className="flex justify-between gap-2 border-b border-slate-800 pb-2">
                <span>{String(row.email)}</span>
                <span className="text-slate-400">{String(row.sends)} sends · cooldown {String(row.cooldownRemainingSeconds)}s</span>
              </li>
            ))}
          </ul>
          <form onSubmit={saveOverride} className="space-y-3">
            <input
              aria-label="Override email"
              type="email"
              required
              value={overrideEmail}
              onChange={(event) => setOverrideEmail(event.target.value)}
              placeholder="user@gmail.com"
              className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
            />
            <div className="flex gap-2">
              <input
                aria-label="Daily limit, blank means unlimited"
                type="number"
                min={1}
                value={overrideLimit}
                onChange={(event) => setOverrideLimit(event.target.value)}
                placeholder="Daily limit (blank = unlimited)"
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
              />
              <input
                aria-label="Cooldown seconds, blank means default"
                type="number"
                min={0}
                value={overrideCooldown}
                onChange={(event) => setOverrideCooldown(event.target.value)}
                placeholder="Cooldown seconds (blank = default)"
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
              />
            </div>
            <button type="submit" className="rounded-lg bg-brand-500 px-4 py-2 text-sm">Add override</button>
          </form>
          {data.overrides.length > 0 && (
            <ul className="mt-4 space-y-2 text-sm">
              {data.overrides.map((item) => (
                <li key={item.email} className="flex items-center justify-between gap-2 rounded-lg bg-slate-800/60 p-2">
                  <span>{item.email} · {item.daily_limit === null ? "Unlimited" : item.daily_limit}/day</span>
                  <button type="button" onClick={() => removeOverride(item.email)} className="text-xs text-rose-300">
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
