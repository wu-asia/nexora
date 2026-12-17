import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertCircle, Loader2, PlusCircle, Ticket as TicketIcon } from "lucide-react";
import SEO from "../../components/SEO";
import StatusBadge from "../../components/support/StatusBadge";
import {
  listAccountTickets,
  type AccountTicketSummary,
} from "../../api/account";
import { FEEDBACK_TYPE_LABELS, formatTicketTime } from "../../lib/ticketFormat";

const STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  { value: "new", label: "New" },
  { value: "open", label: "Open" },
  { value: "waiting", label: "Waiting for your reply" },
  { value: "resolved", label: "Resolved" },
  { value: "closed", label: "Closed" },
];

export default function AccountTickets() {
  const navigate = useNavigate();
  const [tickets, setTickets] = useState<AccountTicketSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(
    async (status: string) => {
      setLoading(true);
      setError("");
      const result = await listAccountTickets(status ? `?status=${encodeURIComponent(status)}` : "");
      setLoading(false);
      if (!result.ok) {
        if (result.code === "unauthorized") {
          navigate("/login", { replace: true, state: { from: "/account/tickets" } });
          return;
        }
        setError(result.message);
        return;
      }
      setTickets(result.tickets);
      setTotal(result.total);
    },
    [navigate]
  );

  useEffect(() => {
    void load(statusFilter);
  }, [load, statusFilter]);

  return (
    <>
      <SEO
        title="My tickets"
        description="View every support ticket you have submitted from your Nexora account."
        path="/account/tickets"
      />
      <div className="pt-16 md:pt-18">
        <section className="relative overflow-hidden bg-ink-900 py-14 text-white md:py-16">
          <div className="absolute inset-0 grid-bg" />
          <div className="container-mw container-px relative z-10">
            <div className="flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
              <div>
                <span className="text-sm font-semibold uppercase tracking-wider text-brand-400">
                  Account
                </span>
                <h1 className="mt-2 text-3xl font-extrabold tracking-tight md:text-4xl">
                  My tickets
                </h1>
                <p className="mt-2 text-sm text-slate-300">
                  Every ticket submitted while signed in appears here with its status and replies.
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                <Link to="/account" className="btn-ghost-light !py-2.5 text-xs">
                  Back to account
                </Link>
                <Link to="/account/tickets/new" className="btn-primary !py-2.5 text-xs">
                  <PlusCircle className="h-4 w-4" />
                  New ticket
                </Link>
              </div>
            </div>
          </div>
        </section>

        <section className="section-py bg-slate-50">
          <div className="container-mw container-px">
            <div className="mx-auto max-w-4xl">
              <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-slate-500">
                  {loading ? "Loading..." : `${total} ticket${total === 1 ? "" : "s"}`}
                </p>
                <div className="flex items-center gap-2">
                  <label htmlFor="tickets-status-filter" className="text-sm text-slate-600">
                    Status
                  </label>
                  <select
                    id="tickets-status-filter"
                    value={statusFilter}
                    onChange={(event) => setStatusFilter(event.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
                  >
                    {STATUS_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700"
                >
                  <span className="flex items-start gap-2">
                    <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                    {error}
                  </span>
                  <button
                    type="button"
                    onClick={() => void load(statusFilter)}
                    className="rounded-md border border-red-300 px-3 py-1.5 text-xs font-semibold hover:bg-red-100"
                  >
                    Retry
                  </button>
                </div>
              )}

              {loading ? (
                <div
                  role="status"
                  className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white p-12 text-sm text-slate-500"
                >
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading your tickets...
                </div>
              ) : tickets.length === 0 && !error ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
                  <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-brand-50 text-brand-600">
                    <TicketIcon className="h-6 w-6" />
                  </span>
                  <h2 className="mt-4 text-lg font-bold text-slate-900">
                    {statusFilter ? "No tickets with that status" : "No tickets yet"}
                  </h2>
                  <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">
                    {statusFilter
                      ? "Try another status filter, or view all your tickets."
                      : "When you submit a support ticket while signed in, you can follow its progress here."}
                  </p>
                  {statusFilter ? (
                    <button
                      type="button"
                      onClick={() => setStatusFilter("")}
                      className="btn-secondary mt-5 !py-2.5 text-xs"
                    >
                      View all tickets
                    </button>
                  ) : (
                    <Link to="/account/tickets/new" className="btn-primary mt-5 !py-2.5 text-xs">
                      <PlusCircle className="h-4 w-4" />
                      Submit your first ticket
                    </Link>
                  )}
                </div>
              ) : (
                <ul className="space-y-4">
                  {tickets.map((ticket) => (
                    <li key={ticket.id}>
                      <Link
                        to={`/account/tickets/${ticket.reference}`}
                        className="block rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition-all hover:border-brand-200 hover:shadow-md"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-mono text-xs font-semibold text-brand-600">
                              {ticket.reference}
                            </p>
                            <h2 className="mt-1 truncate text-base font-bold text-slate-900">
                              {ticket.title}
                            </h2>
                          </div>
                          <StatusBadge status={ticket.status} />
                        </div>
                        <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-slate-600">
                          {ticket.descriptionPreview}
                        </p>
                        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
                          <span>{FEEDBACK_TYPE_LABELS[ticket.type]}</span>
                          <span>Updated {formatTicketTime(ticket.updatedAt)}</span>
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
