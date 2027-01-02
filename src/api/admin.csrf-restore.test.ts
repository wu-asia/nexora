import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminMe,
  adminPasswordLogin,
  adminAuthMe,
  clearCsrfToken,
  getCsrfToken,
} from "./admin";

const fetchMock = vi.fn();

describe("admin CSRF session restore", () => {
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

  function jsonOk(body: unknown) {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  it("adopts the CSRF token re-issued by GET /console/me", async () => {
    // Simulates a cookie-restored tab: no login happened in this tab, so no
    // token exists yet. The boot call must repair the missing token.
    expect(getCsrfToken()).toBe("");
    fetchMock.mockResolvedValue(
      jsonOk({
        ok: true,
        admin: { id: 1, email: "o@x.test", displayName: "O", role: "owner" },
        permissions: ["dashboard.view"],
        csrfToken: "restored-console-token",
      })
    );

    const result = await adminMe();
    expect(result.ok).toBe(true);
    expect(getCsrfToken()).toBe("restored-console-token");
    expect(sessionStorage.getItem("nexora.admin.csrf")).toBe("restored-console-token");

    // A subsequent write carries the restored token.
    fetchMock.mockResolvedValue(jsonOk({ ok: true }));
    await adminPasswordLogin("o@x.test", "pw");
    const [, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBe(
      "restored-console-token"
    );
  });

  it("adopts the CSRF token from GET /auth/me (forced password change flow)", async () => {
    expect(getCsrfToken()).toBe("");
    fetchMock.mockResolvedValue(
      jsonOk({
        ok: true,
        admin: { id: 2, email: "a@x.test", displayName: "A", role: "admin" },
        csrfToken: "restored-auth-token",
      })
    );

    const result = await adminAuthMe();
    expect(result.ok).toBe(true);
    expect(getCsrfToken()).toBe("restored-auth-token");
  });

  it("keeps an existing token when /me does not return one", async () => {
    setTokenViaStorage();
    fetchMock.mockResolvedValue(
      jsonOk({
        ok: true,
        admin: { id: 1, email: "o@x.test", displayName: "O", role: "owner" },
        permissions: [],
      })
    );

    await adminMe();
    expect(getCsrfToken()).toBe("pre-existing-token");
  });

  function setTokenViaStorage() {
    sessionStorage.setItem("nexora.admin.csrf", "pre-existing-token");
    // Prime the in-memory mirror through a write-path read.
    expect(getCsrfToken()).toBe("pre-existing-token");
  }
});
