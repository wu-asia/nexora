import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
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

let calls: Call[] = [];
type Handler = (call: Call) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;

function reply(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

/** Network-boundary stub: real App, real AccountProvider, real API clients. */
function api(routes: Record<string, Handler>) {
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

const me = (user: Record<string, unknown> | null): Handler => () => ({
  status: user ? 200 : 401,
  body: user
    ? { ok: true, user }
    : { ok: false, error: "unauthorized", message: "Please sign in to your account." },
});

const CONV_A = {
  conversationId: "c-aaaaaaaa",
  title: "First question",
  status: "active",
  messageCount: 2,
  totalTokens: 42,
  model: "deepseek-flash",
  lastMessageAt: "2026-12-30 10:00:00",
  createdAt: "2026-12-30 09:00:00",
  updatedAt: "2026-12-30 10:00:00",
};

function message(overrides: Record<string, unknown> = {}) {
  return {
    messageId: "1",
    role: "user",
    content: "Hello",
    status: "completed",
    model: null,
    provider: null,
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    latencyMs: null,
    errorCode: null,
    createdAt: "2026-12-30 09:00:00",
    updatedAt: "2026-12-30 09:00:00",
    ...overrides,
  };
}

function renderAt(path = "/ai-chat") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>
  );
}

const callsTo = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);

function baseRoutes(overrides: Record<string, Handler> = {}) {
  return {
    "GET /api/auth/me": me(VERIFIED_USER),
    "GET /api/ai/conversations": () => ({ status: 200, body: { ok: true, conversations: [CONV_A], total: 1 } }),
    [`GET /api/ai/conversations/${CONV_A.conversationId}/messages`]: () => ({
      status: 200,
      body: { ok: true, conversationId: CONV_A.conversationId, messages: [], total: 0, limit: 100, offset: 0 },
    }),
    ...overrides,
  };
}

