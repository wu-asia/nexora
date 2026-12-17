import type { ReactNode } from "react";

/**
 * Shared layout for the public account pages (sign in, register, password
 * recovery): same dark hero band as the Support page and a centred card.
 */
export default function AuthShell({
  eyebrow,
  title,
  subtitle,
  children,
}: {
  eyebrow: string;
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <div className="pt-16 md:pt-18">
      <section className="relative overflow-hidden bg-ink-900 py-16 text-white md:py-20">
        <div className="absolute inset-0 grid-bg" />
        <div className="absolute -left-32 top-0 h-72 w-72 rounded-full bg-brand-600/20 blur-[110px]" />
        <div className="absolute -right-32 bottom-0 h-72 w-72 rounded-full bg-accent-600/20 blur-[110px]" />
        <div className="container-mw container-px relative z-10">
          <div className="mx-auto max-w-2xl text-center">
            <span className="text-sm font-semibold uppercase tracking-wider text-brand-400">
              {eyebrow}
            </span>
            <h1 className="mt-3 text-3xl font-extrabold tracking-tight md:text-4xl">
              {title}
            </h1>
            <p className="mt-4 text-base leading-relaxed text-slate-300">
              {subtitle}
            </p>
          </div>
        </div>
      </section>

      <section className="section-py bg-slate-50">
        <div className="container-mw container-px">
          <div className="mx-auto max-w-md">{children}</div>
        </div>
      </section>
    </div>
  );
}

export const inputClass = (invalid = false) =>
  `w-full rounded-lg border px-4 py-3 text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-brand-500/20 ${
    invalid
      ? "border-red-300 bg-red-50 focus:border-red-400"
      : "border-slate-300 bg-white focus:border-brand-400"
  }`;
