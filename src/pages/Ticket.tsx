import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  Eye,
  EyeOff,
  Info,
  Loader2,
  LockKeyhole,
  Search,
  Send,
  Ticket as TicketIcon,
} from "lucide-react";
import SEO from "../components/SEO";
import StatusBadge from "../components/support/StatusBadge";
import TicketThread from "../components/support/TicketThread";
import {
  lookupTicket,
  replyToTicket,
  type TicketDetail,
} from "../api/feedback";
import {
  clearTicketCredentials,
  loadTicketCredentials,
  saveTicketCredentials,
  type TicketCredentials,
} from "../lib/ticketCredentials";
import {
  canVisitorReply,
  FEEDBACK_TYPE_LABELS,
  formatTicketTime,
} from "../lib/ticketFormat";
import { getApiBaseUrl } from "../config/site";
import { useScrollReveal } from "../hooks/useScrollReveal";

type LookupStatus = "idle" | "loading" | "loaded" | "error";
type ReplyStatus = "idle" | "submitting" | "success" | "error";

interface LocationCredentials {
  reference?: unknown;
  accessToken?: unknown;
}

export default function Ticket() {
  useScrollReveal();

  const location = useLocation();
  const navigate = useNavigate();
  const apiConfigured = Boolean(getApiBaseUrl());

  const [referenceInput, setReferenceInput] = useState("");
  const [accessTokenInput, setAccessTokenInput] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [credentials, setCredentials] = useState<TicketCredentials | null>(null);
  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [lookupStatus, setLookupStatus] = useState<LookupStatus>("idle");
  const [lookupError, setLookupError] = useState("");

  const [replyBody, setReplyBody] = useState("");
  const [replyStatus, setReplyStatus] = useState<ReplyStatus>("idle");
  const [replyError, setReplyError] = useState("");

  const restoredRef = useRef(false);
  const replyingRef = useRef(false);

  const performLookup = useCallback(
    async (pair: TicketCredentials) => {
      setLookupStatus("loading");
      setLookupError("");
      setTicket(null);
      setReplyStatus("idle");
      setReplyError("");

      const result = await lookupTicket(pair.reference, pair.accessToken);
      if (!result.ok || !result.ticket) {
        // A bad credential pair must not be restored again on the next reload.
        clearTicketCredentials();
        setCredentials(null);
        setLookupError(result.ok ? "No ticket matched those details." : result.message);
        setLookupStatus("error");
        return;
      }

      setTicket(result.ticket);
      setCredentials(pair);
      setReferenceInput(pair.reference);
      setAccessTokenInput(pair.accessToken);
      saveTicketCredentials(pair);
      setLookupStatus("loaded");
    },
    []
  );

  // Refresh recovery: only the credential pair is restored. Ticket content is
  // fetched again from the server, so no stale messages live in browser storage.
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;

    const fromState = location.state as LocationCredentials | null;
    const stored = loadTicketCredentials();
    const pair =
      typeof fromState?.reference === "string" &&
      typeof fromState?.accessToken === "string" &&
      fromState.reference &&
      fromState.accessToken
        ? { reference: fromState.reference, accessToken: fromState.accessToken }
        : stored;

    if (fromState?.reference && fromState?.accessToken) {
      // Consume the navigation state so a reload cannot re-post credentials
      // from history. The pair now lives in tab-scoped sessionStorage instead.
      navigate(location.pathname, { replace: true, state: null });
    }

    if (pair) {
      setReferenceInput(pair.reference);
      setAccessTokenInput(pair.accessToken);
      void performLookup(pair);
    }
  }, [location, navigate, performLookup]);

  const handleLookup = (e: FormEvent) => {
    e.preventDefault();
    const reference = referenceInput.trim();
    const accessToken = accessTokenInput.trim();

    if (!apiConfigured) {
      setLookupError("The support service is not configured yet. Please try again later.");
      setLookupStatus("error");
      return;
    }
    if (!reference || !accessToken) {
      setLookupError("Enter both the ticket reference and the access code.");
      setLookupStatus("error");
      return;
    }
    void performLookup({ reference, accessToken });
  };

  const handleReply = async (e: FormEvent) => {
    e.preventDefault();
    if (!ticket || !credentials || replyingRef.current) return;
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
      const result = await replyToTicket(
        credentials.reference,
        credentials.accessToken,
        body
      );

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

      if (result.code === "invalid_credentials") {
        clearTicketCredentials();
        setCredentials(null);
        setTicket(null);
        setLookupError(result.message);
        setLookupStatus("error");
      }
      setReplyError(result.message);
      setReplyStatus("error");
    } finally {
      replyingRef.current = false;
    }
  };

  const forgetTicket = () => {
    clearTicketCredentials();
    setCredentials(null);
    setTicket(null);
    setLookupStatus("idle");
    setLookupError("");
    setReplyBody("");
    setReplyStatus("idle");
    setReplyError("");
    setAccessTokenInput("");
  };

  return (
    <>
      <SEO
        title="My Tickets"
        description="Look up a Nexora support ticket with its reference and access code, read staff replies and send follow-ups."
        path="/ticket"
      />
      <div className="pt-16 md:pt-18">
        <section className="relative overflow-hidden bg-ink-900 py-20 text-white md:py-28">
          <div className="absolute inset-0 grid-bg" />
          <div className="absolute -right-32 top-10 h-80 w-80 rounded-full bg-accent-600/20 blur-[120px]" />
          <div className="container-mw container-px relative z-10">
            <div className="reveal mx-auto max-w-3xl text-center">
              <span className="text-sm font-semibold uppercase tracking-wider text-brand-400">
                Ticket Lookup
              </span>
              <h1 className="mt-3 text-4xl font-extrabold tracking-tight md:text-5xl">
                Track your ticket
              </h1>
              <p className="mt-6 text-lg leading-relaxed text-slate-300">
                Use the ticket reference and the access code from your submission to
                check progress and read staff replies. Neither value ever appears in
                the address bar.
              </p>
            </div>
          </div>
        </section>

        <section className="section-py bg-white">
          <div className="container-mw container-px">
            <div className="mx-auto max-w-6xl space-y-8">
              {!ticket && (
                <div className="reveal mx-auto max-w-2xl">
                  <form
                    onSubmit={handleLookup}
                    className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-8"
                  >
                    <div className="flex items-center gap-3">
                      <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
                        <Search className="h-5 w-5" />
                      </span>
                      <div>
                        <h2 className="text-xl font-bold text-slate-900">
                          Enter your access details
                        </h2>
                        <p className="mt-1 text-xs text-slate-500">
                          The reference looks like NX-8K3M4Q7T; the access code is the long string shown when the ticket was created.
                        </p>
                      </div>
                    </div>

                    {lookupError && (
                      <div
                        role="alert"
                        className="mt-5 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-xs leading-relaxed text-red-700"
                      >
                        <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                        <span>{lookupError}</span>
                      </div>
                    )}

                    <div className="mt-6 space-y-5">
                      <div>
                        <label htmlFor="ticket-reference" className="mb-1.5 block text-sm font-medium text-slate-700">
                          Ticket reference
                        </label>
                        <input
                          id="ticket-reference"
                          value={referenceInput}
                          onChange={(e) => setReferenceInput(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-4 py-3 font-mono text-sm uppercase transition-colors focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
                          placeholder="NX-8K3M4Q7T"
                          autoComplete="off"
                        />
                      </div>

                      <div>
                        <label htmlFor="ticket-token" className="mb-1.5 block text-sm font-medium text-slate-700">
                          Access code
                        </label>
                        <div className="relative">
                          <input
                            id="ticket-token"
                            type={showToken ? "text" : "password"}
                            value={accessTokenInput}
                            onChange={(e) => setAccessTokenInput(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 bg-white px-4 py-3 pr-12 font-mono text-xs transition-colors focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
                            placeholder="The access code shown when the ticket was created"
                            autoComplete="off"
                            spellCheck={false}
                          />
                          <button
                            type="button"
                            onClick={() => setShowToken((v) => !v)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
                            aria-label={showToken ? "Hide access code" : "Show access code"}
                          >
                            {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>

                      <button
                        type="submit"
                        disabled={lookupStatus === "loading"}
                        className="btn-primary w-full disabled:cursor-not-allowed disabled:opacity-70"
                      >
                        {lookupStatus === "loading" ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Looking up...
                          </>
                        ) : (
                          <>
                            <Search className="h-4 w-4" />
                            Track ticket
                          </>
                        )}
                      </button>
                    </div>

                    <p className="mt-4 flex items-start gap-2 text-[11px] leading-relaxed text-slate-400">
                      <LockKeyhole className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
                      The access code is kept only in this tab's session storage, restored after a refresh, and never written into the URL.
                    </p>
                  </form>

                  <p className="mt-6 text-center text-sm text-slate-500">
                    No ticket yet?
                    <Link to="/support" className="ml-1 font-semibold text-brand-600 hover:underline">
                      Submit a new ticket
                    </Link>
                  </p>
                  <p className="mt-3 text-center text-xs leading-relaxed text-slate-500">
                    Signed in?{" "}
                    <Link to="/account/tickets" className="font-semibold text-brand-600 hover:underline">
                      Open your account tickets
                    </Link>{" "}
                    or{" "}
                    <Link to="/login" className="font-semibold text-brand-600 hover:underline">
                      sign in
                    </Link>{" "}
                    to see every ticket you submitted while signed in.
                  </p>
                </div>
              )}

              {ticket && (
                <div className="grid gap-8 lg:grid-cols-3">
                  <div className="space-y-5 lg:col-span-1">
                    <div className="card">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2 text-brand-600">
                          <TicketIcon className="h-5 w-5" />
                          <span className="font-mono text-sm font-bold">
                            {ticket.reference}
                          </span>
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
                      <button
                        type="button"
                        onClick={forgetTicket}
                        className="mt-6 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 transition-colors hover:text-brand-600"
                      >
                        <EyeOff className="h-3.5 w-3.5" />
                        Forget the credentials saved in this tab
                      </button>
                    </div>

                    {ticket.history.length > 0 && (
                      <div className="rounded-xl border border-slate-200 bg-white p-5">
                        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                          <Clock3 className="h-4 w-4 text-slate-400" />
                          Status history
                        </h3>
                        <ol className="mt-4 space-y-3 border-l border-slate-200 pl-4">
                          {ticket.history.map((event, index) => (
                            <li key={`${event.at}-${index}`} className="relative text-xs text-slate-500">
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
                            This ticket is closed and can no longer be replied to. If you need more help, submit a new ticket.
                          </span>
                        </div>
                      ) : (
                        <form onSubmit={handleReply} className="mt-4">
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
                            onChange={(e) => {
                              setReplyBody(e.target.value);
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
