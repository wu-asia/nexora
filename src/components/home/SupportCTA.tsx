import { Link } from "react-router-dom";
import { ArrowRight, LifeBuoy, LogIn, Search, UserPlus } from "lucide-react";

/**
 * Public entry point for the support flow on the home page.
 * Visitors choose between three paths: continue as a guest (submit or look
 * up a ticket with the reference + access code), register an account, or
 * sign in to an existing account.
 */
export default function SupportCTA() {
  return (
    <section id="support" className="section-py scroll-mt-20 bg-white">
      <div className="container-mw container-px">
        <div className="reveal mx-auto max-w-2xl text-center">
          <span className="text-sm font-semibold uppercase tracking-wider text-brand-600">
            Feedback &amp; Support
          </span>
          <h2 className="section-title mt-3">Need help? Open a ticket.</h2>
          <p className="section-subtitle">
            Hit a bug, have an idea, or just want to confirm something? Submit as
            a guest with a verified email — no account required — or create an
            account to keep every ticket and reply in one place.
          </p>
        </div>

        <div className="mt-12 grid gap-6 md:grid-cols-3">
          <Link
            to="/support"
            className="reveal group card flex flex-col p-6 md:p-8"
            data-reveal-delay="0"
          >
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-accent-500 text-white shadow-lg shadow-brand-500/20">
              <LifeBuoy className="h-6 w-6" />
            </div>
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Guest
            </span>
            <h3 className="mt-1 text-lg font-bold text-slate-900">Submit as a guest</h3>
            <p className="mt-2 flex-1 text-sm leading-relaxed text-slate-600">
              Describe the problem or idea. Once the email code confirms it is you,
              the ticket is created and its reference and access code are shown
              straight away — save both.
            </p>
            <span className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-brand-600 transition-all group-hover:gap-2">
              Open the form
              <ArrowRight className="h-3.5 w-3.5" />
            </span>
          </Link>

          <Link
            to="/register"
            className="reveal group card flex flex-col p-6 md:p-8"
            data-reveal-delay="80"
          >
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-accent-500 to-cyanx-500 text-white shadow-lg shadow-accent-500/20">
              <UserPlus className="h-6 w-6" />
            </div>
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              New here?
            </span>
            <h3 className="mt-1 text-lg font-bold text-slate-900">Create an account</h3>
            <p className="mt-2 flex-1 text-sm leading-relaxed text-slate-600">
              Register with your email to submit tickets while signed in, follow
              every status change and reply, and reopen your history from any
              device.
            </p>
            <span className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-accent-600 transition-all group-hover:gap-2">
              Register free
              <ArrowRight className="h-3.5 w-3.5" />
            </span>
          </Link>

          <Link
            to="/login"
            className="reveal group card flex flex-col p-6 md:p-8"
            data-reveal-delay="160"
          >
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-slate-700 to-slate-900 text-white shadow-lg shadow-slate-500/20">
              <LogIn className="h-6 w-6" />
            </div>
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Returning?
            </span>
            <h3 className="mt-1 text-lg font-bold text-slate-900">Sign in</h3>
            <p className="mt-2 flex-1 text-sm leading-relaxed text-slate-600">
              Use your email address and password to open your account, submit a
              ticket, and pick up your conversations with our support team.
            </p>
            <span className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-slate-700 transition-all group-hover:gap-2">
              Go to sign in
              <ArrowRight className="h-3.5 w-3.5" />
            </span>
          </Link>
        </div>

        <div className="mt-6 flex flex-col items-center justify-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-5 py-4 text-center sm:flex-row sm:gap-4">
          <Link
            to="/ticket"
            className="inline-flex items-center gap-2 text-sm font-semibold text-brand-700 underline-offset-4 transition-colors hover:text-brand-600 hover:underline"
          >
            <Search className="h-4 w-4" />
            Track a guest ticket
          </Link>
          <span className="hidden text-slate-300 sm:inline" aria-hidden="true">
            ·
          </span>
          <p className="text-xs leading-relaxed text-slate-500">
            Guest tickets can be checked any time with the ticket reference and
            access code from your submission. Staff sign-in lives in the footer.
          </p>
        </div>
      </div>
    </section>
  );
}
