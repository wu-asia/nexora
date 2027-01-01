import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import App from "../../../App";
import { clearCsrfToken, setCsrfToken } from "../../../api/admin";

/**
 * Phase 5 — Owner-only AI management centre.
 *
 * Three layers are exercised here: the navigation filter (ordinary Admin and
 * impersonation must not see AI links), the page route guard (direct URL access
 * is denied client-side), and the fact that the guard re-reads /console/me
 * rather than trusting client state. The server-side requireOwner + ownerOnly
 * checks are covered by backend/test/ai-phase2-admin-api.test.js.
 */

interface Call {
  method: string;
  path: string;
}

const AI_PERMISSIONS = [
  "ai.providers.manage",
  "ai.models.manage",
  "ai.settings.manage",
  "ai.logs.view",
  "ai.usage.view",
];

const OWNER = {
  ok: true,
  admin: { id: 1, email: "owner@nexora.test", displayName: "Owner", role: "owner" },
  permissions: ["dashboard.view", "tickets.view", "audit.view", ...AI_PERMISSIONS],
  actor: null,
  impersonation: null,
  csrfToken: "csrf-admin-1",
};

const ORDINARY_ADMIN = {
  ok: true,
  admin: { id: 2, email: "staff@nexora.test", displayName: "Staff", role: "admin" },
  // Ordinary Admins never receive ownerOnly AI capabilities.
  permissions: ["dashboard.view", "tickets.view", "audit.view"],
  actor: null,
  impersonation: null,
  csrfToken: "csrf-admin-1",
};

type Handler = (call: Call) => { status: number; body: unknown };

function reply(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

/** Empty-but-valid AI telemetry so the Owner dashboard renders its empty state. */
function emptyAiData(path: string) {
  if (path.includes("/dashboard")) return { ok: true, tickets: {}, mail: {}, recentActivity: [] };
  if (path.includes("/dashboard")) return { ok: true, tickets: {}, mail: {}, recentActivity: [] };
  if (path.includes("/statistics")) return { ok: true, summary: { total_requests: 0, success_rate: 0 }, series: [] };
  if (path.includes("/settings")) return { ok: true, settings: {} };
  if (path.includes("/providers")) return { ok: true, providers: [] };
  if (path.includes("/models")) return { ok: true, models: [] };
  if (path.includes("/logs")) return { ok: true, logs: [], total: 0, limit: 5, offset: 0 };
  if (path.includes("/health")) return { ok: true, chat_enabled: false, providers: [], models: [] };
  return { ok: true };
}

let calls: Call[] = [];

function api(me: Record<string, unknown>) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const method = (init.method ?? "GET").toUpperCase();
      const call: Call = { method, path: url.pathname + url.search };
      calls.push(call);
      if (url.pathname === "/api/admin/console/me") return reply(200, me);
      return reply(200, emptyAiData(url.pathname + url.search));
    })
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>
  );
}

describe("Owner-only AI management centre", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    sessionStorage.clear();
    clearCsrfToken();
    setCsrfToken("csrf-admin-1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("shows the AI navigation group and dashboard to the Owner", async () => {
    api(OWNER);
    renderAt("/admin/ai");

    expect(await screen.findByRole("heading", { name: "AI Dashboard" })).toBeInTheDocument();
    expect(screen.getAllByText("AI management").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "AI providers" })).toHaveAttribute("href", "/admin/ai/providers");
    expect(screen.getByRole("link", { name: "AI API keys" })).toHaveAttribute("href", "/admin/ai/api-keys");
    expect(screen.getByRole("link", { name: "AI request logs" })).toHaveAttribute("href", "/admin/ai/logs");
    expect(screen.getByRole("link", { name: "AI usage" })).toHaveAttribute("href", "/admin/ai/statistics");
    expect(screen.getByRole("link", { name: "AI user quotas" })).toHaveAttribute("href", "/admin/ai/users");
    // Empty telemetry must render an empty state, never fabricated statistics.
    expect(await screen.findByText(/No AI requests have been recorded yet/)).toBeInTheDocument();
    await waitFor(() =>
      expect(calls.some((c) => c.path === "/api/admin/console/ai/health")).toBe(true)
    );
  });

  it("hides AI navigation from an ordinary Admin and denies a direct URL", async () => {
    api(ORDINARY_ADMIN);
    renderAt("/admin/ai/providers");

    expect(await screen.findByRole("heading", { name: "AI management is Owner-only" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("restricted to the Owner account");
    expect(screen.queryByRole("link", { name: "AI providers" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "AI dashboard" })).not.toBeInTheDocument();
    // The page guard re-verifies /console/me; no AI configuration request is made.
    expect(calls.some((c) => c.path.includes("/api/admin/console/ai/"))).toBe(false);
  });

  it("hides AI navigation and denies owner-only pages during impersonation", async () => {
    api({
      ...OWNER,
      admin: { ...OWNER.admin, role: "admin" },
      impersonation: {
        targetAdminId: 9,
        targetEmail: "target@nexora.test",
        expiresAt: "2099-01-01 00:00:00",
      },
    });
    renderAt("/admin/ai/models");

    expect(await screen.findByRole("heading", { name: "AI management is Owner-only" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/impersonation session/);
    expect(screen.queryByRole("link", { name: "AI models" })).not.toBeInTheDocument();
    expect(calls.some((c) => c.path.includes("/api/admin/console/ai/models"))).toBe(false);
  });

  it("denies an Owner session that is missing ownerOnly AI capabilities", async () => {
    api({ ...OWNER, permissions: ["dashboard.view", "ai.logs.view"] });
    renderAt("/admin/ai/routing");

    expect(await screen.findByRole("heading", { name: "AI management is Owner-only" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/not available for this session/);
  });

  it("denies direct access to the AI user quota page for an ordinary Admin", async () => {
    api(ORDINARY_ADMIN);
    renderAt("/admin/ai/users");

    expect(await screen.findByRole("heading", { name: "AI management is Owner-only" })).toBeInTheDocument();
    expect(calls.some((c) => c.path.includes("/api/admin/console/ai/users"))).toBe(false);
  });

  it("keeps non-AI console pages available to an ordinary Admin", async () => {
    api(ORDINARY_ADMIN);
    renderAt("/admin");

    await waitFor(() => expect(screen.getByRole("link", { name: "Overview" })).toBeInTheDocument());
    expect(screen.getByRole("link", { name: "Tickets" })).toHaveAttribute("href", "/admin/tickets");
    expect(screen.queryByRole("link", { name: "AI dashboard" })).not.toBeInTheDocument();
    expect(screen.queryByText("AI management")).not.toBeInTheDocument();
  });
});
