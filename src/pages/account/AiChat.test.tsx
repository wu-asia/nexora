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

function renderAt(path = "/ai-chat") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>
  );
}

const callsTo = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);

describe("AI chat entry page and dock availability", () => {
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
    expect(screen.getByRole("button", { name: "Open Nexora AI chat" })).toBeInTheDocument();
  });

  it("shows sign-in guidance for guests on the entry page and inside the panel", async () => {
    api({ "GET /api/auth/me": me(null) });
    const user = userEvent.setup();
    renderAt();

    expect(await screen.findByRole("heading", { name: "Nexora AI customer service" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Sign in" }).every((l) => l.getAttribute("href") === "/login")).toBe(true);
    expect(screen.queryByLabelText("Message")).not.toBeInTheDocument();

    // Opening the panel as a guest shows the same guidance inside the panel.
    await user.click(screen.getByRole("button", { name: "Open Nexora AI chat" }));
    const panel = screen.getByTestId("ai-chat-panel");
    expect(panel).toHaveTextContent("Sign in to use Nexora AI");
    expect(screen.queryByLabelText("Message")).not.toBeInTheDocument();
    expect(callsTo("GET", "/api/ai/conversations")).toHaveLength(0);
  });

  it("shows verification guidance for an unverified registered user", async () => {
    api({ "GET /api/auth/me": me({ ...VERIFIED_USER, emailVerified: false }) });
    renderAt();

    expect(await screen.findByText(/still needs email verification/)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Verify email" }).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Message")).not.toBeInTheDocument();
    expect(callsTo("GET", "/api/ai/conversations")).toHaveLength(0);
  });

  it("offers the panel opener for a verified user without loading chat data", async () => {
    api({
      "GET /api/auth/me": me(VERIFIED_USER),
      "GET /api/ai/conversations": () => ({ status: 200, body: { ok: true, conversations: [], total: 0 } }),
    });
    renderAt();

    expect(await screen.findByRole("button", { name: "Open AI chat panel" })).toBeInTheDocument();
    // The entry page itself never touches the AI endpoints — only opening
    // the panel does (lazily, on first open).
    expect(callsTo("GET", "/api/ai/conversations")).toHaveLength(0);
  });
});
