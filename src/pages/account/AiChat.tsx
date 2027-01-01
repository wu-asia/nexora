import { memo, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  Bot,
  Loader2,
  Menu,
  MessageSquarePlus,
  Send,
  ShieldAlert,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import {
  aiDeleteConversation,
  aiListConversations,
  aiListMessages,
  aiSendMessage,
  type AccountFailure,
  type AiChatMessage,
  type AiConversation,
} from "../../api/account";
import SafeMarkdown from "../../components/ai/SafeMarkdown";
import SEO from "../../components/SEO";
import { useAccount } from "../../context/AccountContext";
import { formatTicketTime } from "../../lib/ticketFormat";

const MAX_MESSAGE_CHARS = 4000;

/**
 * Registered-user AI customer service entry.
 *
 * The page shows friendly guidance for guests and unverified accounts, but the
 * real permission check lives on the server (`/api/ai`): only a signed-in,
 * active, email-verified account can call any of these endpoints.
 */
export default function AiChat() {
  const { user, status } = useAccount();

  if (status === "loading") {
    return (
      <div role="status" className="flex min-h-[60vh] items-center justify-center gap-2 pt-16 text-sm text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin" />
        Checking your session...
      </div>
    );
  }

  if (status !== "authenticated" || !user) {
    return (
      <AccessGuide
        title="Sign in to use Nexora AI"
        description="The AI assistant is available to registered users with a verified email address. Sign in, or create an account first — it only takes a moment."
        primary={{ to: "/login", label: "Sign in" }}
        secondary={{ to: "/register", label: "Create account" }}
      />
    );
  }

  if (!user.emailVerified) {
    return (
      <AccessGuide
        title="Verify your email to use Nexora AI"
        description={`Your account ${user.email} still needs email verification. Once verified, the AI assistant will be available here immediately.`}
        primary={{ to: "/verify-email", label: "Verify email" }}
        secondary={{ to: "/account", label: "Back to my account" }}
      />
    );
  }

  return <AiChatWorkspace />;
}

function AccessGuide({
  title,
  description,
  primary,
  secondary,
}: {
  title: string;
  description: string;
  primary: { to: string; label: string };
  secondary: { to: string; label: string };
}) {
  return (
    <>
      <SEO title="Nexora AI" description="AI-powered assistance for registered Nexora users." path="/ai-chat" />
      <div className="pt-16 md:pt-18">
        <section className="bg-slate-50 py-16">
          <div className="container-mw container-px">
            <div className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
              <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                <ShieldAlert className="h-6 w-6" />
              </span>
              <h1 className="mt-5 text-2xl font-bold text-slate-900">{title}</h1>
              <p role="status" className="mt-3 text-sm leading-relaxed text-slate-600">{description}</p>
              <div className="mt-6 flex flex-wrap justify-center gap-3">
                <Link to={primary.to} className="btn-primary !py-2.5">{primary.label}</Link>
                <Link to={secondary.to} className="btn-secondary !py-2.5">{secondary.label}</Link>
              </div>
              <p className="mt-6 text-xs text-slate-400">
                Access is enforced server-side; hiding this page's button would not grant access.
              </p>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}

interface FailureView {
  text: string;
  retryable: boolean;
  signIn: boolean;
  verify: boolean;
}

/** Maps HTTP/AI error codes to a user-facing, actionable message. */
function describeFailure(failure: AccountFailure): FailureView {
  const code = failure.code;
  const status = failure.status ?? 0;
  const base = { retryable: true, signIn: false, verify: false };
  if (code === "unauthorized" || status === 401) {
    return { ...base, retryable: false, signIn: true, text: "Your session has expired. Please sign in again." };
  }
  if (code === "forbidden" || code === "ai_chat_not_allowed" || status === 403) {
    return { ...base, retryable: false, verify: true, text: "A verified account is required to use AI chat." };
  }
  if (code === "csrf_failed") {
    return { ...base, text: "Security check failed. Refresh the page and try again." };
  }
  if (status === 429 || ["rate_limited", "ai_chat_concurrent_limit", "ai_quota_exceeded", "AI_QUOTA_EXCEEDED", "ai_rate_limited", "AI_RATE_LIMITED"].includes(code)) {
    const wait = failure.retryAfterSeconds ? ` Try again in ${failure.retryAfterSeconds} seconds.` : " Please wait a moment.";
    return { ...base, text: `Too many requests or your usage limit was reached.${wait}` };
  }
  if (status === 503 || ["ai_chat_disabled", "ai_global_quota_exceeded", "ai_provider_unavailable", "AI_PROVIDER_UNAVAILABLE"].includes(code)) {
    return { ...base, text: "The AI service is temporarily unavailable. Please try again later." };
  }
  if (["request_timeout", "ai_request_timeout", "AI_REQUEST_TIMEOUT"].includes(code)) {
    return { ...base, text: "The request timed out. Check your connection and try again." };
  }
  if (code === "network_error") {
    return { ...base, text: "Network connection failed. Check your connection and try again." };
  }
  return { ...base, text: failure.message || "Something went wrong. Please try again." };
}

function AiChatWorkspace() {
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [loadingConversations, setLoadingConversations] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [input, setInput] = useState("");
  const [validationError, setValidationError] = useState("");
  const [sending, setSending] = useState(false);
  const [waitingSeconds, setWaitingSeconds] = useState(0);
  const [sendError, setSendError] = useState<AccountFailure | null>(null);
  const [retryText, setRetryText] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const sendingRef = useRef(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const scrollBoxRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const activeIdRef = useRef<string | null>(null);
  // The conversation view the in-flight request belongs to ("new" while the
  // first turn of a fresh conversation is pending).
  const pendingViewRef = useRef<string | null>(null);

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  const refreshConversations = useCallback(async (): Promise<AiConversation[]> => {
    setLoadingConversations(true);
    const result = await aiListConversations();
    setLoadingConversations(false);
    if (!result.ok) {
      setLoadError(describeFailure(result).text);
      return [];
    }
    setConversations(result.conversations);
    return result.conversations;
  }, []);

  const refreshMessages = useCallback(async (id: string) => {
    setLoadingMessages(true);
    const result = await aiListMessages(id);
    setLoadingMessages(false);
    if (!result.ok) {
      setLoadError(describeFailure(result).text);
      return;
    }
    setMessages(result.messages);
    nearBottomRef.current = true;
  }, []);

  useEffect(() => {
    void refreshConversations();
  }, [refreshConversations]);

  // 12.2: preserve the scroll position — auto-scroll only when the user is
  // already reading the bottom of the list (or after a conversation switch).
  useEffect(() => {
    if (nearBottomRef.current) {
      bottomRef.current?.scrollIntoView?.({ behavior: "smooth" });
    }
  }, [messages.length, sending]);

  // 12.1: visible, self-updating wait indicator while the model works.
  useEffect(() => {
    if (!sending) {
      setWaitingSeconds(0);
      return;
    }
    const timer = setInterval(() => setWaitingSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [sending]);

  function handleScroll() {
    const el = scrollBoxRef.current;
    if (!el) return;
    nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }

  function newConversation() {
    setActiveId(null);
    setMessages([]);
    nearBottomRef.current = true;
    setSidebarOpen(false);
    setSendError(null);
    setRetryText(null);
    setNotice("");
    setValidationError("");
    setLoadError("");
  }

  function selectConversation(id: string) {
    setActiveId(id);
    setSidebarOpen(false);
    setSendError(null);
    setRetryText(null);
    setNotice("");
    setLoadError("");
    void refreshMessages(id);
  }

  function localId() {
    return `local-${globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)}`;
  }

  function nowStamp() {
    return new Date().toISOString();
  }

  function blankMessage(overrides: Partial<AiChatMessage>): AiChatMessage {
    return {
      messageId: localId(),
      role: "assistant",
      content: "",
      status: "completed",
      model: null,
      provider: null,
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
      latencyMs: null,
      errorCode: null,
      createdAt: nowStamp(),
      updatedAt: nowStamp(),
      ...overrides,
    };
  }

  async function send(text: string) {
    // Ref guard prevents a double click / double submit within the same tick.
    if (sendingRef.current) return;
    const clean = text.trim();
    if (!clean) {
      setValidationError("Enter a message.");
      return;
    }
    if (clean.length > MAX_MESSAGE_CHARS) {
      setValidationError(`Your message is too long (limit ${MAX_MESSAGE_CHARS} characters).`);
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setSendError(null);
    setValidationError("");
    setNotice("");
    setLoadError("");
    setRetryText(null);

    // 12.2: append the user turn locally and wait for the reply in place.
    // The conversation history is never re-fetched for the current view.
    const conversationIdAtSend = activeId;
    pendingViewRef.current = conversationIdAtSend ?? "new";
    const sentAt = performance.now();
    setMessages((prev) => [
      ...prev,
      blankMessage({
        messageId: localId(),
        role: "user",
        content: clean,
        status: "completed",
        createdAt: nowStamp(),
        updatedAt: nowStamp(),
        localOnly: true,
      }),
    ]);
    setInput("");

    const result = await aiSendMessage({ conversationId: conversationIdAtSend, message: clean });
    sendingRef.current = false;
    setSending(false);
    const waitMs = Math.round(performance.now() - sentAt);
    const sameView = pendingViewRef.current === (activeIdRef.current ?? "new");
    pendingViewRef.current = null;

    if (!result.ok) {
      setSendError(result);
      setRetryText(clean);
      setInput(clean); // never lose the draft
      // Keep the optimistic user turn; add a local failed placeholder so the
      // failure is visible without re-fetching the conversation.
      if (sameView) {
        setMessages((prev) => [
          ...prev,
          blankMessage({
            status: "failed",
            errorCode: result.code ?? String(result.status ?? "error"),
            localOnly: true,
          }),
        ]);
      }
      // First turn failed: the server may have created the conversation —
      // resync the sidebar only (allowed: explicit error-triggered resync)
      // so a retry targets the right conversation.
      if (!conversationIdAtSend) {
        const list = await refreshConversations();
        if (list.length > 0) setActiveId(list[0].conversationId);
      }
      return;
    }

    // 12.2 success path: append ONLY the assistant reply. The message list is
    // not reloaded, the panel is not remounted, scroll/input state survives.
    setActiveId(result.data.conversationId);
    void refreshConversations(); // sidebar title/count only, not the chat list
    if (sameView) {
      setMessages((prev) => [
        ...prev,
        blankMessage({
          messageId: result.data.messageId,
          content: result.data.content,
          model: result.data.model,
          latencyMs: result.data.timing?.upstream_ms ?? null,
          timing: result.data.timing ?? null,
          clientWaitMs: waitMs,
        }),
      ]);
    }
  }

  /** Retry the last failed turn without duplicating the local user bubble. */
  function retrySend() {
    if (!retryText || sendingRef.current) return;
    setMessages((prev) => {
      const next = [...prev];
      if (next.length && next[next.length - 1].localOnly && next[next.length - 1].status === "failed") {
        next.pop();
      }
      if (
        next.length &&
        next[next.length - 1].localOnly &&
        next[next.length - 1].role === "user" &&
        next[next.length - 1].content === retryText
      ) {
        next.pop(); // send() re-appends it
      }
      return next;
    });
    setSendError(null);
    void send(retryText);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    await send(input);
  }

  async function remove(id: string) {
    if (deleting) return;
    setDeleting(id);
    setNotice("");
    setLoadError("");
    const result = await aiDeleteConversation(id);
    setDeleting(null);
    setConfirming(null);
    if (!result.ok) {
      setLoadError(describeFailure(result).text);
      return;
    }
    if (activeId === id) {
      setActiveId(null);
      setMessages([]);
      setSendError(null);
      setRetryText(null);
    }
    await refreshConversations();
    setNotice("Conversation deleted.");
  }

  const failure = sendError ? describeFailure(sendError) : null;

  return (
    <>
      <SEO title="Nexora AI assistant" description="Chat with the Nexora AI assistant." path="/ai-chat" />
      <div className="pt-16 md:pt-18">
        <div className="mx-auto flex h-[calc(100vh-4rem)] max-w-7xl flex-col px-0 sm:px-4 md:h-[calc(100vh-4.5rem)]">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 sm:rounded-t-xl">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSidebarOpen((v) => !v)}
                aria-label="Toggle conversation list"
                className="rounded-lg border border-slate-200 p-2 text-slate-600 md:hidden"
              >
                {sidebarOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
              </button>
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-white">
                <Bot className="h-5 w-5" />
              </span>
              <div>
                <h1 className="text-base font-bold text-slate-900">Nexora AI</h1>
                <p className="text-xs text-slate-500">AI customer service · plain HTTP, no streaming</p>
              </div>
            </div>
            <button
              type="button"
              onClick={newConversation}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-semibold text-white hover:bg-brand-700"
            >
              <MessageSquarePlus className="h-4 w-4" />
              New conversation
            </button>
          </header>

          <div className="flex min-h-0 flex-1 border-x border-slate-200 bg-white sm:rounded-b-xl">
            {/* Conversation history — collapsible on mobile */}
            <aside
              className={`${sidebarOpen ? "flex" : "hidden"} w-full shrink-0 flex-col border-r border-slate-200 bg-slate-50 md:flex md:w-64 lg:w-72`}
              aria-label="Conversation history"
            >
              <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
                <h2 className="text-sm font-semibold text-slate-700">Conversations</h2>
                <span className="text-xs text-slate-400">{loadingConversations ? "…" : conversations.length}</span>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {loadingConversations ? (
                  <p role="status" className="p-4 text-xs text-slate-500">Loading conversations…</p>
                ) : conversations.length === 0 ? (
                  <p className="p-4 text-xs text-slate-500">No conversations yet. Send a message to start one.</p>
                ) : (
                  <ul className="divide-y divide-slate-200">
                    {conversations.map((c) => (
                      <li key={c.conversationId} className={activeId === c.conversationId ? "bg-brand-50" : ""}>
                        <div className="flex items-start gap-1 px-2 py-2">
                          <button
                            type="button"
                            onClick={() => selectConversation(c.conversationId)}
                            className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left"
                          >
                            <p className="truncate text-sm font-medium text-slate-800">{c.title || "Untitled conversation"}</p>
                            <p className="mt-1 truncate text-[11px] text-slate-500">
                              {c.messageCount} messages · {c.model || "no model"}
                            </p>
                          </button>
                          {confirming === c.conversationId ? (
                            <div className="flex shrink-0 flex-col gap-1">
                              <button
                                type="button"
                                disabled={deleting !== null}
                                onClick={() => void remove(c.conversationId)}
                                aria-label={`Confirm delete ${c.title}`}
                                className="rounded border border-red-300 bg-red-50 px-1.5 py-0.5 text-[11px] text-red-700"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirming(null)}
                                className="rounded border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-600"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirming(c.conversationId)}
                              aria-label={`Delete ${c.title}`}
                              className="shrink-0 rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </aside>

            {/* Chat area */}
            <section className="flex min-w-0 flex-1 flex-col">
              <div
                ref={scrollBoxRef}
                onScroll={handleScroll}
                className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6"
              >
                {loadError && (
                  <p role="alert" className="mb-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    {loadError}
                  </p>
                )}
                {notice && (
                  <p role="status" className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>
                )}

                {loadingMessages ? (
                  <p role="status" className="flex items-center gap-2 text-sm text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading messages…
                  </p>
                ) : messages.length === 0 ? (
                  <div className="flex h-full min-h-[220px] flex-col items-center justify-center text-center">
                    <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                      <Bot className="h-6 w-6" />
                    </span>
                    <h2 className="mt-4 text-lg font-bold text-slate-900">Welcome to Nexora AI</h2>
                    <p className="mt-2 max-w-md text-sm text-slate-500">
                      Ask about our services, technical support or anything else. Your conversations
                      are saved so you can continue them later.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {messages.map((m) => (
                      <MessageBubble key={m.messageId} message={m} />
                    ))}
                  </div>
                )}

                {sending && (
                  <p role="status" className="mt-4 flex items-center gap-2 text-sm text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Nexora AI is thinking…{waitingSeconds > 0 ? ` (${waitingSeconds}s)` : ""}
                    <span className="text-xs text-slate-400">
                      the reply arrives as one message — no streaming in this version
                    </span>
                  </p>
                )}
                <div ref={bottomRef} />
              </div>

              {failure && (
                <div role="alert" className="mx-3 mb-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 sm:mx-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-start gap-2">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      {failure.text}
                    </span>
                    <span className="flex flex-wrap gap-2">
                      {failure.retryable && retryText && (
                        <button
                          type="button"
                          disabled={sending}
                          onClick={retrySend}
                          className="rounded border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 disabled:opacity-60"
                        >
                          Retry
                        </button>
                      )}
                      {failure.signIn && (
                        <Link to="/login" className="rounded border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-red-700">Sign in</Link>
                      )}
                      {failure.verify && (
                        <Link to="/verify-email" className="rounded border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-red-700">Verify email</Link>
                      )}
                    </span>
                  </div>
                </div>
              )}

              <form onSubmit={submit} noValidate className="border-t border-slate-200 p-3 sm:p-4">
                <label htmlFor="ai-chat-message" className="sr-only">Message</label>
                <textarea
                  id="ai-chat-message"
                  value={input}
                  maxLength={MAX_MESSAGE_CHARS}
                  rows={2}
                  onChange={(e) => {
                    setInput(e.target.value);
                    if (validationError) setValidationError("");
                  }}
                  placeholder="Ask Nexora AI anything…"
                  className="w-full resize-y rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
                />
                {validationError && (
                  <p role="alert" className="mt-1 text-xs text-red-600">{validationError}</p>
                )}
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400">
                    {input.length}/{MAX_MESSAGE_CHARS} · Markdown supported in replies
                  </span>
                  <button
                    type="submit"
                    disabled={sending}
                    className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                    {sending ? "Sending…" : "Send"}
                  </button>
                </div>
              </form>
            </section>
          </div>
        </div>
      </div>
    </>
  );
}

const MessageBubble = memo(function MessageBubble({ message }: { message: AiChatMessage }) {
  const isUser = message.role === "user";
  return (
    <div className={`flex gap-3 ${isUser ? "flex-row-reverse" : ""}`}>
      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${isUser ? "bg-slate-200 text-slate-600" : "bg-brand-600 text-white"}`}>
        {isUser ? <UserRound className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
      </span>
      <div className={`max-w-[85%] rounded-2xl px-4 py-3 sm:max-w-[75%] ${isUser ? "bg-brand-600 text-white" : "border border-slate-200 bg-slate-50"}`}>
        {message.status === "pending" ? (
          <p className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Generating a reply…
          </p>
        ) : message.status === "failed" ? (
          <p className="text-sm text-red-600">
            This reply failed{message.errorCode ? ` (${message.errorCode})` : ""}. Your message was saved; use Retry to try again.
          </p>
        ) : isUser ? (
          <p className="whitespace-pre-wrap break-words text-sm">{message.content}</p>
        ) : (
          <SafeMarkdown text={message.content} />
        )}
        <p className={`mt-1.5 text-[10px] ${isUser ? "text-brand-100" : "text-slate-400"}`}>
          {message.model ? `${message.model} · ` : ""}
          {formatTicketTime(message.createdAt)}
          {typeof message.clientWaitMs === "number"
            ? ` · waited ${(message.clientWaitMs / 1000).toFixed(1)}s`
            : ""}
        </p>
      </div>
    </div>
  );
});
