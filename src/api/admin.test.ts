import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminSendCode,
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
});
