import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminSendCode,
  adminPasswordLogin,
  adminUpdatePolicy,
  adminMe,
  clearCsrfToken,
  getCsrfToken,
  setCsrfToken,
} from "./admin";

const fetchMock = vi.fn();

describe("admin API client", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test/");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    sessionStorage.clear();
    clearCsrfToken();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("explains an unstructured 404 instead of echoing a bare Not found", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
    } as unknown as Response);

    const result = await adminSendCode("owner@gmail.com");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("not_found");
    expect(result.message).toContain("HTTP 404");
  });

  it("keeps the CSRF token in memory and session storage only", () => {
    setCsrfToken("csrf-123");
    expect(getCsrfToken()).toBe("csrf-123");
    expect(sessionStorage.getItem("nexora.admin.csrf")).toBe("csrf-123");
    clearCsrfToken();
    expect(getCsrfToken()).toBe("");
    expect(sessionStorage.getItem("nexora.admin.csrf")).toBeNull();
  });

  it("sends cookies but never places credentials in the URL", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: true, expiresInSeconds: 600 }), { status: 200 })
    );
    await adminSendCode("owner@gmail.com");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.test/api/admin/auth/send-code");
    expect(url).not.toContain("owner@gmail.com");
    expect(init.credentials).toBe("include");
    expect(init.body).not.toContain("csrf-");
  });

  it("adds the CSRF header to owner writes", async () => {
    setCsrfToken("csrf-abc");
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: true, policy: { paused: 1 } }), { status: 200 })
    );
    const result = await adminUpdatePolicy({ paused: 1 });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["X-CSRF-Token"]).toBe("csrf-abc");
    expect(result.ok).toBe(true);
  });

  it("restores the console from the endpoint that carries permissions", async () => {
    const permissions = [
      "dashboard.view",
      "tickets.view",
      "tickets.reply",
      "users.view",
      "admins.view",
      "audit.view",
    ];
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          admin: { id: 1, email: "owner@gmail.com", displayName: "Owner", role: "owner" },
          permissions,
        }),
        { status: 200 }
      )
    );

    const result = await adminMe();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.test/api/admin/console/me");
    expect(init.credentials).toBe("include");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.permissions).toEqual(permissions);
  });

  it("maps server errors without exposing internals", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: false, error: "forbidden", message: "No access" }), {
        status: 403,
      })
    );
    const result = await adminMe();
    expect(result).toMatchObject({ ok: false, code: "forbidden", status: 403, message: "No access" });
  });

  it("reports network failures as a typed error", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    const result = await adminMe();
    expect(result).toMatchObject({ ok: false, code: "network_error" });
  });

  it("posts the password in the request body and never in the URL", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          admin: { id: 1, email: "owner@gmail.com", displayName: "Owner", role: "owner" },
          csrfToken: "csrf-pw",
        }),
        { status: 200 }
      )
    );

    const result = await adminPasswordLogin("owner@gmail.com", "S3cret-Pass!");

    expect(result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.test/api/admin/auth/password");
    expect(url).not.toContain("owner@gmail.com");
    expect(url).not.toContain("S3cret-Pass!");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
    expect(JSON.parse(init.body as string)).toEqual({
      email: "owner@gmail.com",
      password: "S3cret-Pass!",
    });
  });

  it("maps a failed password sign-in to the shared invalid_credentials message", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: false, error: "invalid_credentials" }), { status: 401 })
    );

    const result = await adminPasswordLogin("owner@gmail.com", "wrong-password");
    expect(result).toMatchObject({ ok: false, code: "invalid_credentials", status: 401 });
    if (result.ok) return;
    expect(result.message).toBe(
      "That email address and password do not match an administrator account."
    );
  });

  it("keeps a structured 404 error code intact instead of showing the stale-build hint", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: false,
          error: "invalid_admin",
          message: "That email address is not an administrator account.",
        }),
        { status: 404 }
      )
    );

    const result = await adminSendCode("owner@gmail.com");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("invalid_admin");
    expect(result.message).toBe("That email address is not an administrator account.");
    expect(result.message).not.toContain("HTTP 404");
  });
});
