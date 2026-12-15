import { Link } from "react-router-dom";
import { ArrowRight, LifeBuoy, Search } from "lucide-react";

/**
 * Public entry point for the support flow on the home page.
 * Two destinations, both reachable without an account: the ticket form
 * (`/support`) and the lookup page (`/ticket`).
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
            Hit a bug, have an idea, or just want to confirm something? Verify your
            email and submit — no account required. You can track progress and our
            replies at any time.
          </p>
        </div>

        <div className="mt-12 grid gap-6 md:grid-cols-2">
          <Link
            to="/support"
            className="reveal group card flex flex-col p-6 md:p-8"
            data-reveal-delay="0"
          >
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-accent-500 text-white shadow-lg shadow-brand-500/20">
              <LifeBuoy className="h-6 w-6" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">Submit feedback</h3>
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
            to="/ticket"
            className="reveal group card flex flex-col p-6 md:p-8"
            data-reveal-delay="80"
          >
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-accent-500 to-cyanx-500 text-white shadow-lg shadow-accent-500/20">
              <Search className="h-6 w-6" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">Track a ticket</h3>
            <p className="mt-2 flex-1 text-sm leading-relaxed text-slate-600">
              Use the ticket reference and access code from your submission to check
              progress, read replies, and add more detail. Both are required, and we
              never ask for the code any other way.
            </p>
            <span className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-accent-600 transition-all group-hover:gap-2">
              Look up a ticket
              <ArrowRight className="h-3.5 w-3.5" />
            </span>
          </Link>
        </div>

        <p className="mt-6 text-center text-xs leading-relaxed text-slate-500">
          Visitors never need an account or an admin sign-in. Staff sign-in lives in the footer.
        </p>
      </div>
    </section>
  );
}