describe("AI chat route and identity states", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    sessionStorage.clear();
    localStorage.clear();
    clearAccountCsrfToken();
    setAccountCsrfToken("csrf-user-1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("exposes the AI Chat route in public navigation", async () => {
    api({ "GET /api/auth/me": me(null) });
    renderAt("/");
    await waitFor(() => expect(callsTo("GET", "/api/auth/me")).toHaveLength(1));
    expect(screen.getAllByRole("link").some((l) => l.getAttribute("href") === "/ai-chat")).toBe(true);
  });

  it("shows sign-in guidance for guests and never renders the composer", async () => {
    api({ "GET /api/auth/me": me(null) });
    renderAt();

    expect(await screen.findByRole("heading", { name: "Sign in to use Nexora AI" })).toBeInTheDocument();
    // The public navbar also exposes a "Sign in" link; both must point to /login.
    expect(screen.getAllByRole("link", { name: "Sign in" }).every((l) => l.getAttribute("href") === "/login")).toBe(true);
    expect(screen.getAllByRole("link", { name: "Create account" }).every((l) => l.getAttribute("href") === "/register")).toBe(true);
    expect(screen.queryByLabelText("Message")).not.toBeInTheDocument();
    expect(callsTo("GET", "/api/ai/conversations")).toHaveLength(0);
  });

  it("shows verification guidance for an unverified registered user", async () => {
    api({ "GET /api/auth/me": me({ ...VERIFIED_USER, emailVerified: false }) });
    renderAt();

    expect(await screen.findByRole("heading", { name: "Verify your email to use Nexora AI" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Verify email" })).toHaveAttribute("href", "/verify-email");
    expect(screen.queryByLabelText("Message")).not.toBeInTheDocument();
    expect(callsTo("GET", "/api/ai/conversations")).toHaveLength(0);
  });

  it("renders the workspace and conversation list for a verified user", async () => {
    api(baseRoutes());
    renderAt();

    expect(await screen.findByRole("heading", { name: "Welcome to Nexora AI" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /^First question/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New conversation" })).toBeInTheDocument();
    expect(screen.getByLabelText("Message")).toBeInTheDocument();
  });

  it("loads historical messages when a conversation is selected", async () => {
    api(baseRoutes({
      [`GET /api/ai/conversations/${CONV_A.conversationId}/messages`]: () => ({
        status: 200,
        body: {
          ok: true,
          conversationId: CONV_A.conversationId,
          messages: [
            message({ messageId: "1" }),
            message({ messageId: "2", role: "assistant", content: "**Hello** there", model: "deepseek-flash" }),
          ],
          total: 2,
          limit: 100,
          offset: 0,
        },
      }),
    }));
    const user = userEvent.setup();
    renderAt();

    await user.click(await screen.findByRole("button", { name: /^First question/ }));
    expect(await screen.findByText("Hello", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("there")).toBeInTheDocument();
    expect(screen.getByText("Hello", { selector: "strong" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Welcome to Nexora AI" })).not.toBeInTheDocument();
  });

  it("sends a message with a strict whitelist payload and renders the reply", async () => {
    let chatCount = 0;
    api(baseRoutes({
      "POST /api/ai/chat": () => {
        chatCount += 1;
        return {
          status: 200,
          body: {
            ok: true,
            data: {
              conversationId: CONV_A.conversationId,
              messageId: "99",
              content: "Hi, I am Nexora AI.",
              model: "deepseek-flash",
            },
          },
        };
      },
      [`GET /api/ai/conversations/${CONV_A.conversationId}/messages`]: () => ({
        status: 200,
        body: {
          ok: true,
          conversationId: CONV_A.conversationId,
          messages: chatCount
            ? [
                message({ messageId: "1", content: "你好，请介绍一下 Nexora" }),
                message({ messageId: "99", role: "assistant", content: "Hi, I am Nexora AI.", model: "deepseek-flash" }),
              ]
            : [],
          total: chatCount ? 2 : 0,
          limit: 100,
          offset: 0,
        },
      }),
    }));
    const user = userEvent.setup();
    renderAt();

    await user.type(await screen.findByLabelText("Message"), "你好，请介绍一下 Nexora");
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(chatCount).toBe(1));
    const sent = callsTo("POST", "/api/ai/chat")[0];
    expect(sent.body).toEqual({ conversationId: null, message: "你好，请介绍一下 Nexora" });
    expect(Object.keys(sent.body ?? {})).toEqual(["conversationId", "message"]);
    expect(sent.headers["X-CSRF-Token"]).toBe("csrf-user-1");
    expect(await screen.findByText("Hi, I am Nexora AI.")).toBeInTheDocument();
  });

  it("prevents duplicate submission while a request is in flight", async () => {
    let resolveChat: (v: { status: number; body: unknown }) => void = () => {};
    api(baseRoutes({
      "POST /api/ai/chat": () =>
        new Promise((resolve) => {
          resolveChat = resolve;
        }),
    }));
    const user = userEvent.setup();
    renderAt();

    await user.type(await screen.findByLabelText("Message"), "one message");
    const button = screen.getByRole("button", { name: "Send" });
    await user.click(button);
    await user.click(button);

    expect(callsTo("POST", "/api/ai/chat")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent(/thinking|Sending/);
    resolveChat({
      status: 200,
      body: { ok: true, data: { conversationId: CONV_A.conversationId, messageId: "9", content: "ok", model: "deepseek-flash" } },
    });
  });

  it("validates empty input and caps long text at the server limit", async () => {
    api(baseRoutes());
    const user = userEvent.setup();
    renderAt();

    await user.click(await screen.findByRole("button", { name: "Send" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a message.");
    expect(callsTo("POST", "/api/ai/chat")).toHaveLength(0);
    expect(screen.getByLabelText("Message")).toHaveAttribute("maxLength", "4000");
  });

  it("shows a failed turn state and supports retry after a provider error", async () => {
    let attempt = 0;
    api(baseRoutes({
      "POST /api/ai/chat": () => {
        attempt += 1;
        return attempt === 1
          ? { status: 503, body: { ok: false, error: "ai_provider_unavailable", message: "Provider down." } }
          : {
              status: 200,
              body: { ok: true, data: { conversationId: CONV_A.conversationId, messageId: "100", content: "Recovered reply", model: "glm-5.3" } },
            };
      },
      [`GET /api/ai/conversations/${CONV_A.conversationId}/messages`]: () => ({
        status: 200,
        body: {
          ok: true,
          conversationId: CONV_A.conversationId,
          messages: attempt === 1
            ? [
                message({ messageId: "1", content: "Will it work?" }),
                message({ messageId: "2", role: "assistant", content: "", status: "failed", errorCode: "AI_PROVIDER_UNAVAILABLE" }),
              ]
            : [
                message({ messageId: "1", content: "Will it work?" }),
                message({ messageId: "100", role: "assistant", content: "Recovered reply", model: "glm-5.3" }),
              ],
          total: 2,
          limit: 100,
          offset: 0,
        },
      }),
    }));
    const user = userEvent.setup();
    renderAt();

    await user.type(await screen.findByLabelText("Message"), "Will it work?");
    await user.click(screen.getByRole("button", { name: "Send" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/temporarily unavailable/);
    expect(await screen.findByText(/This reply failed/)).toBeInTheDocument();
    expect(screen.getByText("Will it work?", { selector: "p" })).toBeInTheDocument();

    await user.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(attempt).toBe(2));
    expect(await screen.findByText("Recovered reply")).toBeInTheDocument();
  });

  it("maps 401, 429 and timeout failures to actionable messages", async () => {
    api(baseRoutes({
      "POST /api/ai/chat": () => ({
        status: 401,
        body: { ok: false, error: "unauthorized", message: "Please sign in to your account." },
      }),
    }));
    const user = userEvent.setup();
    const first = renderAt();
    await user.type(await screen.findByLabelText("Message"), "hello");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session has expired. Please sign in again.");
    expect(within(alert).getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    first.unmount();

    api(baseRoutes({
      "POST /api/ai/chat": () => ({
        status: 429,
        body: { ok: false, error: "ai_rate_limited", message: "slow down", retryAfterSeconds: 30 },
      }),
    }));
    const second = renderAt();
    await user.type(await screen.findByLabelText("Message"), "hello again");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Too many requests/);
    expect(screen.getByRole("alert")).toHaveTextContent(/30 seconds/);
    second.unmount();

    api(baseRoutes({
      "POST /api/ai/chat": () => {
        const error = new DOMException("timed out", "TimeoutError");
        throw error;
      },
    }));
    renderAt();
    await user.type(await screen.findByLabelText("Message"), "third");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/timed out/);
  });

  it("deletes a conversation with confirmation and clears the active view", async () => {
    let removed = false;
    api(baseRoutes({
      "GET /api/ai/conversations": () => ({
        status: 200,
        body: { ok: true, conversations: removed ? [] : [CONV_A], total: removed ? 0 : 1 },
      }),
      [`DELETE /api/ai/conversations/${CONV_A.conversationId}`]: () => {
        removed = true;
        return { status: 200, body: { ok: true } };
      },
      [`GET /api/ai/conversations/${CONV_A.conversationId}/messages`]: () => ({
        status: 200,
        body: {
          ok: true,
          conversationId: CONV_A.conversationId,
          messages: [message({ messageId: "1" })],
          total: 1,
          limit: 100,
          offset: 0,
        },
      }),
    }));
    const user = userEvent.setup();
    renderAt();

    const item = await screen.findByRole("button", { name: /^First question/ });
    await user.click(item);
    expect(await screen.findByText("Hello")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: `Delete ${CONV_A.title}` }));
    expect(callsTo("DELETE", `/api/ai/conversations/${CONV_A.conversationId}`)).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: `Confirm delete ${CONV_A.title}` }));

    await waitFor(() => expect(callsTo("DELETE", `/api/ai/conversations/${CONV_A.conversationId}`)).toHaveLength(1));
    expect(await screen.findByText("Conversation deleted.")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Welcome to Nexora AI" })).toBeInTheDocument();
  });

  it("does not execute HTML embedded in an AI reply", async () => {
    api(baseRoutes({
      [`GET /api/ai/conversations/${CONV_A.conversationId}/messages`]: () => ({
        status: 200,
        body: {
          ok: true,
          conversationId: CONV_A.conversationId,
          messages: [
            message({
              messageId: "2",
              role: "assistant",
              content: '<img src=x onerror="window.__pwned=true"> **safe**',
            }),
          ],
          total: 1,
          limit: 100,
          offset: 0,
        },
      }),
    }));
    const user = userEvent.setup();
    renderAt();

    await user.click(await screen.findByRole("button", { name: /^First question/ }));
    await waitFor(() => expect(document.querySelector("img")).toBeNull());
    expect(screen.getByText("safe")).toBeInTheDocument();
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined();
  });
});
