import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  Bot,
  ChevronDown,
  Loader2,
  Menu,
  MessageSquarePlus,
  Send,
  Square,
  ShieldAlert,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import {
  aiChatRequestStatus,
  aiChatStream,
  aiDeleteConversation,
  aiListConversations,
  aiListMessages,
  aiSendMessage,
  type AccountFailure,
  type AiChatMessage,
  type AiConversation,
  type AiStreamServerEvent,
} from "../../api/account";
import SafeMarkdown from "./SafeMarkdown";
import { useAccount } from "../../context/AccountContext";
import { formatTicketTime } from "../../lib/ticketFormat";

const MAX_MESSAGE_CHARS = 4000;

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

/**
 * The right-hand AI customer-service panel (section 13).
 *
 * Rendering contract: the parent keeps this component MOUNTED across
 * open/close toggles — `open` only toggles CSS classes. Conversation,
 * message, draft and in-flight request state therefore survive closing and
 * reopening without any refetch, remount or page reload.
 */
export default function AiChatPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user, status } = useAccount();

  return (
    <div
      data-testid="ai-chat-panel"
      role="dialog"
      aria-label="Nexora AI chat"
      aria-hidden={!open}
      className={`fixed right-0 top-0 z-40 flex h-[100dvh] w-full flex-col overflow-hidden border-l border-slate-200 bg-white shadow-2xl transition-transform duration-300 ease-out md:bottom-3 md:top-3 md:h-auto md:w-[420px] md:rounded-2xl ${
        open ? "translate-x-0" : "pointer-events-none translate-x-full"
      }`}
    >
      <PanelHeader onClose={onClose} />

      {status === "loading" ? (
        <div role="status" className="flex flex-1 items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          Checking your session...
        </div>
      ) : status !== "authenticated" || !user ? (
        <PanelGuide
          onClose={onClose}
          title="Sign in to use Nexora AI"
          description="The AI assistant is available to registered users with a verified email address. Sign in, or create an account first — it only takes a moment."
          primary={{ to: "/login", label: "Sign in" }}
          secondary={{ to: "/register", label: "Create account" }}
        />
      ) : !user.emailVerified ? (
        <PanelGuide
          onClose={onClose}
          title="Verify your email to use Nexora AI"
          description={`Your account ${user.email} still needs email verification. Once verified, the AI assistant will be available here immediately.`}
          primary={{ to: "/verify-email", label: "Verify email" }}
          secondary={{ to: "/account", label: "Back to my account" }}
        />
      ) : (
        <ChatBody />
      )}
    </div>
  );
}

function PanelHeader({ onClose }: { onClose: () => void }) {
  return (
    <header className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white">
          <Bot className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h2 className="truncate text-sm font-bold text-slate-900">Nexora AI</h2>
          <p className="truncate text-[11px] text-slate-500">AI customer service · replies stream in real time</p>
        </div>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close AI chat panel"
        className="shrink-0 rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50"
      >
        <X className="h-4 w-4" />
      </button>
    </header>
  );
}

function PanelGuide({
  onClose,
  title,
  description,
  primary,
  secondary,
}: {
  onClose: () => void;
  title: string;
  description: string;
  primary: { to: string; label: string };
  secondary: { to: string; label: string };
}) {
  // Navigating closes the panel: a fresh page load would lose panel state.
  return (
    <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
        <ShieldAlert className="h-6 w-6" />
      </span>
      <h3 className="mt-4 text-lg font-bold text-slate-900">{title}</h3>
      <p className="mt-2 text-sm leading-relaxed text-slate-600">{description}</p>
      <div className="mt-5 flex flex-wrap justify-center gap-3">
        <Link to={primary.to} onClick={onClose} className="btn-primary !py-2.5">{primary.label}</Link>
        <Link to={secondary.to} onClick={onClose} className="btn-secondary !py-2.5">{secondary.label}</Link>
      </div>
      <p className="mt-5 text-xs text-slate-400">Access is enforced server-side; hiding this button would not grant access.</p>
    </div>
  );
}

