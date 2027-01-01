import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import App from "../../App";
import { clearAccountCsrfToken, setAccountCsrfToken } from "../../api/account";

beforeAll(() => {
  Object.defineProperty(window, "scrollTo", { writable: true, configurable: true, value: () => {} });
});

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
  headers: Record<string, string>;
}
type Handler = (call: Call) => { status: number; body: unknown } | Response | Promise<{ status: number; body: unknown } | Response>;

let routes: Record<string, Handler> = {};
let calls: Call[] = [];

function reply(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

function api(map: Record<string, Handler>) {
  routes = map;
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const method = (init.method ?? "GET").toUpperCase();
      const body =
        typeof init.body === "string" && init.body
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      const call: Call = {
        method,
        path: url.pathname + url.search,
        body,
        headers: (init.headers ?? {}) as Record<string, string>,
      };
      calls.push(call);
      const handler = routes[`${method} ${call.path}`] ?? routes[`${method} ${url.pathname}`];
      if (!handler) throw new TypeError(`Unhandled request: ${method} ${call.path}`);
      const result = await handler(call);
      if (result && typeof (result as unknown as Response).headers === "object") return result as unknown as Response;
      return reply(result.status, result.body);
    })
  );
}

const VERIFIED_USER = {
  id: 7,
  email: "ada@example.com",
  displayName: "Ada Lovelace",
  emailVerified: true,
  createdAt: "2026-01-01 09:00:00",
};
const CONV_A = {
  conversationId: "c-aaaaaaaa",
  title: "Existing conversation",
  status: "active",
  messageCount: 2,
  totalTokens: 42,
  model: "deepseek-flash",
  lastMessageAt: "2026-12-30 10:00:00",
  createdAt: "2026-12-30 09:00:00",
  updatedAt: "2026-12-30 10:00:00",
};

const me = (user: Record<string, unknown> | null): Handler => () =>
  user
    ? { status: 200, body: { ok: true, user } }
    : { status: 401, body: { ok: false, error: "unauthorized", message: "Please sign in to your account." } };

const jsonReply = (turn = 1) => ({
  status: 200,
  body: {
    ok: true,
    data: {
      conversationId: CONV_A.conversationId,
      messageId: String(90 + turn),
      content: `Answer ${turn}`,
      model: "deepseek-flash",
      timing: { prepare_ms: 2, upstream_ms: 300, connect_ms: 15, ttfb_ms: 290, persist_ms: 1, total_ms: 305 },
    },
  },
});

function sseReply(frames: string[], { holdOpen = false }: { holdOpen?: boolean } = {}): Response {
  const encoder = new TextEncoder();
  let index = 0;
  let pending: ((v: unknown) => void) | null = null;
  let resumed = false;
  const body = {
    getReader() {
      return {
        read: async () => {
          if (index < frames.length) return { done: false, value: encoder.encode(frames[index++]) };
          if (!holdOpen) return { done: true, value: undefined };
          if (resumed) return { done: true, value: undefined };
          await new Promise<void>((resolve) => {
            pending = resolve;
          });
          return { done: true, value: undefined };
        },
        cancel: async () => {
          resumed = true;
          pending?.(undefined);
        },
      };
    },
  };
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? "text/event-stream" : null) },
    body,
    json: async () => ({}),
  } as unknown as Response;
}
const sseStart = (id = "req-1") =>
  `event: message_start\ndata: ${JSON.stringify({ request_id: id, conversation_id: CONV_A.conversationId, message_id: "77" })}\n\n`;
const sseDelta = (text: string) => `event: content_delta\ndata: ${JSON.stringify({ text })}\n\n`;
const sseDone = `event: done\ndata: {"ok":true}\n\n`;
const sseError = (code: string, message: string) =>
  `event: error\ndata: ${JSON.stringify({ code, message, retryable: false, ambiguous: false })}\n\n`;

function baseRoutes(overrides: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    "GET /api/auth/me": me(VERIFIED_USER),
    "POST /api/auth/logout": () => ({ status: 200, body: { ok: true } }),
    "GET /api/user/tickets": () => ({ status: 200, body: { ok: true, total: 0, tickets: [] } }),
    "GET /api/ai/conversations": () => ({ status: 200, body: { ok: true, conversations: [CONV_A], total: 1 } }),
    [`GET /api/ai/conversations/${CONV_A.conversationId}/messages`]: () => ({
      status: 200,
      body: { ok: true, conversationId: CONV_A.conversationId, messages: [], total: 0, limit: 100, offset: 0 },
    }),
    "POST /api/ai/chat/stream": () => ({ status: 404, body: {} }),
    "POST /api/ai/chat": () => jsonReply(),
    ...overrides,
  };
}

const callsTo = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);
const renderApp = (path = "/") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>
  );
async function openChat(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Open Nexora AI chat" }));
  await screen.findByLabelText("Message");
  return screen.getByTestId("ai-chat-panel");
}

function stubViewport(width: number) {
  Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: width });
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: query.includes("min-width: 768px") ? width >= 768 : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
}

