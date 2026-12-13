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
        setLookupError(result.ok ? "未找到工单信息。" : result.message);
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
      setLookupError("客服工单服务尚未配置，请稍后再试。");
      setLookupStatus("error");
      return;
    }
    if (!reference || !accessToken) {
      setLookupError("请同时填写工单编号和访问凭证。");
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
      setReplyError("回复内容需在 1–5000 个字符之间。");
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
                查询你的工单
              </h1>
              <p className="mt-6 text-lg leading-relaxed text-slate-300">
                使用工单编号和创建时获得的访问凭证查看进度与客服回复。
                两项信息都不会出现在网址中。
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
                          输入访问信息
                        </h2>
                        <p className="mt-1 text-xs text-slate-500">
                          编号形如 NX-8K3M4Q7T，访问凭证为创建时显示的长字符串。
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
                          工单编号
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
                          访问凭证
                        </label>
                        <div className="relative">
                          <input
                            id="ticket-token"
                            type={showToken ? "text" : "password"}
                            value={accessTokenInput}
                            onChange={(e) => setAccessTokenInput(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 bg-white px-4 py-3 pr-12 font-mono text-xs transition-colors focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
                            placeholder="创建工单时显示的访问凭证"
                            autoComplete="off"
                            spellCheck={false}
                          />
                          <button
                            type="button"
                            onClick={() => setShowToken((v) => !v)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
                            aria-label={showToken ? "隐藏访问凭证" : "显示访问凭证"}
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
                            查询中...
                          </>
                        ) : (
                          <>
                            <Search className="h-4 w-4" />
                            查询工单
                          </>
                        )}
                      </button>
                    </div>

                    <p className="mt-4 flex items-start gap-2 text-[11px] leading-relaxed text-slate-400">
                      <LockKeyhole className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
                      访问凭证仅保存在当前浏览器标签页的会话存储中，刷新页面后会自动恢复；不会写入网址。
                    </p>
                  </form>

                  <p className="mt-6 text-center text-sm text-slate-500">
                    还没有工单？
                    <Link to="/support" className="ml-1 font-semibold text-brand-600 hover:underline">
                      提交一个新工单
                    </Link>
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
                          <dt className="text-slate-500">分类</dt>
                          <dd className="font-medium text-slate-700">
                            {FEEDBACK_TYPE_LABELS[ticket.type]}
                          </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <dt className="text-slate-500">创建时间</dt>
                          <dd className="text-right text-slate-700">
                            {formatTicketTime(ticket.createdAt)}
                          </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <dt className="text-slate-500">最近更新</dt>
                          <dd className="text-right text-slate-700">
                            {formatTicketTime(ticket.updatedAt)}
                          </dd>
                        </div>
                        {ticket.closedAt && (
                          <div className="flex items-center justify-between gap-3">
                            <dt className="text-slate-500">关闭时间</dt>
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
                        清除本标签页保存的凭证
                      </button>
                    </div>

                    {ticket.history.length > 0 && (
                      <div className="rounded-xl border border-slate-200 bg-white p-5">
                        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                          <Clock3 className="h-4 w-4 text-slate-400" />
                          状态记录
                        </h3>
                        <ol className="mt-4 space-y-3 border-l border-slate-200 pl-4">
                          {ticket.history.map((event, index) => (
                            <li key={`${event.at}-${index}`} className="relative text-xs text-slate-500">
                              <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-brand-400" />
                              <span className="font-medium text-slate-700">
                                {formatTicketTime(event.at)}
                              </span>
                              <span className="ml-1">
                                {event.from ? `${event.from} → ` : "创建为 "}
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
                      <h3 className="text-base font-bold text-slate-900">问题内容</h3>
                      <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700">
                        {ticket.description}
                      </p>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                      <h3 className="text-base font-bold text-slate-900">沟通记录</h3>
                      <p className="mt-1 text-xs text-slate-500">
                        客服内部备注不会显示在这里。
                      </p>
                      <div className="mt-5">
                        <TicketThread entries={ticket.thread} />
                      </div>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                      <h3 className="text-base font-bold text-slate-900">继续回复</h3>

                      {!canVisitorReply(ticket.status) ? (
                        <div className="mt-4 flex items-start gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs leading-relaxed text-slate-600">
                          <Info className="mt-0.5 h-4 w-4 flex-shrink-0 text-slate-400" />
                          <span>
                            该工单已关闭，无法继续回复。如需进一步协助，请提交一张新工单。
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
                              回复已发送，我们会尽快跟进。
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
                            placeholder="补充信息或回复客服..."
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
                                  发送中...
                                </>
                              ) : (
                                <>
                                  <Send className="h-4 w-4" />
                                  发送回复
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
