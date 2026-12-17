import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountMe,
  clearAccountCsrfToken,
  createAccountTicket,
  forgotAccountPassword,
  getAccountCsrfToken,
  getAccountTicket,
  listAccountTickets,
  loginAccount,
  logoutAccount,
  registerAccount,
  replyAccountTicket,
  resendAccountVerification,
  resetAccountPassword,
  setAccountCsrfToken,
  updateAccountProfile,
  verifyAccountEmail,
} from "./account";

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("account API client", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test/");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    sessionStorage.clear();
    localStorage.clear();
    clearAccountCsrfToken();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("keeps the CSRF token in memory and under its own sessionStorage key", () => {
    setAccountCsrfToken("csrf-user-1");
    expect(getAccountCsrfToken()).toBe("csrf-user-1");
    expect(sessionStorage.getItem("nexora.account.csrf")).toBe("csrf-user-1");
    // Never shares the admin key.
    expect(sessionStorage.getItem("nexora.admin.csrf")).toBeNull();

    // A fresh module-level read falls back to sessionStorage.
    clearAccountCsrfToken();
    expect(getAccountCsrfToken()).toBe("");
    expect(sessionStorage.getItem("nexora.account.csrf")).toBeNull();
  });

  it("restores the CSRF token from sessionStorage when memory is empty", async () => {
    sessionStorage.setItem("nexora.account.csrf", "restored-token");
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true, user: { id: 1 } }));

    await accountMe();

    // Reading through the getter repopulates memory; use it on a write.
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true, user: { id: 1, displayName: "Ada" } }));
    await updateAccountProfile("Ada");
    const [, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("restored-token");
  });

  it("recovers the CSRF token from localStorage in a new tab", async () => {
    // A new tab shares the persistent cookie but starts with an empty
    // sessionStorage and module memory.
    localStorage.setItem("nexora.account.csrf", "other-tab-token");
    fetchMock.mockResolvedValue(
      jsonResponse(200, { ok: true, user: { id: 1, displayName: "Ada" } })
    );

    await updateAccountProfile("Ada");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("other-tab-token");

    // Signing out clears the shared copy so no stale token lingers.
    clearAccountCsrfToken();
    expect(localStorage.getItem("nexora.account.csrf")).toBeNull();
    expect(sessionStorage.getItem("nexora.account.csrf")).toBeNull();
  });

  it("sends cookies with every request and never puts credentials in the URL", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        ok: true,
        user: { id: 4, email: "ada@example.com", displayName: "Ada", emailVerified: true },
        csrfToken: "csrf-login",
      })
    );

    const result = await loginAccount("ada@example.com", "correct horse battery");

    expect(result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.test/api/auth/login");
    expect(url).not.toContain("ada@example.com");
    expect(url).not.toContain("correct");
    expect(init.credentials).toBe("include");
    expect(init.cache).toBe("no-store");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBeUndefined();
    expect(JSON.parse(init.body as string)).toEqual({
      email: "ada@example.com",
      password: "correct horse battery",
    });
  });

  it("adds the CSRF header to writes but not to reads", async () => {
    setAccountCsrfToken("csrf-abc");
    fetchMock.mockResolvedValue(
      jsonResponse(201, {
        ok: true,
        reference: "NX-ABC12345",
        ticket: { reference: "NX-ABC12345" },
      })
    );

    await createAccountTicket({
      type: "bug",
      title: "Export button broken",
      description: "Clicking export produces no file at all on the reports page.",
    });

    let [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.test/api/user/tickets");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("csrf-abc");

    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true, total: 0, tickets: [] }));
    await listAccountTickets("?status=open");
    [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe("https://api.test/api/user/tickets?status=open");
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBeUndefined();
  });

  it("hits the documented account and user endpoints", async () => {
    // Each call resolves with a minimal success payload; assert on the URLs.
    const okBodies = [
      { ok: true, resendAfterSeconds: 60, expiresInSeconds: 600, quotaRemaining: 2 },
      { ok: true, resendAfterSeconds: 60, expiresInSeconds: 600, quotaRemaining: 2 },
      { ok: true, email: "ada@example.com", verified: true },
      { ok: true },
      { ok: true, user: { id: 1 } },
      { ok: true, resendAfterSeconds: 60, expiresInSeconds: 600, quotaRemaining: 2 },
      { ok: true },
      { ok: true, user: { id: 1 } },
      { ok: true, ticket: { id: 1 } },
      { ok: true, reply: { id: 2 }, status: "open", updatedAt: "2026-01-01T00:00:00.000Z" },
    ];
    fetchMock.mockImplementation(async () => jsonResponse(200, okBodies.shift()));

    await registerAccount({ email: "ada@example.com", password: "correct horse battery" });
    await resendAccountVerification("ada@example.com");
    await verifyAccountEmail("ada@example.com", "123456");
    await logoutAccount();
    await accountMe();
    await forgotAccountPassword("ada@example.com");
    await resetAccountPassword("ada@example.com", "654321", "new correct horse");
    await updateAccountProfile("Ada Lovelace");
    await getAccountTicket("NX-ABC12345");
    await replyAccountTicket("NX-ABC12345", "Still happening today.");

    const calls = fetchMock.mock.calls.map(([url, init]) => ({
      url: String(url).replace("https://api.test", ""),
      method: (init as RequestInit).method,
      body: JSON.parse(((init as RequestInit).body as string) || "null"),
    }));

    expect(calls).toEqual([
      {
        url: "/api/auth/register",
        method: "POST",
        body: { email: "ada@example.com", password: "correct horse battery" },
      },
      { url: "/api/auth/resend-verification", method: "POST", body: { email: "ada@example.com" } },
      {
        url: "/api/auth/verify-email",
        method: "POST",
        body: { email: "ada@example.com", code: "123456" },
      },
      { url: "/api/auth/logout", method: "POST", body: {} },
      { url: "/api/auth/me", method: "GET", body: null },
      { url: "/api/auth/forgot-password", method: "POST", body: { email: "ada@example.com" } },
      {
        url: "/api/auth/reset-password",
        method: "POST",
        body: { email: "ada@example.com", code: "654321", newPassword: "new correct horse" },
      },
      {
        url: "/api/user/profile",
        method: "PATCH",
        body: { displayName: "Ada Lovelace" },
      },
      { url: "/api/user/tickets/NX-ABC12345", method: "GET", body: null },
      {
        url: "/api/user/tickets/NX-ABC12345/replies",
        method: "POST",
        body: { body: "Still happening today." },
      },
    ]);
  });

  it("keeps server error messages, field errors and retry hints", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(429, {
        ok: false,
        error: "rate_limited",
        message: "Too many requests. Please wait a moment and try again.",
        retryAfterSeconds: 42,
      })
    );

    const resend = await resendAccountVerification("ada@example.com");
    expect(resend.ok).toBe(false);
    if (resend.ok) return;
    expect(resend.code).toBe("rate_limited");
    expect(resend.status).toBe(429);
    expect(resend.retryAfterSeconds).toBe(42);
    expect(resend.message).toBe("Too many requests. Please wait a moment and try again.");

    fetchMock.mockResolvedValue(
      jsonResponse(400, {
        ok: false,
        error: "validation_failed",
        message: "Check the highlighted fields and try again.",
        fields: { email: "Enter a valid email address." },
      })
    );
    const register = await registerAccount({ email: "bad", password: "short" });
    if (register.ok) throw new Error("expected failure");
    expect(register.code).toBe("validation_failed");
    expect(register.fields).toEqual({ email: "Enter a valid email address." });

    fetchMock.mockResolvedValue(
      jsonResponse(409, { ok: false, error: "email_taken", message: "An account with this email address already exists. Please sign in instead." })
    );
    const taken = await registerAccount({ email: "ada@example.com", password: "correct horse battery" });
    if (taken.ok) throw new Error("expected failure");
    expect(taken.code).toBe("email_taken");
  });

  it("falls back to built-in copy when the server only sends a code", async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { ok: false, error: "invalid_credentials" }));
    const result = await loginAccount("ada@example.com", "wrong password");
    if (result.ok) throw new Error("expected failure");
    expect(result.code).toBe("invalid_credentials");
    expect(result.message).toMatch(/do not match an account/);

    fetchMock.mockResolvedValue(jsonResponse(400, { ok: false, error: "code_expired" }));
    const expired = await verifyAccountEmail("ada@example.com", "123456");
    if (expired.ok) throw new Error("expected failure");
    expect(expired.message).toMatch(/expired/i);
  });

  it("explains an unstructured 404 instead of echoing a bare Not found", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
    } as unknown as Response);

    const result = await getAccountTicket("NX-ABC12345");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("not_found");
    expect(result.message).toContain("HTTP 404");
  });

  it("keeps a structured ticket 404 as a normal not-found message", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(404, { ok: false, error: "not_found", message: "Ticket not found." })
    );
    const result = await getAccountTicket("NX-OTHER123");
    if (result.ok) throw new Error("expected failure");
    expect(result.code).toBe("not_found");
    expect(result.message).toBe("Ticket not found.");
    expect(result.message).not.toContain("HTTP 404");
  });

  it("maps network failures and a missing API base without throwing", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const offline = await accountMe();
    if (offline.ok) throw new Error("expected failure");
    expect(offline.code).toBe("network_error");

    vi.stubEnv("VITE_API_BASE_URL", "");
    const unconfigured = await accountMe();
    if (unconfigured.ok) throw new Error("expected failure");
    expect(unconfigured.code).toBe("not_configured");
  });
});
