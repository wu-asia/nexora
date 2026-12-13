import { useEffect, useState, type FormEvent } from "react";
import {
  adminDeleteOverride,
  adminMail,
  adminSetOverride,
  adminUpdatePolicy,
  type MailOverview,
} from "../../api/admin";

const POLICY_FIELDS = [
  { key: "daily_limit_per_email", label: "单邮箱每日上限" },
  { key: "cooldown_seconds", label: "发送间隔（秒）" },
  { key: "ip_send_limit", label: "单 IP 发送上限" },
  { key: "ip_window_seconds", label: "IP 窗口（秒）" },
  { key: "global_daily_limit", label: "全局每日上限（0=不限）" },
  { key: "paused", label: "暂停发送（0/1）" },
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
      setNotice("邮件策略已更新并写入审计日志。");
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
      <h1 className="text-2xl font-semibold">邮件管理</h1>
      {error && <p role="alert" className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-200">{error}</p>}
      {notice && <p className="rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-200">{notice}</p>}

      <section className="rounded-xl border border-slate-800 bg-slate-900 p-5">
        <h2 className="mb-1 text-lg font-semibold">发送策略</h2>
        <p className="mb-4 text-xs text-slate-400">默认策略为每个邮箱每天最多 3 次、间隔至少 5 分钟。修改仅 Owner 可用。</p>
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
            <button type="submit" className="rounded-lg bg-brand-500 px-4 py-2 text-sm">保存策略</button>
          </div>
        </form>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
          <h2 className="mb-4 text-lg font-semibold">发送记录</h2>
          <div className="mb-3 flex gap-4 text-sm text-slate-400">
            <span>总计 {data.stats.total ?? 0}</span>
            <span>成功 {data.stats.sent ?? 0}</span>
            <span>失败 {data.stats.failed ?? 0}</span>
            <span>今日 {data.stats.today ?? 0}</span>
          </div>
          <ul className="max-h-80 space-y-2 overflow-y-auto text-sm">
            {data.logs.items.length === 0 && <li className="text-slate-400">暂无记录。</li>}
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
          <h2 className="mb-4 text-lg font-semibold">地址配额与例外</h2>
          <ul className="mb-4 max-h-48 space-y-2 overflow-y-auto text-sm">
            {data.addresses.items.length === 0 && <li className="text-slate-400">暂无发送记录。</li>}
            {data.addresses.items.map((row) => (
              <li key={String(row.email)} className="flex justify-between gap-2 border-b border-slate-800 pb-2">
                <span>{String(row.email)}</span>
                <span className="text-slate-400">{String(row.sends)} 次 · 冷却 {String(row.cooldownRemainingSeconds)}s</span>
              </li>
            ))}
          </ul>
          <form onSubmit={saveOverride} className="space-y-3">
            <input
              aria-label="例外邮箱"
              type="email"
              required
              value={overrideEmail}
              onChange={(event) => setOverrideEmail(event.target.value)}
              placeholder="user@gmail.com"
              className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
            />
            <div className="flex gap-2">
              <input
                aria-label="每日上限，留空为不限"
                type="number"
                min={1}
                value={overrideLimit}
                onChange={(event) => setOverrideLimit(event.target.value)}
                placeholder="每日上限（空=不限）"
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
              />
              <input
                aria-label="冷却秒数，留空为默认"
                type="number"
                min={0}
                value={overrideCooldown}
                onChange={(event) => setOverrideCooldown(event.target.value)}
                placeholder="冷却秒（空=默认）"
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
              />
            </div>
            <button type="submit" className="rounded-lg bg-brand-500 px-4 py-2 text-sm">添加例外</button>
          </form>
          {data.overrides.length > 0 && (
            <ul className="mt-4 space-y-2 text-sm">
              {data.overrides.map((item) => (
                <li key={item.email} className="flex items-center justify-between gap-2 rounded-lg bg-slate-800/60 p-2">
                  <span>{item.email} · {item.daily_limit === null ? "不限" : item.daily_limit}/天</span>
                  <button type="button" onClick={() => removeOverride(item.email)} className="text-xs text-rose-300">
                    移除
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
