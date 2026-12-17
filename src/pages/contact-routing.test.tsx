import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import App from "../App";
import { clearAccountCsrfToken } from "../api/account";

beforeAll(() => {
  Object.defineProperty(window, "scrollTo", {
    writable: true,
    configurable: true,
    value: () => {},
  });
});

interface Call {
  method: string;
  path: string;
}

interface HandlerResult {
  status: number;
  body: unknown;
}

type Handler = (call: { method: string; path: string; body: Record<string, unknown> | undefined }) => HandlerResult;

let calls: Call[] = [];

function reply(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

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
      const call = { method, path: url.pathname + url.search, body };
      calls.push(call);
      const handler =
        routes[`${method} ${call.path}`] ??
        routes[`${method} ${url.pathname}`] ??
        routes[`* ${url.pathname}`];
      if (!handler) throw new TypeError(`Unhandled request: ${method} ${call.path}`);
      const result = handler(call);
      return reply(result.status, result.body);
    })
  );
}

const ADA = {
  id: 7,
  email: "ada@example.com",
  displayName: "Ada Lovelace",
  emailVerified: true,
  createdAt: "2026-01-01 09:00:00",
};

const unauthenticated: Handler = () => ({
  status: 401,
  body: { ok: false, error: "unauthorized", message: "Please sign in to your account." },
});

const guestFeedbackRoutes: Record<string, Handler> = {
  "GET /api/feedback/types": () => ({
    status: 200,
    body: {
      ok: true,
      types: [
        { value: "bug", label: "Bug report", description: "Something is broken." },
        { value: "feature", label: "Feature request", description: "An idea." },
        { value: "question", label: "Question", description: "A question." },
        { value: "other", label: "Other", description: "Anything else." },
      ],
      limits: {
        title: { min: 4, max: 140 },
        description: { min: 20, max: 5000 },
        reply: { min: 1, max: 5000 },
        name: { min: 2, max: 80 },
      },
      site: { publicOrigin: "https://site.test" },
    },
  }),
  "GET /api/feedback/token": () => ({ status: 200, body: { ok: true, token: "form-123" } }),
};

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>
  );
}

describe("Contact routing and navigation", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    sessionStorage.clear();
    clearAccountCsrfToken();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("lets guests open Contact on desktop and mobile and keeps the link pointing at /contact", async () => {
    api({ "GET /api/auth/me": unauthenticated, ...guestFeedbackRoutes });
    const user = userEvent.setup();
    renderAt("/");

    await waitFor(() => {
      expect(calls.some((call) => call.path === "/api/auth/me")).toBe(true);
    });

    const header = screen.getByRole("banner");
    await waitFor(() => {
      const contact = within(header).getAllByRole("link", { name: "Contact" });
      expect(contact).toHaveLength(1);
      expect(contact[0]).toHaveAttribute("href", "/contact");
    });

    await user.click(screen.getByRole("button", { name: "Toggle menu" }));
    await waitFor(() => {
      const contact = within(header).getAllByRole("link", { name: "Contact" });
      expect(contact).toHaveLength(2);
      for (const link of contact) {
        expect(link).toHaveAttribute("href", "/contact");
      }
    });

    const contactLinks = within(header).getAllByRole("link", { name: "Contact" });
    await user.click(contactLinks[contactLinks.length - 1]);

    expect(await screen.findByRole("heading", { name: "Send a Message" })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Name/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Subject/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Message/)).toBeInTheDocument();
  });

  it("redirects a signed-in user from Contact to Tickets on desktop and mobile", async () => {
    api({
      "GET /api/auth/me": () => ({ status: 200, body: { ok: true, user: ADA } }),
      "GET /api/user/tickets": () => ({ status: 200, body: { ok: true, total: 0, tickets: [] } }),
      ...guestFeedbackRoutes,
    });
    const user = userEvent.setup();
    renderAt("/contact");

    expect(
      await screen.findByRole("heading", { name: "My tickets" })
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Name/)).not.toBeInTheDocument();

    const header = screen.getByRole("banner");
    await waitFor(() => {
      const contact = within(header).getAllByRole("link", { name: "Contact" });
      expect(contact).toHaveLength(1);
      expect(contact[0]).toHaveAttribute("href", "/account/tickets");
    });

    await user.click(screen.getByRole("button", { name: "Toggle menu" }));
    await waitFor(() => {
      const contact = within(header).getAllByRole("link", { name: "Contact" });
      expect(contact).toHaveLength(2);
      for (const link of contact) {
        expect(link).toHaveAttribute("href", "/account/tickets");
      }
    });
  });

  it("restores the guest Contact form after signing out", async () => {
    let signedIn = true;
    api({
      "GET /api/auth/me": () =>
        signedIn
          ? { status: 200, body: { ok: true, user: ADA } }
          : {
              status: 401,
              body: { ok: false, error: "unauthorized", message: "Please sign in to your account." },
            },
      "GET /api/user/tickets": () => ({ status: 200, body: { ok: true, total: 0, tickets: [] } }),
      "POST /api/auth/logout": () => {
        signedIn = false;
        return { status: 200, body: { ok: true } };
      },
      ...guestFeedbackRoutes,
    });
    const user = userEvent.setup();
    renderAt("/account");

    expect(
      await screen.findByRole("heading", { name: "Welcome back, Ada Lovelace" })
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sign out" }));

    expect(
      await screen.findByRole("heading", { name: /Need help\? Open a ticket/ })
    ).toBeInTheDocument();

    const header = screen.getByRole("banner");
    await waitFor(() => {
      const contact = within(header).getByRole("link", { name: "Contact" });
      expect(contact).toHaveAttribute("href", "/contact");
    });
    await user.click(within(header).getByRole("link", { name: "Contact" }));

    expect(await screen.findByRole("heading", { name: "Send a Message" })).toBeInTheDocument();
  });
});
