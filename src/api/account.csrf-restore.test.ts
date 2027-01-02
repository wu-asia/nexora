import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountMe, loginAccount, setAccountCsrfToken, getAccountCsrfToken, clearAccountCsrfToken } from "./account";

const fetchMock = vi.fn();

describe("account CSRF session restore", () => {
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

  function jsonOk(body: unknown) {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  it("adopts the CSRF token re-issued by GET /api/auth/me", async () => {
    // Cookie-restored session: authenticated, but no usable CSRF token yet.
    expect(getAccountCsrfToken()).toBe("");
    fetchMock.mockResolvedValue(
      jsonOk({
        ok: true,
        user: { id: 7, email: "u@x.test", displayName: "U", emailVerified: true },
        csrfToken: "restored-user-token",
      })
    );

    const result = await accountMe();
    expect(result.ok).toBe(true);
    expect(getAccountCsrfToken()).toBe("restored-user-token");
    expect(sessionStorage.getItem("nexora.account.csrf")).toBe("restored-user-token");

    // The restored token is sent on the next write.
    fetchMock.mockResolvedValue(
      jsonOk({ ok: true, user: { id: 7, email: "u@x.test", displayName: "U", emailVerified: true } })
    );
    await loginAccount("u@x.test", "pw");
    const [, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("restored-user-token");
  });

  it("forwards the Turnstile token on register / login / forgot-password", async () => {
    fetchMock.mockResolvedValue(jsonOk({ ok: true, expiresInSeconds: 600, resendAfterSeconds: 60 }));
    await loginAccount("u@x.test", "pw", "tok-login");
    let [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    expect(url).toBe("https://api.test/api/auth/login");
    expect(JSON.parse(String(init.body)).turnstileToken).toBe("tok-login");

    const { registerAccount, forgotAccountPassword } = await import("./account");
    await registerAccount({ email: "u@x.test", password: "pw", turnstileToken: "tok-signup" });
    [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    expect(url).toBe("https://api.test/api/auth/register");
    expect(JSON.parse(String(init.body)).turnstileToken).toBe("tok-signup");

    await forgotAccountPassword("u@x.test", "tok-reset");
    [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    expect(url).toBe("https://api.test/api/auth/forgot-password");
    expect(JSON.parse(String(init.body)).turnstileToken).toBe("tok-reset");
  });

  it("setAccountCsrfToken still works for the login response path", () => {
    setAccountCsrfToken("login-token");
    expect(getAccountCsrfToken()).toBe("login-token");
  });
});
