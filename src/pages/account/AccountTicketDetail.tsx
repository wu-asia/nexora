import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  Info,
  Loader2,
  Send,
  Ticket as TicketIcon,
} from "lucide-react";
import SEO from "../../components/SEO";
import StatusBadge from "../../components/support/StatusBadge";
import TicketThread from "../../components/support/TicketThread";
import { getAccountTicket, replyAccountTicket } from "../../api/account";
import type { TicketDetail } from "../../api/feedback";
import {
  canVisitorReply,
  FEEDBACK_TYPE_LABELS,
  formatTicketTime,
} from "../../lib/ticketFormat";

type LoadState = "loading" | "loaded" | "error";

export default function AccountTicketDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  // Captured once at mount: the success banner stays for this visit, while the
  // history entry state is stripped below so a refresh does not re-show it.
  const [justCreated] = useState(() =>
    Boolean((location.state as { justCreated?: boolean } | null)?.justCreated)
  );

  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState("");
  const [notFound, setNotFound] = useState(false);

  const [replyBody, setReplyBody] = useState("");
  const [replyStatus, setReplyStatus] = useState<"idle" | "submitting" | "success" | "error">("idle");
  const [replyError, setReplyError] = useState("");
  const replyingRef = useRef(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoadState("loading");
    setLoadError("");
    setNotFound(false);
    const result = await getAccountTicket(id);
    if (!result.ok) {
      if (result.code === "unauthorized") {
        navigate("/login", { replace: true, state: { from: `/account/tickets/${id}` } });
        return;
      }
      if (result.code === "not_found") {
        setNotFound(true);
        setLoadError("We could not find that ticket in your account.");
      } else {
        setLoadError(result.message);
      }
      setLoadState("error");
      return;
    }
    setTicket(result.ticket);
    setLoadState("loaded");
  }, [id, navigate]);

  useEffect(() => {
    void load();
  }, [load]);

  // Clear the "just created" navigation state so a refresh does not re-show it.
  useEffect(() => {
    if ((location.state as { justCreated?: boolean } | null)?.justCreated) {
      navigate(location.pathname, { replace: true, state: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function sendReply(event: FormEvent) {
    event.preventDefault();
    if (!ticket || replyingRef.current) return;
    if (!canVisitorReply(ticket.status)) return;
    const body = replyBody.trim();
    if (!body || body.length > 5000) {
      setReplyError("Your reply must be between 1 and 5000 characters.");
      setReplyStatus("error");
      return;
    }

    replyingRef.current = true;
    setReplyStatus("submitting");
    setReplyError("");

    try {
      const result = await replyAccountTicket(ticket.reference, body);
      if (result.ok) {
        setTicket((prev) =>
          prev
            ? {
                ...prev,
                status: result.status,
                updatedAt: result.updatedAt,
                thread: [
                  ...prev.thread,
                  {
                    id: result.reply.id,
                    author: "visitor",
                    authorName: result.reply.authorName,
                    body: result.reply.body,
                    createdAt: result.updatedAt,
                  },
                ],
              }
            : prev
        );
        setReplyBody("");
        setReplyStatus("success");
        return;
      }
      if (result.code === "unauthorized") {
        navigate("/login", { replace: true, state: { from: `/account/tickets/${ticket.reference}` } });
        return;
      }
      setReplyError(result.message);
      setReplyStatus("error");
    } finally {
      replyingRef.current = false;
    }
  }

  return (
    <>
      <SEO
        title="Ticket details"
        description="Read your Nexora support ticket and its replies."
        path="/account"
      />
      <div className="pt-16 md:pt-18">
        <section className="relative overflow-hidden bg-ink-900 py-12 text-white md:py-14">
          <div className="absolute inset-0 grid-bg" />
          <div className="container-mw container-px relative z-10">
            <Link
              to="/account/tickets"
              className="text-sm text-slate-300 transition-colors hover:text-white"
            >
              ← Back to my tickets
            </Link>
            <h1 className="mt-3 text-2xl font-extrabold tracking-tight md:text-3xl">
              {ticket ? ticket.title : "Ticket details"}
            </h1>
            {ticket && (
              <p className="mt-2 font-mono text-sm text-brand-300">{ticket.reference}</p>
            )}
          </div>
        </section>

        <section className="section-py bg-slate-50">
          <div className="container-mw container-px">
            <div className="mx-auto max-w-4xl">
              {justCreated && (
                <p
                  role="status"
                  className="mb-5 flex items-start gap-2 rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-700"
                >
                  <CheckCircle2 className="mt-0.5 h-4 w-4 flex-shrink-0" />
                  Ticket submitted. Our support team will be in touch — you can follow progress here.
                </p>
              )}

              {loadState === "loading" && (
                <div
                  role="status"
                  className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white p-12 text-sm text-slate-500"
                >
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading ticket...
                </div>
              )}

              {loadState === "error" && (
                <div
                  role="alert"
                  className="rounded-2xl border border-red-200 bg-red-50 p-8 text-center text-sm text-red-700"
                >
                  <AlertCircle className="mx-auto h-6 w-6" />
                  <p className="mt-3 font-semibold">
                    {notFound ? "Ticket not found" : "Could not load this ticket"}
                  </p>
                  <p className="mt-1">{loadError}</p>
                  <div className="mt-5 flex flex-wrap justify-center gap-3">
                    {!notFound && (
                      <button
                        type="button"
                        onClick={() => void load()}
                        className="rounded-lg border border-red-300 px-4 py-2 text-xs font-semibold hover:bg-red-100"
                      >
                        Retry
                      </button>
                    )}
                    <Link to="/account/tickets" className="btn-secondary !py-2 text-xs">
                      Back to my tickets
                    </Link>
                  </div>
                </div>
              )}

              {loadState === "loaded" && ticket && (
                <div className="grid gap-8 lg:grid-cols-3">
                  <div className="space-y-5 lg:col-span-1">
                    <div className="card">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2 text-brand-600">
                          <TicketIcon className="h-5 w-5" />
                          <span className="font-mono text-sm font-bold">{ticket.reference}</span>
                        </div>
                        <StatusBadge status={ticket.status} />
                      </div>
                      <h2 className="mt-4 text-lg font-bold leading-snug text-slate-900">
                        {ticket.title}
                      </h2>
                      <dl className="mt-5 space-y-3 text-xs">
                        <div className="flex items-center justify-between gap-3">
                          <dt className="text-slate-500">Category</dt>
                          <dd className="font-medium text-slate-700">
                            {FEEDBACK_TYPE_LABELS[ticket.type]}
                          </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <dt className="text-slate-500">Created</dt>
                          <dd className="text-right text-slate-700">
                            {formatTicketTime(ticket.createdAt)}
                          </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <dt className="text-slate-500">Last updated</dt>
                          <dd className="text-right text-slate-700">
                            {formatTicketTime(ticket.updatedAt)}
                          </dd>
                        </div>
                        {ticket.closedAt && (
                          <div className="flex items-center justify-between gap-3">
                            <dt className="text-slate-500">Closed at</dt>
                            <dd className="text-right text-slate-700">
                              {formatTicketTime(ticket.closedAt)}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </div>

                    {ticket.history.length > 0 && (
                      <div className="rounded-xl border border-slate-200 bg-white p-5">
                        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                          <Clock3 className="h-4 w-4 text-slate-400" />
                          Status history
                        </h3>
                        <ol className="mt-4 space-y-3 border-l border-slate-200 pl-4">
                          {ticket.history.map((event, index) => (
                            <li
                              key={`${event.at}-${index}`}
                              className="relative text-xs text-slate-500"
                            >
                              <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-brand-400" />
                              <span className="font-medium text-slate-700">
                                {formatTicketTime(event.at)}
                              </span>
                              <span className="ml-1">
                                {event.from ? `${event.from} → ` : "Created as "}
                                {event.to}
                              </span>
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </div>

                  <div className="space-y-6 lg:col-span-2">
                    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                      <h3 className="text-base font-bold text-slate-900">Reported issue</h3>
                      <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700">
                        {ticket.description}
                      </p>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                      <h3 className="text-base font-bold text-slate-900">Conversation</h3>
                      <p className="mt-1 text-xs text-slate-500">
                        Internal staff notes are never shown here.
                      </p>
                      <div className="mt-5">
                        <TicketThread entries={ticket.thread} />
                      </div>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                      <h3 className="text-base font-bold text-slate-900">Add a reply</h3>
                      {!canVisitorReply(ticket.status) ? (
                        <div className="mt-4 flex items-start gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs leading-relaxed text-slate-600">
                          <Info className="mt-0.5 h-4 w-4 flex-shrink-0 text-slate-400" />
                          <span>
                            This ticket is closed and can no longer be replied to. If you need more
                            help, submit a new ticket.
                          </span>
                        </div>
                      ) : (
                        <form onSubmit={sendReply} className="mt-4">
                          {replyStatus === "success" && (
                            <p
                              role="status"
                              className="mb-4 flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 p-3 text-xs text-green-700"
                            >
                              <CheckCircle2 className="h-4 w-4" />
                              Reply sent. We will follow up shortly.
                            </p>
                          )}
                          {replyStatus === "error" && replyError && (
                            <p
                              role="alert"
                              className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700"
                            >
                              <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                              {replyError}
                            </p>
                          )}
                          <textarea
                            value={replyBody}
                            onChange={(event) => {
                              setReplyBody(event.target.value);
                              if (replyStatus !== "submitting") setReplyStatus("idle");
                            }}
                            rows={4}
                            maxLength={5000}
                            placeholder="Add detail or reply to the support team..."
                            className="w-full resize-y rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm transition-colors focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
                          />
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                            <span className="text-[11px] text-slate-400">
                              {replyBody.trim().length} / 5000
                            </span>
                            <button
                              type="submit"
                              disabled={replyStatus === "submitting" || !replyBody.trim()}
                              className="btn-primary !px-5 !py-2.5 text-xs disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {replyStatus === "submitting" ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                  Sending...
                                </>
                              ) : (
                                <>
                                  <Send className="h-4 w-4" />
                                  Send reply
                                </>
                              )}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