/** Full chat workspace: conversation sidebar + messages + composer. */
function ChatBody() {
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
  // --- Phase 16 streaming state ---
  const streamAbortRef = useRef<AbortController | null>(null);
  // Set once the backend proves it has no /chat/stream route (stale build):
  // subsequent sends skip the stream attempt entirely.
  const streamUnavailableRef = useRef(false);
  const lastRequestIdRef = useRef<string | null>(null);
  const [firstDeltaSeen, setFirstDeltaSeen] = useState(false);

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

  // Initial load happens when the panel is first opened (the dock mounts this
  // component lazily); reopening later reuses everything already in state.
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

  /**
   * True when the stream attempt failed before the backend accepted the turn
   * (stale build without the route, or streaming disabled): nothing was
   * consumed, so resending through the plain JSON API is safe. Failures that
   * arrive mid-stream (status 0) are never auto-fallback — the upstream may
   * have already processed the turn.
   */
  function isStreamCapabilityFailure(result: AccountFailure): boolean {
    return (
      result.status === 404 ||
      (result.status === 400 && result.code === "AI_INVALID_REQUEST")
    );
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
    lastRequestIdRef.current = null;

    // 12.2: append the user turn locally and wait for the reply in place.
    // The conversation history is never re-fetched for the current view.
    const conversationIdAtSend = activeId;
    pendingViewRef.current = conversationIdAtSend ?? "new";
    const sentAt = performance.now();
    const streaming = !streamUnavailableRef.current;
    const assistantLocalId = streaming ? localId() : null;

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
      // Phase 16: while streaming, a pending placeholder grows delta by delta.
      ...(assistantLocalId
        ? [blankMessage({ messageId: assistantLocalId, status: "pending" as const })]
        : []),
    ]);
    setInput("");

    if (!streaming) {
      await sendNonStreaming({ clean, conversationIdAtSend, sentAt, skipUserBubble: true });
      return;
    }

    let contentReceived = false;
    const patchAssistant = (overrides: Partial<AiChatMessage>) =>
      setMessages((prev) =>
        prev.map((m) => (m.messageId === assistantLocalId ? { ...m, ...overrides } : m))
      );

    const controller = new AbortController();
    streamAbortRef.current = controller;
    const result = await aiChatStream(
      { conversationId: conversationIdAtSend, message: clean },
      {
        signal: controller.signal,
        onEvent: (event: AiStreamServerEvent) => {
          if (event.type === "message_start" && typeof event.data.request_id === "string") {
            lastRequestIdRef.current = event.data.request_id;
          } else if (event.type === "first_delta") {
            setFirstDeltaSeen(true);
          } else if (event.type === "content_delta") {
            contentReceived = true;
            setMessages((prev) =>
              prev.map((m) =>
                m.messageId === assistantLocalId
                  ? { ...m, status: "completed", content: m.content + event.data.text }
                  : m
              )
            );
          } else if (event.type === "message_complete") {
            patchAssistant({
              status: "completed",
              timing: event.data.timing ?? null,
              clientWaitMs: Math.round(performance.now() - sentAt),
              ...(event.data.truncated ? { errorCode: "AI_STREAM_TRUNCATED" } : {}),
            });
          } else if (event.type === "cancelled") {
            setMessages((prev) => prev.filter((m) => m.messageId !== assistantLocalId));
          }
        },
      }
    );
    streamAbortRef.current = null;

    if (result.ok) {
      sendingRef.current = false;
      setSending(false);
      setFirstDeltaSeen(false);
      pendingViewRef.current = null;
      if (result.cancelled && assistantLocalId) {
        // Client-side stop: the server's cancelled event may not arrive once
        // the socket is gone — drop the placeholder here (content discarded).
        setMessages((prev) => prev.filter((m) => m.messageId !== assistantLocalId));
      }
      void refreshConversations(); // sidebar title/count only, not the chat list
      if (result.truncated) {
        setNotice("The reply was cut off upstream — the generated part has been kept.");
      }
      return;
    }

    if (isStreamCapabilityFailure(result) && !contentReceived) {
      streamUnavailableRef.current = true;
      // Remove only the assistant placeholder; the user turn stays visible
      // and the legacy flow appends the reply without re-fetching history.
      setMessages((prev) => prev.filter((m) => m.messageId !== assistantLocalId));
      await sendNonStreaming({ clean, conversationIdAtSend, sentAt, skipUserBubble: true });
      return;
    }

    sendingRef.current = false;
    setSending(false);
    setFirstDeltaSeen(false);
    const waitMs = Math.round(performance.now() - sentAt);
    const sameView = pendingViewRef.current === (activeIdRef.current ?? "new");
    pendingViewRef.current = null;

    setSendError(result);
    if (!contentReceived) {
      // Nothing streamed: drop the placeholder, offer the standard retry.
      if (sameView) {
        setMessages((prev) => prev.filter((m) => m.messageId !== assistantLocalId));
      }
      setRetryText(clean);
      setInput(clean); // never lose the draft
    } else {
      // Partial content reached the UI — keep it visible. Ambiguous failures
      // (upstream outcome unknown) must not offer a blind resend; retrySend
      // checks the request status first.
      patchAssistant({ errorCode: result.code, clientWaitMs: waitMs });
      if (!result.ambiguous) {
        setRetryText(clean);
        setInput(clean);
      }
    }
    // First turn failed: resync the sidebar only (same as the legacy path).
    if (!conversationIdAtSend) {
      const list = await refreshConversations();
      if (list.length > 0 && sameView) setActiveId(list[0].conversationId);
    }
  }

  /** User stop button: cancels the in-flight stream (no auto second request). */
  function stopStreaming() {
    streamAbortRef.current?.abort();
  }

  /** Original Phase 12/13 non-streaming turn — also the stale-build fallback. */
  async function sendNonStreaming({
    clean,
    conversationIdAtSend,
    sentAt,
    skipUserBubble,
  }: {
    clean: string;
    conversationIdAtSend: string | null;
    sentAt: number;
    skipUserBubble: boolean;
  }) {
    const result = await aiSendMessage({ conversationId: conversationIdAtSend, message: clean });
    sendingRef.current = false;
    setSending(false);
    setFirstDeltaSeen(false);
    const waitMs = Math.round(performance.now() - sentAt);
    const sameView = pendingViewRef.current === (activeIdRef.current ?? "new");
    pendingViewRef.current = null;

    if (!result.ok) {
      setSendError(result);
      setRetryText(clean);
      setInput(clean); // never lose the draft
      if (sameView) {
        setMessages((prev) => [
          ...prev,
          blankMessage({
            status: "failed",
            errorCode: result.code ?? String(result.status ?? "error"),
            clientWaitMs: waitMs,
            localOnly: true,
          }),
        ]);
      }
      if (!conversationIdAtSend) {
        const list = await refreshConversations();
        if (list.length > 0 && sameView) setActiveId(list[0].conversationId);
      }
      return;
    }

    void refreshConversations(); // sidebar title/count only, not the chat list
    if (sameView) {
      setActiveId(result.data.conversationId);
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

  /**
   * Retry the last failed turn without duplicating the local user bubble.
   * Phase 16: when the failed turn was a stream with a known request id, the
   * request status is checked first — completed turns are fetched instead of
   * resent, and ambiguous (pending) turns are never resent.
   */
  async function retrySend() {
    if (!retryText || sendingRef.current) return;
    const requestId = lastRequestIdRef.current;
    if (requestId) {
      const status = await aiChatRequestStatus(requestId);
      if (status.ok) {
        if (status.state === "completed" || status.state === "truncated") {
          setSendError(null);
          setRetryText(null);
          setInput("");
          setNotice("The previous request already finished — the conversation was refreshed instead of resending.");
          if (activeIdRef.current) await refreshMessages(activeIdRef.current);
          return;
        }
        if (status.state === "pending") {
          setSendError(null);
          setNotice("The previous request is still processing or its outcome is unknown. Refresh later — resending was blocked to avoid double billing.");
          return;
        }
        // failed / released / cancelled / unknown: a clean resend is allowed.
      }
    }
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

  function submit() {
    void send(input);
  }

  /**
   * Enter sends, Shift+Enter inserts a newline. During IME composition the
   * Enter key must never send — guarded via `isComposing`,
   * `nativeEvent.isComposing` and the legacy `keyCode === 229`.
   */
  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter") return;
    const composing =
      event.isComposing ||
      (event.nativeEvent as KeyboardEvent | undefined)?.isComposing === true ||
      event.keyCode === 229;
    if (composing || event.shiftKey) return;
    event.preventDefault();
    submit();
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
  const activeConversation = conversations.find((c) => c.conversationId === activeId);

  return (
    <div className="flex min-h-0 flex-1">
      {/* Conversation history — collapsible on mobile */}
      <aside
        className={`${sidebarOpen ? "flex" : "hidden"} w-full shrink-0 flex-col border-r border-slate-200 bg-slate-50 md:flex md:w-52`}
        aria-label="Conversation history"
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2.5">
          <h3 className="text-xs font-semibold text-slate-700">Conversations</h3>
          <span className="text-xs text-slate-400">{loadingConversations ? "…" : conversations.length}</span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {loadingConversations ? (
            <p role="status" className="p-3 text-xs text-slate-500">Loading…</p>
          ) : conversations.length === 0 ? (
            <p className="p-3 text-xs text-slate-500">No conversations yet. Send a message to start one.</p>
          ) : (
            <ul className="divide-y divide-slate-200">
              {conversations.map((c) => (
                <li key={c.conversationId} className={activeId === c.conversationId ? "bg-brand-50" : ""}>
                  <div className="flex items-start gap-1 px-1.5 py-1.5">
                    <button
                      type="button"
                      onClick={() => selectConversation(c.conversationId)}
                      className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left"
                    >
                      <p className="truncate text-[13px] font-medium text-slate-800">{c.title || "Untitled conversation"}</p>
                      <p className="mt-0.5 truncate text-[10px] text-slate-500">{c.messageCount} messages</p>
                    </button>
                    {confirming === c.conversationId ? (
                      <div className="flex shrink-0 flex-col gap-1">
                        <button
                          type="button"
                          disabled={deleting !== null}
                          onClick={() => void remove(c.conversationId)}
                          aria-label={`Confirm delete ${c.title}`}
                          className="rounded border border-red-300 bg-red-50 px-1 py-0.5 text-[10px] text-red-700"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirming(null)}
                          className="rounded border border-slate-200 px-1 py-0.5 text-[10px] text-slate-600"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirming(c.conversationId)}
                        aria-label={`Delete ${c.title}`}
                        className="shrink-0 rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>

      {/* Chat column */}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Panel sub-bar: current conversation + new conversation */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            aria-label="Toggle conversation list"
            className="rounded-lg border border-slate-200 p-1.5 text-slate-600 md:hidden"
          >
            {sidebarOpen ? <X className="h-3.5 w-3.5" /> : <Menu className="h-3.5 w-3.5" />}
          </button>
          <p className="min-w-0 flex-1 truncate text-xs text-slate-500" aria-label="Current conversation">
            {activeConversation ? `Current: ${activeConversation.title || "Untitled conversation"}` : "New conversation"}
          </p>
          <button
            type="button"
            onClick={newConversation}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-brand-200 bg-brand-50 px-2 py-1.5 text-xs font-semibold text-brand-700 hover:bg-brand-100"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            New
          </button>
        </div>

        <div
          ref={scrollBoxRef}
          onScroll={handleScroll}
          data-testid="ai-chat-scroll"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4"
        >
          {loadError && (
            <p role="alert" className="mb-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {loadError}
            </p>
          )}
          {notice && (
            <p role="status" className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700">{notice}</p>
          )}

          {loadingMessages ? (
            <p role="status" className="flex items-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading messages…
            </p>
          ) : messages.length === 0 ? (
            <div className="flex h-full min-h-[180px] flex-col items-center justify-center text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                <Bot className="h-6 w-6" />
              </span>
              <h3 className="mt-3 text-base font-bold text-slate-900">Welcome to Nexora AI</h3>
              <p className="mt-2 text-xs leading-relaxed text-slate-500">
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
            <p role="status" className="mt-4 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {firstDeltaSeen
                ? "Receiving the reply…"
                : `Nexora AI is thinking…${waitingSeconds > 0 ? ` (${waitingSeconds}s elapsed)` : ""}`}
            </p>
          )}
          <div ref={bottomRef} />
        </div>

        {failure && (
          <div role="alert" className="mx-3 mb-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-start gap-1.5">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {failure.text}
              </span>
              <span className="flex flex-wrap gap-2">
                {failure.retryable && retryText && (
                  <button
                    type="button"
                    disabled={sending}
                    onClick={retrySend}
                    className="rounded border border-red-300 bg-white px-2 py-1 text-[11px] font-semibold text-red-700 disabled:opacity-60"
                  >
                    Retry
                  </button>
                )}
                {failure.signIn && (
                  <Link to="/login" className="rounded border border-red-300 bg-white px-2 py-1 text-[11px] font-semibold text-red-700">Sign in</Link>
                )}
                {failure.verify && (
                  <Link to="/verify-email" className="rounded border border-red-300 bg-white px-2 py-1 text-[11px] font-semibold text-red-700">Verify email</Link>
                )}
              </span>
            </div>
          </div>
        )}

        <div className="shrink-0 border-t border-slate-200 p-3">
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
            onKeyDown={handleKeyDown}
            placeholder="Ask Nexora AI anything…"
            className="max-h-40 min-h-[2.5rem] w-full resize-y rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
          />
          {validationError && (
            <p role="alert" className="mt-1 text-xs text-red-600">{validationError}</p>
          )}
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-[10px] text-slate-400">
              {input.length}/{MAX_MESSAGE_CHARS} · <kbd className="font-sans">Enter</kbd> send ·{" "}
              <kbd className="font-sans">Shift+Enter</kbd> newline
            </span>
            {sending ? (
              <button
                type="button"
                onClick={stopStreaming}
                aria-label="Stop generating"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Square className="h-3.5 w-3.5" />
                Stop
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-700"
              >
                <Send className="h-4 w-4" />
                Send
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

const MessageBubble = memo(function MessageBubble({ message }: { message: AiChatMessage }) {
  const isUser = message.role === "user";
  const truncated = message.errorCode === "AI_STREAM_TRUNCATED";
  return (
    <div className={`flex gap-2 ${isUser ? "flex-row-reverse" : ""}`}>
      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${isUser ? "bg-slate-200 text-slate-600" : "bg-brand-600 text-white"}`}>
        {isUser ? <UserRound className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
      </span>
      <div className={`max-w-[85%] rounded-2xl px-3 py-2.5 sm:max-w-[80%] ${isUser ? "bg-brand-600 text-white" : "border border-slate-200 bg-slate-50"}`}>
        {message.status === "pending" ? (
          <p className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Generating a reply…
          </p>
        ) : message.status === "cancelled" ? (
          <p className="text-xs text-slate-500">You stopped this reply.</p>
        ) : message.status === "failed" ? (
          <p className="text-xs text-red-600">
            This reply failed{message.errorCode ? ` (${message.errorCode})` : ""}.
            {typeof message.clientWaitMs === "number" ? ` Waited ${formatSeconds(message.clientWaitMs)} before failing.` : ""}{" "}
            Your message was kept; use Retry to try again.
          </p>
        ) : isUser ? (
          <p className="whitespace-pre-wrap break-words text-sm">{message.content}</p>
        ) : (
          <>
            <SafeMarkdown text={message.content} />
            {truncated && (
              <p className="mt-1 text-xs text-amber-700">
                This reply was cut off upstream — the content above may be incomplete.
              </p>
            )}
          </>
        )}
        <p className={`mt-1.5 text-[10px] ${isUser ? "text-brand-100" : "text-slate-400"}`}>
          {message.model ? `${message.model} · ` : ""}
          {formatTicketTime(message.createdAt)}
          {typeof message.clientWaitMs === "number"
            ? ` · waited ${formatSeconds(message.clientWaitMs)}`
            : ""}
        </p>
        {message.timing && (
          <details className="mt-1 text-[10px] text-slate-400">
            <summary className="inline-flex cursor-pointer select-none items-center gap-0.5">
              <ChevronDown className="h-3 w-3" /> response {message.timing.total_ms} ms
            </summary>
            <span className="mt-0.5 block leading-relaxed">
              prepare {message.timing.prepare_ms} · connect {message.timing.connect_ms} · first byte{" "}
              {message.timing.ttfb_ms} · first token {message.timing.first_delta_ms ?? "?"} · upstream{" "}
              {message.timing.upstream_ms} · persist {message.timing.persist_ms} ms · client wait{" "}
              {message.clientWaitMs ?? "?"} ms
            </span>
          </details>
        )}
      </div>
    </div>
  );
});

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}
