import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";

/**
 * Small shared primitives for the Owner-only AI management centre. They use
 * the same slate/bronze design tokens as the existing Admin Console pages so
 * the new pages feel like part of the console rather than a second app.
 */

export function AiPageHeader({
  eyebrow = "AI",
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">{eyebrow}</p>
        <h1 className="mt-1 text-2xl font-semibold">{title}</h1>
        <p className="mt-2 max-w-3xl text-sm text-slate-400">{description}</p>
      </div>
      {actions}
    </header>
  );
}

export function AiCard({
  title,
  aside,
  children,
}: {
  title?: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
      {(title || aside) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-4">
          {title && <h2 className="text-lg font-semibold">{title}</h2>}
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

export function AiAlert({
  kind = "error",
  children,
}: {
  kind?: "error" | "success" | "info";
  children: ReactNode;
}) {
  const tone =
    kind === "error"
      ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
      : kind === "success"
        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
        : "border-slate-700 bg-slate-800/60 text-slate-300";
  return (
    <p role={kind === "error" ? "alert" : "status"} className={`rounded-lg border p-3 text-sm ${tone}`}>
      {children}
    </p>
  );
}

export function AiLoading({ label = "Loading…" }: { label?: string }) {
  return (
    <p role="status" className="flex items-center gap-2 p-5 text-sm text-slate-400">
      <Loader2 className="h-4 w-4 animate-spin" />
      {label}
    </p>
  );
}

export function AiEmpty({ children }: { children: ReactNode }) {
  return <p className="p-5 text-sm text-slate-400">{children}</p>;
}

export function AiBadge({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "good" | "warn" | "bad";
  children: ReactNode;
}) {
  const toneClass =
    tone === "good"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
      : tone === "warn"
        ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
        : tone === "bad"
          ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
          : "border-slate-700 bg-slate-800 text-slate-300";
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${toneClass}`}>
      {children}
    </span>
  );
}

export const aiButton =
  "rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium text-white hover:bg-brand-400 disabled:cursor-not-allowed disabled:opacity-60";
export const aiGhostButton =
  "rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60";
export const aiDangerButton =
  "rounded-lg border border-rose-500/40 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/10 disabled:cursor-not-allowed disabled:opacity-60";
export const aiInput =
  "w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30";
export const aiLabel = "mb-1.5 block text-sm font-medium text-slate-200";

export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return new Intl.NumberFormat("en-US").format(value);
}

export function formatTimestamp(value: string | null | undefined): string {
  if (!value) return "—";
  return value.replace("T", " ").replace(/\.\d+Z?$/, "");
}

export type AiRangePreset = "24h" | "7d" | "30d" | "custom" | "all";

const RANGE_OPTIONS: Array<{ value: AiRangePreset; label: string }> = [
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "all", label: "All time" },
  { value: "custom", label: "Custom" },
];

/** Shared UTC time-range selector for AI Dashboard, Statistics and Logs. */
export function AiRangeSelector({
  preset,
  from,
  to,
  onPreset,
  onFrom,
  onTo,
  onApply,
}: {
  preset: AiRangePreset;
  from: string;
  to: string;
  onPreset: (value: AiRangePreset) => void;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  onApply: () => void;
}) {
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-800 bg-slate-900 p-4">
      <div>
        <label htmlFor="ai-range-preset" className={aiLabel}>Range</label>
        <select
          id="ai-range-preset"
          value={preset}
          onChange={(e) => onPreset(e.target.value as AiRangePreset)}
          className="w-44 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100"
        >
          {RANGE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
      {preset === "custom" && (
        <>
          <div>
            <label htmlFor="ai-range-from" className={aiLabel}>From (UTC)</label>
            <input id="ai-range-from" type="date" value={from} onChange={(e) => onFrom(e.target.value)} className="w-40 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100" />
          </div>
          <div>
            <label htmlFor="ai-range-to" className={aiLabel}>To (UTC)</label>
            <input id="ai-range-to" type="date" value={to} onChange={(e) => onTo(e.target.value)} className="w-40 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100" />
          </div>
        </>
      )}
      <button type="button" onClick={onApply} className={aiGhostButton}>Apply range</button>
      <span className="ml-auto text-xs text-slate-500">All timestamps and quota days are UTC</span>
    </div>
  );
}

export function AiMetric({ label, value, tone }: {
  label: string;
  value: string;
  tone?: "good" | "warn" | "bad" | "neutral";
}) {
  const colour =
    tone === "good"
      ? "text-emerald-300"
      : tone === "warn"
        ? "text-amber-300"
        : tone === "bad"
          ? "text-rose-300"
          : "text-slate-100";
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={`mt-2 text-xl font-semibold ${colour}`}>{value}</p>
    </div>
  );
}
