import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  ArrowDown,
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
  accountMe,
  aiChatQuota,
  aiChatRequestStatus,
  aiChatStream,
  aiDeleteConversation,
  aiListConversations,
  aiListMessages,
  aiSendMessage,
  type AccountFailure,
  type AiChatMessage,
  type AiConversation,
  type AiQuotaSnapshot,
  type AiStreamServerEvent,
} from "../../api/account";
import SafeMarkdown from "./SafeMarkdown";
import { useAccount } from "../../context/AccountContext";
import { formatTicketTime } from "../../lib/ticketFormat";

const MAX_MESSAGE_CHARS = 4000;

function formatTokenCount(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return new Intl.NumberFormat("en-US").format(value);
}

function formatQuotaMoment(value: string | null | undefined): string {
  if (!value) return "the next reset";
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  try {
    return new Date(parsed).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return new Date(parsed).toISOString();
  }
}

function blockReasonText(quota: AiQuotaSnapshot): string {
  const reason = quota.blocked?.reason;
  const resetAt = formatQuotaMoment(quota.recovery?.estimated_at ?? quota.resets_at);
  if (reason === "user_disabled") {
    return "AI chat is disabled for this account. Contact support if you believe this is a mistake.";
  }
  if (reason === "user_quota") {
    return `Today's request limit has been reached. It resets at ${formatQuotaMoment(quota.resets_at)}.`;
  }
  if (reason === "token_quota") {
    return `Today's token allowance is used up. It resets at ${formatQuotaMoment(quota.resets_at)}.`;
  }
  if (reason === "token_debt") {
    const debt = formatTokenCount(quota.tokens.debt);
    const days = quota.recovery?.days_until_clear;
    return `New messages are paused while a token debt of ${debt} is repaid from future daily allowances${
      days ? ` (~${days} day${days === 1 ? "" : "s"})` : ""
    }. Expected recovery: ${resetAt}. This is not a normal daily reset.`;
  }
  return "AI chat is temporarily unavailable for this account.";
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
  // Only set after /api/auth/me confirms the main session has ended.
  if (code === "unauthorized") {
    return { ...base, retryable: false, signIn: true, text: "Your session has expired. Please sign in again." };
  }
  if (code === "ai_session_unverified") {
    return {
      ...base,
      text: "The AI service could not verify your session. Your account is still signed in — please try again.",
    };
  }
  if (["ai_provider_auth_error", "AI_PROVIDER_AUTH_ERROR"].includes(code)) {
    return { ...base, retryable: false, text: "The AI service credentials are not valid. Please contact support." };
  }
  if (code === "ai_user_disabled") {
    return {
      ...base,
      retryable: false,
      text: "AI chat is disabled for this account. Contact support if you believe this is a mistake.",
    };
  }
  if (code === "ai_token_debt") {
    const debt = failure.debtRecovery?.debt_tokens ?? failure.quota?.tokens.debt;
    const days = failure.debtRecovery?.days_until_clear ?? failure.quota?.recovery?.days_until_clear;
    const resetAt = formatQuotaMoment(failure.quota?.recovery?.estimated_at ?? failure.quota?.resets_at);
    return {
      ...base,
      retryable: false,
      text: `New messages are paused while your token debt${
        typeof debt === "number" ? ` of ${formatTokenCount(debt)}` : ""
      } is repaid from future daily allowances${typeof days === "number" ? ` (~${days} day${days === 1 ? "" : "s"})` : ""}. Expected recovery: ${resetAt}. This is not a normal daily reset.`,
    };
  }
  if (code === "ai_quota_tokens") {
    const resetAt = formatQuotaMoment(failure.quota?.resets_at);
    return {
      ...base,
      retryable: false,
      text: `Today's token allowance is used up. It resets at ${resetAt}.`,
    };
  }
  if (code === "ai_quota_exceeded" || code === "AI_QUOTA_EXCEEDED") {
    const quota = failure.quota;
    if (quota && (quota.requests.remaining === 0 || quota.blocked?.reason === "user_quota")) {
      return {
        ...base,
        retryable: false,
        text: `Today's request limit has been reached. It resets at ${formatQuotaMoment(quota.resets_at)}.`,
      };
    }
    const wait = failure.retryAfterSeconds ? ` Try again in ${failure.retryAfterSeconds} seconds.` : " Please try again later.";
    return { ...base, retryable: false, text: `Your AI usage limit has been reached.${wait}` };
  }
  if (code === "forbidden" || code === "ai_chat_not_allowed" || status === 403) {
    return { ...base, retryable: false, verify: true, text: "A verified account is required to use AI chat." };
  }
  if (code === "csrf_failed") {
    return { ...base, text: "Security check failed. Refresh the page and try again." };
  }
  if (status === 429 || ["rate_limited", "ai_chat_concurrent_limit", "ai_rate_limited", "AI_RATE_LIMITED"].includes(code)) {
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
      aria-modal="true"
      aria-label="Nexora AI chat"
      aria-hidden={!open}
      className={`fixed inset-0 z-[60] flex h-[100dvh] w-full flex-col overflow-hidden border-l border-slate-200 bg-white pt-[env(safe-area-inset-top)] shadow-2xl transition-transform duration-300 ease-out md:bottom-4 md:left-auto md:right-0 md:top-4 md:h-[calc(100dvh-2rem)] md:w-[560px] md:rounded-2xl md:pt-0 lg:w-[660px] ${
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
    <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-600 text-white">
          <Bot className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h2 className="truncate text-sm font-bold tracking-tight text-slate-900">Nexora AI</h2>
          <p className="truncate text-[11px] text-slate-500">AI assistant · real-time replies</p>
        </div>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close AI chat panel"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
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
  const { refresh: refreshAccount } = useAccount();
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
  // Mobile drawer state vs desktop column state are independent: on desktop
  // the history column starts collapsed so the chat uses the full panel width.
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [quota, setQuota] = useState<AiQuotaSnapshot | null>(null);

  const sendingRef = useRef(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const scrollBoxRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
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

  // Logout / session change unmounts ChatBody: cancel in-flight SSE so no
  // request keeps writing into a torn-down user context.
  useEffect(() => () => streamAbortRef.current?.abort(), []);

  /**
   * An AI 401 alone is not proof the main session ended (CSRF, stale cookie
   * path, provider mapping). Ask the authoritative /api/auth/me before
   * turning any AI error into a main-site sign-in prompt; AI errors must
   * never clear a valid main session.
   */
  const classifyFailure = useCallback(
    async (result: AccountFailure): Promise<AccountFailure> => {
      if (result.status !== 401 && result.code !== "unauthorized") return result;
      const me = await accountMe();
      if (!me.ok && me.code === "unauthorized") {
        void refreshAccount();
        return { ...result, code: "unauthorized" };
      }
      return {
        ok: false,
        code: "ai_session_unverified",
        message: "The AI service could not verify your session. Your account is still signed in — please try again.",
        status: 0,
      };
    },
    [refreshAccount]
  );

  const refreshConversations = useCallback(async (): Promise<AiConversation[]> => {
    setLoadingConversations(true);
    const result = await aiListConversations();
    setLoadingConversations(false);
    if (!result.ok) {
      setLoadError(describeFailure(await classifyFailure(result)).text);
      return [];
    }
    setConversations(result.conversations);
    return result.conversations;
  }, [classifyFailure]);

  /**
   * Quota is informative only on the client — every send is re-checked by the
   * server. A failed quota read is ignored so a stale/older API build never
   * blocks the chat workspace; the next send still gets the authoritative
   * snapshot from the server response or error envelope.
   */
  const refreshQuota = useCallback(async () => {
    const result = await aiChatQuota();
    if (result.ok) setQuota(result);
    return result;
  }, []);

  useEffect(() => {
    void refreshQuota();
  }, [refreshQuota]);

  // Refresh automatically when the displayed quota day rolls over.
  useEffect(() => {
    if (!quota?.resets_at) return;
    const ms = Date.parse(quota.resets_at) - Date.now();
    if (!Number.isFinite(ms)) return;
    const timer = window.setTimeout(
      () => void refreshQuota(),
      Math.min(Math.max(ms + 1000, 1000), 2_147_000_000)
    );
    return () => window.clearTimeout(timer);
  }, [quota?.resets_at, refreshQuota]);

  const refreshMessages = useCallback(async (id: string) => {
    setLoadingMessages(true);
    const result = await aiListMessages(id);
    setLoadingMessages(false);
    if (!result.ok) {
      setLoadError(describeFailure(await classifyFailure(result)).text);
      return;
    }
    setMessages(result.messages);
    nearBottomRef.current = true;
  }, [classifyFailure]);

  // Initial load happens when the panel is first opened (the dock mounts this
  // component lazily); reopening later reuses everything already in state.
  useEffect(() => {
    void refreshConversations();
  }, [refreshConversations]);

  // 12.2: preserve the scroll position — auto-scroll only when the user is
  // already reading the bottom of the list (or after a conversation switch).
  // Also follow incremental streaming content (placeholder patches in place
  // without changing messages.length).
  const lastContentLength = messages.length ? messages[messages.length - 1].content.length : 0;
  useEffect(() => {
    if (nearBottomRef.current) {
      bottomRef.current?.scrollIntoView?.({ behavior: "smooth" });
    }
  }, [messages.length, sending, lastContentLength]);

  // Auto-expanding composer: grows with content up to 160px, then scrolls.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const next = Math.min(Math.max(el.scrollHeight, 44), 160);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > 160 ? "auto" : "hidden";
  }, [input]);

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
    setShowJumpToLatest(!nearBottomRef.current && messages.length > 0);
  }

  function jumpToLatest() {
    nearBottomRef.current = true;
    setShowJumpToLatest(false);
    bottomRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }

  const isDesktop = () =>
    typeof window !== "undefined" &&
    (window.matchMedia?.("(min-width: 768px)").matches ?? window.innerWidth >= 768);

  /** Desktop collapses the sidebar column; mobile opens/closes the drawer. */
  function toggleHistory() {
    if (isDesktop()) {
      setSidebarOpen(false);
      setSidebarCollapsed((v) => !v);
      return;
    }
    setSidebarCollapsed(false); // keep desktop column expanded when resizing up
    setSidebarOpen((v) => !v);
  }

  /** Explicit close/return: never changes activeId, messages or server state. */
  function closeHistory() {
    setSidebarOpen(false);
    if (isDesktop()) setSidebarCollapsed(true);
  }

  /** Friendly, non-technical explanation for a persisted failed message. */
  function describeMessageFailure(code: string | null): string {
    if (["AI_REQUEST_TIMEOUT", "request_timeout", "ai_request_timeout"].includes(code ?? "")) {
      return "This reply failed — the request timed out. Your message was kept; use Retry to try again.";
    }
    if (["AI_QUOTA_EXCEEDED", "ai_quota_exceeded", "AI_RATE_LIMITED", "ai_rate_limited"].includes(code ?? "")) {
      return "This reply failed because the usage limit was reached. Your message was kept; use Retry later.";
    }
    return "This reply failed. Your message was kept; use Retry to try again.";
  }

  function newConversation() {
    setActiveId(null);
    setMessages([]);
    nearBottomRef.current = true;
    setShowJumpToLatest(false);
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
    setShowJumpToLatest(false);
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
    if (quota && (quota.blocked || quota.can_send === false || quota.chat_enabled === false)) {
      setValidationError(blockReasonText(quota));
      return;
    }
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
            void refreshQuota();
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
      void refreshQuota();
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

    const classified = await classifyFailure(result);
    setSendError(classified);
    if (classified.quota) setQuota(classified.quota);
    else void refreshQuota();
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
    setNotice("Generation stopped. You can send a new message when you're ready.");
  }

  /** Original Phase 12/13 non-streaming turn — also the stale-build fallback. */
  async function sendNonStreaming({
    clean,
    conversationIdAtSend,
    sentAt,
    skipUserBubble: _skipUserBubble,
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
      const classified = await classifyFailure(result);
      setSendError(classified);
      if (classified.quota) setQuota(classified.quota);
      else void refreshQuota();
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
    if (result.data.quota) setQuota(result.data.quota);
    else void refreshQuota();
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
    const nativeEvent = event.nativeEvent as globalThis.KeyboardEvent;
    const composing =
      (event as unknown as globalThis.KeyboardEvent).isComposing === true ||
      nativeEvent?.isComposing === true ||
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
      setLoadError(describeFailure(await classifyFailure(result)).text);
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
  const historyVisible = sidebarOpen || !sidebarCollapsed;
  const quotaBlocked = Boolean(
    quota && (quota.blocked || quota.can_send === false || quota.chat_enabled === false)
  );

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      {/* Mobile history backdrop */}
      {sidebarOpen && (
        <button
          type="button"
          aria-label="Close conversation list"
          onClick={closeHistory}
          className="absolute inset-0 z-10 bg-slate-900/30 md:hidden"
        />
      )}

      {/* Conversation history: drawer on mobile, collapsible column on desktop */}
      <aside
        className={`${sidebarOpen ? "flex" : "hidden"} absolute inset-y-0 left-0 z-20 w-[min(280px,86%)] shrink-0 flex-col border-r border-slate-200 bg-slate-50 shadow-xl md:static md:z-auto md:w-48 md:shadow-none lg:w-56 ${
          sidebarCollapsed ? "md:hidden" : "md:flex"
        }`}
        aria-label="Conversation history"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-3 py-2.5">
          <h3 className="min-w-0 flex-1 truncate text-xs font-semibold text-slate-700">Conversations</h3>
          <span className="text-xs text-slate-400">{loadingConversations ? "…" : conversations.length}</span>
          <button
            type="button"
            onClick={closeHistory}
            aria-label="Close conversation history"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-200 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {loadingConversations ? (
            <p role="status" className="p-3 text-xs text-slate-500">Loading…</p>
          ) : conversations.length === 0 ? (
            <p className="p-3 text-xs leading-relaxed text-slate-500">No conversations yet. Send a message to start one.</p>
          ) : (
            <ul className="divide-y divide-slate-200/80">
              {conversations.map((c) => (
                <li key={c.conversationId} className={activeId === c.conversationId ? "bg-brand-50" : ""}>
                  <div className="flex items-start gap-1 px-1.5 py-1">
                    <button
                      type="button"
                      onClick={() => selectConversation(c.conversationId)}
                      className={`min-w-0 flex-1 rounded-lg px-2.5 py-2 text-left transition-colors ${
                        activeId === c.conversationId ? "text-brand-800" : "hover:bg-slate-100"
                      }`}
                    >
                      <p className="truncate text-[13px] font-medium text-slate-800">{c.title || "Untitled conversation"}</p>
                      <p className="mt-0.5 truncate text-[10px] text-slate-500">{c.messageCount} messages</p>
                    </button>
                    {confirming === c.conversationId ? (
                      <div className="flex shrink-0 flex-col gap-1 pt-1">
                        <button
                          type="button"
                          disabled={deleting !== null}
                          onClick={() => void remove(c.conversationId)}
                          aria-label={`Confirm delete ${c.title}`}
                          className="rounded border border-red-300 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700 disabled:opacity-60"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirming(null)}
                          className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-600"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirming(c.conversationId)}
                        aria-label={`Delete ${c.title}`}
                        className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600"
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

      {/* Chat column */}
      <section className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Panel sub-bar: history toggle + current conversation + new chat */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
          <button
            type="button"
            onClick={toggleHistory}
            aria-label="Toggle conversation list"
            aria-expanded={historyVisible}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
          >
            {historyVisible ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
          <p className="min-w-0 flex-1 truncate text-xs font-medium text-slate-600" aria-label="Current conversation">
            {activeConversation ? `Current: ${activeConversation.title || "Untitled conversation"}` : "New conversation"}
          </p>
          <button
            type="button"
            onClick={newConversation}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50 px-2.5 py-2 text-xs font-semibold text-brand-700 transition-colors hover:bg-brand-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            New
          </button>
        </div>

        {/* Server-authoritative quota summary: remaining requests/tokens, debt and reset */}
        {quota && <QuotaStrip quota={quota} />}

        <div
          ref={scrollBoxRef}
          onScroll={handleScroll}
          data-testid="ai-chat-scroll"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-5"
        >
          <div className="mx-auto w-full max-w-[720px]">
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
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-600">
                  <Bot className="h-6 w-6" />
                </span>
                <h3 className="mt-3 text-base font-bold text-slate-900">Welcome to Nexora AI</h3>
                <p className="mt-2 max-w-sm text-xs leading-relaxed text-slate-500">
                  Ask about our services, technical support or anything else. Your conversations
                  are saved so you can continue them later.
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                {messages.map((m, idx) => (
                  <MessageBubble
                    key={m.messageId}
                    message={m}
                    describeFailureText={describeMessageFailure}
                    streaming={sending && idx === messages.length - 1 && m.role === "assistant" && m.status !== "pending"}
                  />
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
        </div>

        {showJumpToLatest && (
          <button
            type="button"
            onClick={jumpToLatest}
            aria-label="Jump to latest message"
            className="absolute bottom-40 right-5 z-10 inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 shadow-md transition-colors hover:border-brand-300 hover:text-brand-700"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            Latest
          </button>
        )}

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

        <div className="shrink-0 border-t border-slate-200 bg-white px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-4">
          <div className="mx-auto w-full max-w-[720px]">
            <label htmlFor="ai-chat-message" className="sr-only">Message</label>
            <textarea
              ref={textareaRef}
              id="ai-chat-message"
              value={input}
              maxLength={MAX_MESSAGE_CHARS}
              rows={1}
              onChange={(e) => {
                setInput(e.target.value);
                if (validationError) setValidationError("");
              }}
              onKeyDown={handleKeyDown}
              placeholder="Ask Nexora AI anything…"
              className="max-h-40 min-h-[44px] w-full resize-none rounded-xl border border-slate-300 bg-slate-50/60 px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 transition-colors focus:border-brand-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-500/20"
            />
            {validationError && (
              <p role="alert" className="mt-1 text-xs text-red-600">{validationError}</p>
            )}
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-[10px] text-slate-400">
                {sending ? "Press Stop to start a new message" : `${input.length}/${MAX_MESSAGE_CHARS} · Enter send · Shift+Enter newline`}
              </span>
              {sending ? (
                <button
                  type="button"
                  onClick={stopStreaming}
                  aria-label="Stop generating"
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  onClick={submit}
                  disabled={quotaBlocked}
                  title={quotaBlocked && quota ? blockReasonText(quota) : undefined}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 text-sm font-semibold text-white transition-colors hover:bg-brand-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Send className="h-4 w-4" />
                  Send
                </button>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

const QuotaStrip = memo(function QuotaStrip({ quota }: { quota: AiQuotaSnapshot }) {
  const unlimited = quota.policy_mode === "unlimited";
  const debt = Number(quota.tokens.debt ?? 0);
  const resetAt = formatQuotaMoment(quota.resets_at);
  const recoveryAt = formatQuotaMoment(quota.recovery?.estimated_at ?? quota.resets_at);
  const tokensLeft =
    quota.tokens.remaining == null ? "∞" : formatTokenCount(Math.max(0, quota.tokens.remaining));
  return (
    <div
      data-testid="ai-quota-strip"
      className="shrink-0 border-b border-slate-100 bg-slate-50/80 px-3 py-2 text-[11px] text-slate-600 sm:px-4"
    >
      <div className="mx-auto flex max-w-[720px] flex-wrap items-center gap-x-3 gap-y-1">
        {unlimited ? (
          <span>Requests &amp; tokens: unlimited</span>
        ) : (
          <>
            <span data-testid="ai-quota-requests">
              Requests left{" "}
              <strong className="font-semibold text-slate-800">
                {quota.requests.remaining == null ? "—" : formatTokenCount(quota.requests.remaining)}
              </strong>
              {quota.requests.limit != null ? ` / ${formatTokenCount(quota.requests.limit)}` : ""}
            </span>
            <span data-testid="ai-quota-tokens">
              Tokens left <strong className="font-semibold text-slate-800">{tokensLeft}</strong>
              {quota.tokens.allowance != null ? ` / ${formatTokenCount(quota.tokens.allowance)}` : ""}
            </span>
          </>
        )}
        <span className="text-slate-500" data-testid="ai-quota-reset">
          Resets {resetAt}
        </span>
      </div>
      {quota.chat_enabled === false && (
        <p role="status" className="mx-auto mt-1 max-w-[720px] text-amber-700">
          AI chat is currently disabled. Please try again later.
        </p>
      )}
      {quota.blocked && (
        <p
          role="alert"
          data-testid="ai-quota-blocked"
          className={`mx-auto mt-1 max-w-[720px] font-medium ${
            quota.blocked.reason === "user_disabled" ? "text-rose-700" : "text-amber-800"
          }`}
        >
          {blockReasonText(quota)}
        </p>
      )}
      {debt > 0 && quota.blocked?.reason !== "token_debt" && (
        <p data-testid="ai-quota-debt" className="mx-auto mt-1 max-w-[720px] text-amber-800">
          Outstanding token debt: <strong className="font-semibold">{formatTokenCount(debt)}</strong> tokens. It is
          repaid automatically from future daily allowances
          {quota.recovery?.kind === "debt_repayment"
            ? ` (~${quota.recovery.days_until_clear} day${quota.recovery.days_until_clear === 1 ? "" : "s"}, expected recovery ${recoveryAt})`
            : ""}
          .
        </p>
      )}
    </div>
  );
});

const MessageBubble = memo(function MessageBubble({
  message,
  streaming = false,
  describeFailureText,
}: {
  message: AiChatMessage;
  streaming?: boolean;
  describeFailureText?: (code: string | null) => string;
}) {
  const isUser = message.role === "user";
  const truncated = message.errorCode === "AI_STREAM_TRUNCATED";
  return (
    <div data-testid="ai-message" className={`flex min-w-0 gap-2.5 ${isUser ? "flex-row-reverse" : ""}`}>
      <span
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
          isUser ? "bg-slate-100 text-slate-600" : "bg-brand-600 text-white"
        }`}
      >
        {isUser ? <UserRound className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
      </span>
      <div
        className={`min-w-0 max-w-[88%] rounded-2xl px-3.5 py-2.5 sm:max-w-[82%] ${
          isUser
            ? "rounded-br-md bg-brand-600 text-white"
            : "rounded-bl-md border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
        }`}
      >
        {message.status === "pending" ? (
          <p className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Generating a reply…
          </p>
        ) : message.status === "cancelled" ? (
          <p className="text-xs text-slate-500">You stopped this reply.</p>
        ) : message.status === "failed" ? (
          <p className="text-xs leading-relaxed text-red-700">
            {describeFailureText?.(message.errorCode) ?? "This reply failed. Your message was kept; use Retry to try again."}
            {typeof message.clientWaitMs === "number" ? ` Waited ${formatSeconds(message.clientWaitMs)} before failing.` : ""}
          </p>
        ) : isUser ? (
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed [overflow-wrap:anywhere]">{message.content}</p>
        ) : (
          <>
            <SafeMarkdown text={message.content} streaming={streaming} />
            {streaming && (
              <span aria-hidden="true" className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-brand-500 align-middle" />
            )}
            {truncated && (
              <p className="mt-1.5 text-xs text-amber-700">
                This reply was cut off upstream — the content above may be incomplete.
              </p>
            )}
          </>
        )}
        {!streaming && (
          <p className={`mt-1.5 text-[10px] ${isUser ? "text-brand-100" : "text-slate-400"}`}>
            {formatTicketTime(message.createdAt)}
            {typeof message.clientWaitMs === "number"
              ? ` · waited ${formatSeconds(message.clientWaitMs)}`
              : ""}
          </p>
        )}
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
