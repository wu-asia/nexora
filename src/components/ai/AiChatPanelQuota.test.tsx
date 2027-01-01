import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import App from "../../App";
import { clearAccountCsrfToken, setAccountCsrfToken } from "../../api/account";

beforeAll(() => {
  Object.defineProperty(window, "scrollTo", { writable: true, configurable: true, value: () => {} });
});

function reply(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const USER = {
  id: 7,
  email: "ada@example.com",
  displayName: "Ada Lovelace",
  emailVerified: true,
  createdAt: "2026-01-01 09:00:00",
};

function quota(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    quota_day: "2027-01-01",
    timezone: "UTC",
    resets_at: "2027-01-02T00:00:00.000Z",
    retry_after_seconds: 3600,
    policy_mode: "inherit",
    requests: { used: 2, limit: 5, remaining: 3, unlimited: false },
    tokens: {
      used: 2500,
      allowance: 10000,
      balance: 7500,
      remaining: 7500,
      debt: 0,
      debt_opening: 0,
      adjustment: 0,
      waived: 0,
      unlimited: false,
    },
    blocked: null,
    recovery: null,
    chat_enabled: true,
    can_send: true,
    ...overrides,
  };
}

type Handler = (call: { method: string; path: string; body?: unknown }) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;

let calls: Array<{ method: string; path: string; body?: unknown }> = [];

function api(routes: Record<string, Handler>) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const method = (init.method ?? "GET").toUpperCase();
      const body = typeof init.body === "string" && init.body ? JSON.parse(init.body) : undefined;
      const path = url.pathname + url.search;
      calls.push({ method, path, body });
      const handler = routes[`${method} ${path}`] ?? routes[`${method} ${url.pathname}`];
      if (!handler) return reply(404, { ok: false, error: "not_found", message: "not found" });
      const result = await handler({ method, path, body });
      return reply(result.status, result.body);
    })
  );
}

function baseRoutes(overrides: Record<string, Handler> = {}) {
  return {
    "GET /api/auth/me": () => ({ status: 200, body: { ok: true, user: USER } }),
    "GET /api/ai/conversations": () => ({ status: 200, body: { ok: true, conversations: [], total: 0 } }),
    "POST /api/ai/chat/stream": () => ({ status: 404, body: {} }),
    ...overrides,
  };
}

async function openPanel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Open Nexora AI chat" }));
  await screen.findByLabelText("Message");
  return screen.getByTestId("ai-chat-panel");
}

describe("AiChatPanel quota experience", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    sessionStorage.clear();
    localStorage.clear();
    clearAccountCsrfToken();
    setAccountCsrfToken("csrf-user-1");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("shows remaining requests/tokens and reset time from the server quota endpoint", async () => {
    api(baseRoutes({ "GET /api/ai/chat/quota": () => ({ status: 200, body: quota() }) }));
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={["/"]}><App /></MemoryRouter>);
    await openPanel(user);

    expect(await screen.findByTestId("ai-quota-requests")).toHaveTextContent("Requests left 3 / 5");
    expect(screen.getByTestId("ai-quota-tokens")).toHaveTextContent("Tokens left 7,500 / 10,000");
    expect(screen.getByTestId("ai-quota-reset")).toHaveTextContent(/Resets/);
    expect(screen.queryByTestId("ai-quota-blocked")).not.toBeInTheDocument();
    expect(calls.some((c) => c.method === "GET" && c.path === "/api/ai/chat/quota")).toBe(true);
  });

  it("explains token debt (not an ordinary reset) and applies the server quota snapshot from an error", async () => {
    const blocked = quota({
      tokens: { used: 11500, allowance: 10000, balance: -1500, remaining: 0, debt: 1500, debt_opening: 1500, adjustment: 0, waived: 0, unlimited: false },
      blocked: { reason: "token_debt" },
      recovery: { kind: "debt_repayment", days_until_clear: 2, estimated_at: "2027-01-03T00:00:00.000Z", daily_allowance: 10000 },
      can_send: false,
    });
    api(
      baseRoutes({
        "GET /api/ai/chat/quota": () => ({ status: 200, body: quota() }),
        "POST /api/ai/chat": () => ({
          status: 429,
          body: {
            ok: false,
            error: "ai_token_debt",
            message: "AI usage paused while overage is repaid.",
            retryAfterSeconds: 3600,
            debtRecovery: { debt_tokens: 1500, days_until_clear: 2 },
            quota: blocked,
          },
        }),
      })
    );
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={["/"]}><App /></MemoryRouter>);
    await openPanel(user);

    await user.type(screen.getByLabelText("Message"), "Hello there");
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByTestId("ai-quota-blocked")).toHaveTextContent(/token debt of 1,500/);
    });
    expect(screen.getByTestId("ai-quota-blocked")).toHaveTextContent(/This is not a normal daily reset/);
    expect(screen.getAllByText(/token debt of 1,500/).length).toBeGreaterThan(0);
    // Once the server snapshot reports a block, the composer button is paused.
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("shows a disabled-account notice from the quota snapshot and does not send", async () => {
    const disabled = quota({
      policy_mode: "disabled",
      requests: { used: 0, limit: 0, remaining: 0, unlimited: false },
      tokens: { used: 0, allowance: 0, balance: 0, remaining: 0, debt: 0, debt_opening: 0, adjustment: 0, waived: 0, unlimited: false },
      blocked: { reason: "user_disabled" },
      can_send: false,
    });
    api(baseRoutes({ "GET /api/ai/chat/quota": () => ({ status: 200, body: disabled }) }));
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={["/"]}><App /></MemoryRouter>);
    await openPanel(user);

    expect(await screen.findByTestId("ai-quota-blocked")).toHaveTextContent(/AI chat is disabled for this account/);
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(calls.some((c) => c.method === "POST" && c.path.startsWith("/api/ai/chat"))).toBe(false);
  });
});