describe("AI Chat stability, unified entry and authentication boundary", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    sessionStorage.clear();
    localStorage.clear();
    clearAccountCsrfToken();
    setAccountCsrfToken("csrf-user-1");
    stubViewport(1024);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    document.body.style.overflow = "";
  });

  it("01 keeps a single floating entry: no navbar link, no duplicate launchers, legacy URL redirects", async () => {
    api(baseRoutes());
    const user = userEvent.setup();
    renderApp("/ai-chat");

    await waitFor(() => expect(callsTo("GET", "/api/auth/me")).toHaveLength(1));
    expect(screen.getAllByRole("button", { name: "Open Nexora AI chat" })).toHaveLength(1);
    expect(screen.getAllByRole("link").some((l) => l.getAttribute("href") === "/ai-chat")).toBe(false);
    const launcher = screen.getByRole("button", { name: "Open Nexora AI chat" });
    expect(launcher).toHaveClass("rounded-full", "h-14", "w-14");
    expect(launcher.textContent?.trim()).toBe("");

    await openChat(user);
    expect(screen.queryByRole("button", { name: "Open Nexora AI chat" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close AI chat panel" }));
    expect(screen.getAllByRole("button", { name: "Open Nexora AI chat" })).toHaveLength(1);
  });

  it("02 renders the overlay in document.body above the navbar and locks/restores page scrolling", async () => {
    api(baseRoutes());
    const user = userEvent.setup();
    renderApp("/");
    await openChat(user);

    const panel = screen.getByTestId("ai-chat-panel");
    expect(panel.parentElement).toBe(document.body);
    expect(panel).toHaveClass("z-[60]");
    expect(panel).toHaveAttribute("aria-modal", "true");
    expect(document.body.style.overflow).toBe("hidden");

    await user.click(screen.getByRole("button", { name: "Close AI chat panel" }));
    expect(document.body.style.overflow).toBe("");
  });

  it("03 normal non-streaming and SSE turns never touch logout", async () => {
    api(baseRoutes({ "POST /api/ai/chat/stream": () => sseReply([sseStart(), sseDelta("Hello "), sseDelta("world"), sseDone]) }));
    const user = userEvent.setup();
    renderApp("/");
    await openChat(user);
    await user.type(screen.getByLabelText("Message"), "Hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Hello world")).toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/logout")).toHaveLength(0);
    expect(callsTo("POST", "/api/ai/chat")).toHaveLength(0);
  });

  it("04 AI provider auth failure keeps the main session and shows no session-expired prompt", async () => {
    api(baseRoutes({
      "POST /api/ai/chat/stream": () => sseReply([sseStart(), sseError("AI_PROVIDER_AUTH_ERROR", "Upstream key rejected")]),
    }));
    const user = userEvent.setup();
    renderApp("/");
    await openChat(user);
    await user.type(screen.getByLabelText("Message"), "Hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/AI service credentials are not valid/)).toBeInTheDocument();
    expect(screen.queryByText(/session has expired/i)).not.toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/logout")).toHaveLength(0);
    // Main site still works.
    await user.click(screen.getByRole("button", { name: "Close AI chat panel" }));
    await user.click(screen.getByRole("link", { name: "Ada Lovelace" }));
    expect(await screen.findByRole("heading", { name: /Welcome back, Ada Lovelace/i })).toBeInTheDocument();
  });

  it("05 provider timeout, cancellation and mid-stream disconnect never log the user out", async () => {
    api(baseRoutes({
      "POST /api/ai/chat/stream": () => ({ status: 504, body: { ok: false, error: "AI_REQUEST_TIMEOUT", message: "Timed out" } }),
    }));
    const user = userEvent.setup();
    renderApp("/");
    await openChat(user);
    await user.type(screen.getByLabelText("Message"), "Slow");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/request timed out/i)).toBeInTheDocument();
    expect(screen.queryByText(/session has expired/i)).not.toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/logout")).toHaveLength(0);

    // Mid-stream disconnect: no terminal SSE event.
    routes["POST /api/ai/chat/stream"] = () => sseReply([sseStart(), sseDelta("partial")]);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/Network connection failed|Something went wrong/i)).toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/logout")).toHaveLength(0);
    expect(screen.queryByText(/session has expired/i)).not.toBeInTheDocument();
  });

  it("06 user stop cancellation keeps the session intact", async () => {
    api(baseRoutes({
      "POST /api/ai/chat/stream": () => sseReply([sseStart(), sseDelta("half ")], { holdOpen: true }),
    }));
    const user = userEvent.setup();
    renderApp("/");
    await openChat(user);
    await user.type(screen.getByLabelText("Message"), "Stop me");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("half")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Stop generating" }));
    expect(await screen.findByText(/Generation stopped/)).toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/logout")).toHaveLength(0);
  });

  it("07 AI permission error (403) never clears the main session", async () => {
    api(baseRoutes({
      "POST /api/ai/chat/stream": () => ({ status: 403, body: { ok: false, error: "ai_chat_not_allowed", message: "Not allowed" } }),
    }));
    const user = userEvent.setup();
    renderApp("/");
    await openChat(user);
    await user.type(screen.getByLabelText("Message"), "Hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/verified account is required/i)).toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/logout")).toHaveLength(0);
  });

  it("08 AI 401 while /api/auth/me is still valid keeps the signed-in user", async () => {
    api(baseRoutes({
      "POST /api/ai/chat/stream": () => ({ status: 401, body: { ok: false, error: "unauthorized", message: "Please sign in." } }),
    }));
    const user = userEvent.setup();
    renderApp("/");
    await openChat(user);
    await user.type(screen.getByLabelText("Message"), "Hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/Your account is still signed in/i)).toBeInTheDocument();
    expect(screen.queryByText(/session has expired/i)).not.toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/logout")).toHaveLength(0);
    expect(screen.getByLabelText("Message")).toBeInTheDocument();
  });

  it("09 confirmed main session expiry closes the panel and prompts sign-in", async () => {
    api(baseRoutes({
      "POST /api/ai/chat/stream": () => ({ status: 401, body: { ok: false, error: "unauthorized", message: "Please sign in." } }),
    }));
    const user = userEvent.setup();
    renderApp("/");
    await openChat(user);
    routes["GET /api/auth/me"] = me(null);
    await user.type(screen.getByLabelText("Message"), "Hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.queryByTestId("ai-chat-panel")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Open Nexora AI chat" })).toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/logout")).toHaveLength(0);
    expect(document.body.style.overflow).toBe("");
    await user.click(screen.getByRole("button", { name: "Open Nexora AI chat" }));
    expect(screen.getByTestId("ai-chat-panel")).toHaveTextContent("Sign in to use Nexora AI");
  });

  it("10 explicit logout closes the panel, aborts in-flight SSE and never deletes server conversations", async () => {
    api(baseRoutes({
      "POST /api/ai/chat/stream": () => sseReply([sseStart()], { holdOpen: true }),
    }));
    const user = userEvent.setup();
    renderApp("/account");
    await openChat(user);
    await user.type(screen.getByLabelText("Message"), "In flight");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(callsTo("POST", "/api/ai/chat/stream")).toHaveLength(1));

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(screen.queryByTestId("ai-chat-panel")).not.toBeInTheDocument());
    expect(callsTo("POST", "/api/auth/logout")).toHaveLength(1);
    expect(calls.filter((c) => c.method === "DELETE" && c.path.startsWith("/api/ai/conversations"))).toHaveLength(0);
    expect(document.body.style.overflow).toBe("");
    expect(screen.getByRole("button", { name: "Open Nexora AI chat" })).toBeInTheDocument();
  });

  it("11 after re-login the panel works again with fresh state", async () => {
    api(baseRoutes());
    const user = userEvent.setup();
    const view = renderApp("/account");
    await openChat(user);
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(screen.queryByTestId("ai-chat-panel")).not.toBeInTheDocument());

    // Simulate a fresh authenticated session on next mount.
    view.unmount();
    renderApp("/");
    await openChat(user);
    await user.type(screen.getByLabelText("Message"), "Again");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Answer 1")).toBeInTheDocument();
  });

  it("12 desktop history collapses and reopens without squeezing or losing the chat", async () => {
    stubViewport(1440);
    api(baseRoutes());
    const user = userEvent.setup();
    renderApp("/");
    const panel = await openChat(user);
    expect(panel).not.toHaveClass("translate-x-full");

    const toggle = screen.getByRole("button", { name: "Toggle conversation list" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("complementary", { name: "Conversation history" })).toHaveClass("md:hidden");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("complementary", { name: "Conversation history" })).toHaveClass("md:flex");
    expect(screen.getByText("Existing conversation")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close conversation history" }));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByLabelText("Message")).toBeInTheDocument();
    expect(callsTo("POST", "/api/ai/chat")).toHaveLength(0);
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  });

  it("13 mobile history close button returns to the previous conversation without selecting one", async () => {
    stubViewport(390);
    api(baseRoutes({
      [`GET /api/ai/conversations/${CONV_A.conversationId}/messages`]: () => ({
        status: 200,
        body: {
          ok: true,
          conversationId: CONV_A.conversationId,
          messages: [{ ...jsonReply().body.data, role: "assistant", content: "Previous reply" }],
          total: 1,
          limit: 100,
          offset: 0,
        },
      }),
    }));
    const user = userEvent.setup();
    renderApp("/");
    await openChat(user);
    await user.click(screen.getByText("Existing conversation"));
    expect(await screen.findByText("Previous reply")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Toggle conversation list" }));
    expect(screen.getByRole("button", { name: "Close conversation history" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close conversation history" }));

    expect(screen.getByText("Previous reply")).toBeInTheDocument();
    expect(screen.getByText(`Current: ${CONV_A.title}`)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close AI chat panel" })).toBeInTheDocument();
    expect(callsTo("POST", "/api/ai/chat")).toHaveLength(0);
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  });
});
