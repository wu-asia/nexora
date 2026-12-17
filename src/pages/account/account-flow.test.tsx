import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import App from "../../App";
import { clearAccountCsrfToken, setAccountCsrfToken } from "../../api/account";

// ScrollToTop calls window.scrollTo, which jsdom does not implement.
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
  headers: Record<string, string>;
  body: Record<string, unknown> | undefined;
}

interface HandlerResult {
  status: number;
  body: unknown;
}

type Handler = (call: Call) => HandlerResult;

let calls: Call[] = [];

function reply(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

/**
 * Stubs fetch at the network boundary so the real account API client, the
 * auth context and every route run together exactly as they do in the app.
 */
function api(routes: Record<string, Handler>) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const method = (init.method ?? "GET").toUpperCase();
      const headers = (init.headers ?? {}) as Record<string, string>;
      const body =
        typeof init.body === "string" && init.body
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      const call: Call = { method, path: url.pathname + url.search, headers, body };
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

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>
  );
}

async function enterCode(
  user: ReturnType<typeof userEvent.setup>,
  code: string,
  label = "Verification code"
) {
  for (let index = 0; index < code.length; index += 1) {
    const box = screen.getByLabelText(`${label}, digit ${index + 1}`);
    await user.type(box, code[index]);
  }
}

function callsTo(method: string, path: string) {
  return calls.filter((call) => call.method === method && call.path === path);
}

describe("registered account flow", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    sessionStorage.clear();
    clearAccountCsrfToken();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("offers guest, register and sign-in choices on the home page and navigates", async () => {
    api({ "GET /api/auth/me": unauthenticated });
    const user = userEvent.setup();
    renderAt("/");

    await waitFor(() => expect(callsTo("GET", "/api/auth/me")).toHaveLength(1));

    const links = screen.getAllByRole("link");
    // Guest support stays available without an account.
    expect(
      links.some(
        (link) =>
          link.getAttribute("href") === "/support" && /Submit as a guest/i.test(link.textContent ?? "")
      )
    ).toBe(true);
    expect(
      links.some(
        (link) =>
          link.getAttribute("href") === "/ticket" && /Track a guest ticket/i.test(link.textContent ?? "")
      )
    ).toBe(true);
    // Register and sign-in choices exist in navigation and on the page.
    const registerLinks = links.filter(
      (link) => link.getAttribute("href") === "/register" && /create account/i.test(link.textContent ?? "")
    );
    expect(registerLinks.length).toBeGreaterThanOrEqual(2);
    const loginLinks = links.filter(
      (link) => link.getAttribute("href") === "/login" && /sign in/i.test(link.textContent ?? "")
    );
    expect(loginLinks.length).toBeGreaterThanOrEqual(2);

    // Navbar "Create account" navigates to the registration page.
    const navRegister = links.find(
      (link) => link.getAttribute("href") === "/register" && link.textContent?.trim() === "Create account"
    );
    expect(navRegister).toBeTruthy();
    await user.click(navRegister!);
    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();

    // From there the navbar "Sign in" link reaches the login page.
    const navLogin = screen
      .getAllByRole("link")
      .find((link) => link.getAttribute("href") === "/login" && link.textContent?.trim() === "Sign in");
    expect(navLogin).toBeTruthy();
    await user.click(navLogin!);
    expect(await screen.findByRole("heading", { name: "Sign in to your account" })).toBeInTheDocument();
    // The login page keeps guest support one click away.
    expect(screen.getByRole("link", { name: "Continue as a guest" })).toHaveAttribute("href", "/support");
  });

  it("registers, verifies the email, signs in automatically and survives a refresh", async () => {
    let signedIn = false;
    api({
      "GET /api/auth/me": () =>
        signedIn
          ? { status: 200, body: { ok: true, user: ADA } }
          : { status: 401, body: { ok: false, error: "unauthorized", message: "Please sign in to your account." } },
      "POST /api/auth/register": () => ({
        status: 201,
        body: {
          ok: true,
          email: "ada@example.com",
          expiresInSeconds: 600,
          resendAfterSeconds: 60,
          quotaRemaining: 2,
        },
      }),
      "POST /api/auth/verify-email": () => ({
        status: 200,
        body: { ok: true, email: "ada@example.com", verified: true },
      }),
      "POST /api/auth/login": () => {
        signedIn = true;
        return {
          status: 200,
          body: { ok: true, user: ADA, csrfToken: "csrf-login-1", expiresInSeconds: 43200 },
        };
      },
      "GET /api/user/tickets": () => ({
        status: 200,
        body: {
          ok: true,
          total: 1,
          tickets: [
            {
              id: 11,
              reference: "NX-AAAA1111",
              type: "bug",
              title: "Cannot export report",
              status: "open",
              descriptionPreview: "Clicking export produces no file at all.",
              createdAt: "2026-01-02 10:00:00",
              updatedAt: "2026-01-03 11:00:00",
            },
          ],
        },
      }),
    });

    const user = userEvent.setup();
    const view = renderAt("/register");
    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Display name/), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email address"), "Ada@Example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse battery");
    await user.type(screen.getByLabelText("Confirm password"), "correct horse battery");
    await user.click(screen.getByRole("button", { name: /Create account/ }));

    expect(
      await screen.findByText(/We sent a 6-digit verification code to ada@example.com/)
    ).toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/register")[0].body).toEqual({
      email: "ada@example.com",
      password: "correct horse battery",
      displayName: "Ada Lovelace",
    });

    await enterCode(user, "123456");
    await user.click(screen.getByRole("button", { name: "Verify email" }));

    expect(
      await screen.findByRole("heading", { name: "Welcome back, Ada Lovelace" })
    ).toBeInTheDocument();
    expect(await screen.findByText("1 ticket submitted")).toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/verify-email")[0].body).toEqual({
      email: "ada@example.com",
      code: "123456",
    });
    expect(callsTo("POST", "/api/auth/login")[0].body).toEqual({
      email: "ada@example.com",
      password: "correct horse battery",
    });
    expect(sessionStorage.getItem("nexora.account.csrf")).toBe("csrf-login-1");

    // Refresh: a brand-new App mount at /account restores the session from the cookie.
    view.unmount();
    renderAt("/account");
    expect(
      await screen.findByRole("heading", { name: "Welcome back, Ada Lovelace" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Sign in to your account" })).not.toBeInTheDocument();
    expect(callsTo("GET", "/api/auth/me")).toHaveLength(2);
  });

  it("blocks invalid registration input locally and surfaces a duplicate email", async () => {
    api({
      "GET /api/auth/me": unauthenticated,
      "POST /api/auth/register": () => ({
        status: 409,
        body: {
          ok: false,
          error: "email_taken",
          message: "An account with this email address already exists. Please sign in instead.",
        },
      }),
    });
    const user = userEvent.setup();
    renderAt("/register");
    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Create account/ }));
    expect(await screen.findByText("Enter your email address.")).toBeInTheDocument();
    expect(screen.getByText("Enter a password.")).toBeInTheDocument();
    expect(screen.getByText("Confirm your password.")).toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/register")).toHaveLength(0);

    await user.type(screen.getByLabelText("Email address"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse battery");
    await user.type(screen.getByLabelText("Confirm password"), "correct horse");
    await user.click(screen.getByRole("button", { name: /Create account/ }));
    expect(await screen.findByText("Passwords do not match.")).toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/register")).toHaveLength(0);

    await user.clear(screen.getByLabelText("Confirm password"));
    await user.type(screen.getByLabelText("Confirm password"), "correct horse battery");
    await user.click(screen.getByRole("button", { name: /Create account/ }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/already exists/i);
    expect(callsTo("POST", "/api/auth/register")).toHaveLength(1);
    // Still on the details step so the email can be changed or the user can sign in.
    expect(screen.getByRole("heading", { name: "Create your account" })).toBeInTheDocument();
  });

  it("guards account pages, rejects a wrong password and returns to the requested page after login", async () => {
    api({
      "GET /api/auth/me": unauthenticated,
      "POST /api/auth/login": (call) =>
        call.body?.password === "wrong-password"
          ? {
              status: 401,
              body: {
                ok: false,
                error: "invalid_credentials",
                message: "That email address and password do not match an account.",
              },
            }
          : {
              status: 200,
              body: { ok: true, user: ADA, csrfToken: "csrf-login-2", expiresInSeconds: 43200 },
            },
      "GET /api/user/tickets": () => ({
        status: 200,
        body: { ok: true, total: 0, tickets: [] },
      }),
    });
    const user = userEvent.setup();

    // Visiting a protected page while signed out redirects to the login page.
    renderAt("/account/tickets");
    expect(await screen.findByRole("heading", { name: "Sign in to your account" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Enter your email address.")).toBeInTheDocument();
    expect(screen.getByText("Enter your password.")).toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/login")).toHaveLength(0);

    await user.type(screen.getByLabelText("Email address"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/do not match an account/i);
    // The typed password is cleared after a failed attempt.
    expect(screen.getByLabelText("Password")).toHaveValue("");

    // Password visibility toggle.
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "text");

    await user.type(screen.getByLabelText("Password"), "correct horse battery");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    // Returned to the page the guard originally blocked.
    expect(await screen.findByRole("heading", { name: "My tickets" })).toBeInTheDocument();
    expect(await screen.findByText("No tickets yet")).toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/login")).toHaveLength(2);
  });

  it("verifies an email from the standalone page, handling an expired code and resend", async () => {
    api({
      "GET /api/auth/me": unauthenticated,
      "POST /api/auth/resend-verification": () => ({
        status: 200,
        body: { ok: true, resendAfterSeconds: 60, expiresInSeconds: 600, quotaRemaining: 2 },
      }),
      "POST /api/auth/verify-email": (call) =>
        call.body?.code === "111111"
          ? {
              status: 400,
              body: {
                ok: false,
                error: "code_expired",
                message: "That code has expired. Please request a new one.",
              },
            }
          : { status: 200, body: { ok: true, email: "ada@example.com", verified: true } },
    });
    const user = userEvent.setup();
    renderAt("/verify-email?email=ada%40example.com");

    expect(await screen.findByRole("heading", { name: "Verify your email address" })).toBeInTheDocument();
    expect(screen.getByLabelText("Email address")).toHaveValue("ada@example.com");
    expect(screen.getByRole("button", { name: "Verify email" })).toBeDisabled();

    await enterCode(user, "111111");
    await user.click(screen.getByRole("button", { name: "Verify email" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/expired/i);
    // Expired code is cleared so a new one can be typed.
    expect(screen.getByLabelText("Verification code, digit 1")).toHaveValue("");

    await user.click(screen.getByRole("button", { name: "Resend code" }));
    expect(
      await screen.findByText(/a new verification code is on its way/i)
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Resend code \(5?\d+s\)/ })).toBeDisabled();
    expect(callsTo("POST", "/api/auth/resend-verification")[0].body).toEqual({
      email: "ada@example.com",
    });

    await enterCode(user, "222222");
    await user.click(screen.getByRole("button", { name: "Verify email" }));
    expect(await screen.findByRole("heading", { name: "Sign in to your account" })).toBeInTheDocument();
    expect(
      screen.getByText("Your email address is verified. Sign in to continue.")
    ).toBeInTheDocument();
  });

  it("asks for an email before resending a verification code", async () => {
    api({
      "GET /api/auth/me": unauthenticated,
      "POST /api/auth/resend-verification": () => ({ status: 200, body: { ok: true } }),
    });
    const user = userEvent.setup();
    renderAt("/verify-email");
    expect(await screen.findByRole("heading", { name: "Verify your email address" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Resend code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter your email address first.");
    expect(callsTo("POST", "/api/auth/resend-verification")).toHaveLength(0);
  });

  it("recovers a password: generic forgot response, reset validation, expired code and success", async () => {
    let resetAttempts = 0;
    api({
      "GET /api/auth/me": unauthenticated,
      "POST /api/auth/forgot-password": () => ({
        status: 200,
        body: { ok: true, resendAfterSeconds: 60, expiresInSeconds: 600, quotaRemaining: 3 },
      }),
      "POST /api/auth/reset-password": () => {
        resetAttempts += 1;
        if (resetAttempts === 1) {
          return {
            status: 400,
            body: {
              ok: false,
              error: "code_expired",
              message: "That code has expired. Please request a new one.",
            },
          };
        }
        return { status: 200, body: { ok: true } };
      },
    });
    const user = userEvent.setup();
    renderAt("/forgot-password");
    expect(await screen.findByRole("heading", { name: "Forgot your password?" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Send reset code" }));
    expect(await screen.findByText("Enter your email address.")).toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/forgot-password")).toHaveLength(0);

    await user.type(screen.getByLabelText("Email address"), "nobody@example.com");
    await user.click(screen.getByRole("button", { name: "Send reset code" }));

    expect(await screen.findByRole("heading", { name: "Check your inbox" })).toBeInTheDocument();
    // Same response for any address: never reveals whether an account exists.
    expect(screen.getByRole("status")).toHaveTextContent(
      /If an account exists for that address, we have sent a password reset code/
    );
    expect(callsTo("POST", "/api/auth/forgot-password")[0].body).toEqual({
      email: "nobody@example.com",
    });

    const resetLink = screen.getByRole("link", { name: "Enter your reset code" });
    expect(resetLink).toHaveAttribute("href", "/reset-password?email=nobody%40example.com");
    await user.click(resetLink);

    expect(await screen.findByRole("heading", { name: "Choose a new password" })).toBeInTheDocument();
    expect(screen.getByLabelText("Email address")).toHaveValue("nobody@example.com");
    expect(screen.getByRole("button", { name: "Update password" })).toBeDisabled();

    await enterCode(user, "123456", "Reset code");
    expect(screen.getByRole("button", { name: "Update password" })).toBeEnabled();

    await user.type(screen.getByLabelText("New password"), "short");
    await user.type(screen.getByLabelText("Confirm new password"), "short");
    await user.click(screen.getByRole("button", { name: "Update password" }));
    expect(await screen.findByText("Password must be at least 10 characters.")).toBeInTheDocument();
    expect(callsTo("POST", "/api/auth/reset-password")).toHaveLength(0);

    await user.clear(screen.getByLabelText("New password"));
    await user.type(screen.getByLabelText("New password"), "brand new passphrase");
    await user.clear(screen.getByLabelText("Confirm new password"));
    await user.type(screen.getByLabelText("Confirm new password"), "brand new passphrase");
    await user.click(screen.getByRole("button", { name: "Update password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/expired/i);
    expect(screen.getByLabelText("Reset code, digit 1")).toHaveValue("");

    await enterCode(user, "654321", "Reset code");
    await user.click(screen.getByRole("button", { name: "Update password" }));

    expect(await screen.findByRole("heading", { name: "Password updated" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in with your new password" })).toHaveAttribute(
      "href",
      "/login?reset=1"
    );
    const resetCalls = callsTo("POST", "/api/auth/reset-password");
    expect(resetCalls).toHaveLength(2);
    expect(resetCalls[1].body).toEqual({
      email: "nobody@example.com",
      code: "654321",
      newPassword: "brand new passphrase",
    });
  });

  it("updates the profile and signs out with CSRF protection", async () => {
    setAccountCsrfToken("csrf-dashboard");
    api({
      "GET /api/auth/me": () => ({ status: 200, body: { ok: true, user: ADA } }),
      "PATCH /api/user/profile": (call) => ({
        status: 200,
        body: { ok: true, user: { ...ADA, displayName: call.body?.displayName } },
      }),
      "POST /api/auth/logout": () => ({ status: 200, body: { ok: true } }),
      "GET /api/user/tickets": () => ({
        status: 200,
        body: {
          ok: true,
          total: 2,
          tickets: [
            {
              id: 11,
              reference: "NX-AAAA1111",
              type: "bug",
              title: "Cannot export report",
              status: "open",
              descriptionPreview: "Clicking export produces no file at all.",
              createdAt: "2026-01-02 10:00:00",
              updatedAt: "2026-01-03 11:00:00",
            },
            {
              id: 12,
              reference: "NX-BBBB2222",
              type: "feature",
              title: "Dark mode request",
              status: "closed",
              descriptionPreview: "Would like a dark theme.",
              createdAt: "2026-01-01 10:00:00",
              updatedAt: "2026-01-02 11:00:00",
            },
          ],
        },
      }),
    });
    const user = userEvent.setup();
    renderAt("/account");

    expect(
      await screen.findByRole("heading", { name: "Welcome back, Ada Lovelace" })
    ).toBeInTheDocument();
    expect(await screen.findByText("2 tickets submitted")).toBeInTheDocument();
    expect(screen.getByText("ada@example.com")).toBeInTheDocument();
    expect(screen.getByText("Verified")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /My tickets/ })).toHaveAttribute("href", "/account/tickets");
    expect(screen.getByRole("link", { name: /Submit a ticket/ })).toHaveAttribute(
      "href",
      "/account/tickets/new"
    );

    const nameInput = screen.getByLabelText("Display name");
    expect(nameInput).toHaveValue("Ada Lovelace");
    await user.clear(nameInput);
    await user.type(nameInput, "A");
    await user.click(screen.getByRole("button", { name: "Save name" }));
    expect(await screen.findByText("Name must be between 2 and 80 characters.")).toBeInTheDocument();
    expect(callsTo("PATCH", "/api/user/profile")).toHaveLength(0);

    await user.clear(nameInput);
    await user.type(nameInput, "Ada Byron");
    await user.click(screen.getByRole("button", { name: "Save name" }));
    expect(await screen.findByText("Your profile has been updated.")).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "Welcome back, Ada Byron" })
    ).toBeInTheDocument();
    const patchCall = callsTo("PATCH", "/api/user/profile")[0];
    expect(patchCall.body).toEqual({ displayName: "Ada Byron" });
    expect(patchCall.headers["X-CSRF-Token"]).toBe("csrf-dashboard");

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: /Need help\? Open a ticket/ })).toBeInTheDocument();
    const logoutCall = callsTo("POST", "/api/auth/logout")[0];
    expect(logoutCall.headers["X-CSRF-Token"]).toBe("csrf-dashboard");
    expect(sessionStorage.getItem("nexora.account.csrf")).toBeNull();
    // Back to guest navigation: the navbar offers sign in again.
    expect(
      screen.getAllByRole("link").some((link) => link.getAttribute("href") === "/login")
    ).toBe(true);
  });

  it("lists account tickets, retries after a server error and filters by status", async () => {
    const openTicket = {
      id: 11,
      reference: "NX-AAAA1111",
      type: "bug",
      title: "Cannot export report",
      status: "open",
      descriptionPreview: "Clicking export produces no file at all.",
      createdAt: "2026-01-02 10:00:00",
      updatedAt: "2026-01-03 11:00:00",
    };
    const closedTicket = {
      id: 12,
      reference: "NX-BBBB2222",
      type: "feature",
      title: "Dark mode request",
      status: "closed",
      descriptionPreview: "Would like a dark theme.",
      createdAt: "2026-01-01 10:00:00",
      updatedAt: "2026-01-02 11:00:00",
    };
    let failFirst = true;
    api({
      "GET /api/auth/me": () => ({ status: 200, body: { ok: true, user: ADA } }),
      "GET /api/user/tickets": (call) => {
        if (!call.path.includes("status=") && failFirst) {
          failFirst = false;
          return {
            status: 500,
            body: {
              ok: false,
              error: "server_error",
              message: "The service is temporarily unavailable. Please try again later.",
            },
          };
        }
        if (call.path.includes("status=closed")) {
          return { status: 200, body: { ok: true, total: 1, tickets: [closedTicket] } };
        }
        return { status: 200, body: { ok: true, total: 2, tickets: [openTicket, closedTicket] } };
      },
    });
    const user = userEvent.setup();
    renderAt("/account/tickets");

    expect(await screen.findByRole("alert")).toHaveTextContent(/temporarily unavailable/i);
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("2 tickets")).toBeInTheDocument();
    const first = screen.getByRole("link", { name: /NX-AAAA1111/ });
    expect(first).toHaveAttribute("href", "/account/tickets/NX-AAAA1111");
    expect(within(first).getByText("Cannot export report")).toBeInTheDocument();
    expect(within(first).getByText("Open")).toBeInTheDocument();
    expect(within(first).getByText(/Clicking export produces no file/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /NX-BBBB2222/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /New ticket/ })).toHaveAttribute(
      "href",
      "/account/tickets/new"
    );

    await user.selectOptions(screen.getByLabelText("Status"), "closed");
    await waitFor(() =>
      expect(calls.some((call) => call.path === "/api/user/tickets?status=closed")).toBe(true)
    );
    expect(await screen.findByText("1 ticket")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /NX-AAAA1111/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /NX-BBBB2222/ })).toBeInTheDocument();
  });

  it("submits a ticket from the account, shows replies and adds a reply", async () => {
    setAccountCsrfToken("csrf-ticket");
    const detail = {
      reference: "NX-NEW12345",
      type: "bug",
      title: "Export button does nothing",
      description: "Clicking export on the reports page produces no file at all.",
      status: "open",
      createdAt: "2026-01-05 09:00:00",
      updatedAt: "2026-01-05 10:00:00",
      closedAt: null,
      isAnonymous: false,
      submitterName: "Ada Lovelace",
      thread: [
        {
          id: 1,
          author: "visitor",
          authorName: "Ada Lovelace",
          body: "Clicking export on the reports page produces no file at all.",
          createdAt: "2026-01-05 09:00:00",
        },
        {
          id: 2,
          author: "admin",
          authorName: "Support",
          body: "Thanks, we can reproduce this and are on it.",
          createdAt: "2026-01-05 10:00:00",
        },
      ],
      history: [
        { from: null, to: "new", at: "2026-01-05 09:00:00" },
        { from: "new", to: "open", at: "2026-01-05 09:30:00" },
      ],
    };
    const closedDetail = {
      ...detail,
      reference: "NX-CLOSED12",
      status: "closed",
      closedAt: "2026-01-06 12:00:00",
    };
    api({
      "GET /api/auth/me": () => ({ status: 200, body: { ok: true, user: ADA } }),
      "POST /api/user/tickets": () => ({
        status: 201,
        body: {
          ok: true,
          reference: "NX-NEW12345",
          accessToken: "access-token-value",
          ticket: {
            reference: "NX-NEW12345",
            type: "bug",
            title: "Export button does nothing",
            status: "new",
            createdAt: "2026-01-05 09:00:00",
            updatedAt: "2026-01-05 09:00:00",
            isAnonymous: false,
          },
        },
      }),
      "GET /api/user/tickets/NX-NEW12345": () => ({ status: 200, body: { ok: true, ticket: detail } }),
      "POST /api/user/tickets/NX-NEW12345/replies": () => ({
        status: 201,
        body: {
          ok: true,
          reply: {
            id: 9,
            author: "visitor",
            authorName: "Ada Lovelace",
            body: "Still happening after clearing the cache.",
          },
          status: "open",
          updatedAt: "2026-01-05 11:00:00",
        },
      }),
      "GET /api/user/tickets/NX-OTHER999": () => ({
        status: 404,
        body: { ok: false, error: "not_found", message: "Ticket not found." },
      }),
      "GET /api/user/tickets/NX-CLOSED12": () => ({
        status: 200,
        body: { ok: true, ticket: closedDetail },
      }),
    });
    const user = userEvent.setup();
    const view = renderAt("/account/tickets/new");

    expect(await screen.findByRole("heading", { name: "Submit a support ticket" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Email address")).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Your name/)).toHaveValue("Ada Lovelace");

    await user.selectOptions(screen.getByLabelText("Category"), "bug");
    await user.type(screen.getByLabelText("Subject"), "Export button does nothing");
    await user.type(
      screen.getByLabelText("Description"),
      "Clicking export on the reports page produces no file at all."
    );
    await user.click(screen.getByRole("button", { name: "Submit ticket" }));

    expect(await screen.findByText(/Ticket submitted\./)).toBeInTheDocument();
    expect(await screen.findByText("Thanks, we can reproduce this and are on it.")).toBeInTheDocument();
    expect(screen.getByText(/Reported issue/)).toBeInTheDocument();
    expect(
      screen.getByText((_, node) => node?.tagName === "LI" && /new → open/.test(node.textContent ?? ""))
    ).toBeInTheDocument();

    const createCall = callsTo("POST", "/api/user/tickets")[0];
    expect(createCall.body).toEqual({
      type: "bug",
      title: "Export button does nothing",
      description: "Clicking export on the reports page produces no file at all.",
      name: "Ada Lovelace",
    });
    expect(createCall.headers["X-CSRF-Token"]).toBe("csrf-ticket");

    await user.type(
      screen.getByPlaceholderText(/Add detail or reply/),
      "Still happening after clearing the cache."
    );
    await user.click(screen.getByRole("button", { name: "Send reply" }));
    expect(await screen.findByText("Reply sent. We will follow up shortly.")).toBeInTheDocument();
    expect(screen.getByText("Still happening after clearing the cache.")).toBeInTheDocument();
    const replyCall = callsTo("POST", "/api/user/tickets/NX-NEW12345/replies")[0];
    expect(replyCall.body).toEqual({ body: "Still happening after clearing the cache." });
    expect(replyCall.headers["X-CSRF-Token"]).toBe("csrf-ticket");

    // A ticket that belongs to someone else is denied by the server with 404.
    view.unmount();
    renderAt("/account/tickets/NX-OTHER999");
    expect(await screen.findByText("Ticket not found")).toBeInTheDocument();
    expect(screen.getByText("We could not find that ticket in your account.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to my tickets" })).toHaveAttribute(
      "href",
      "/account/tickets"
    );

    // Closed tickets show the closed notice and hide the reply form.
    view.unmount();
    renderAt("/account/tickets/NX-CLOSED12");
    expect(
      await screen.findByText(/This ticket is closed and can no longer be replied to/)
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send reply" })).not.toBeInTheDocument();
    expect(screen.getByText("Closed")).toBeInTheDocument();
  });

  it("redirects to sign in when the session ends while viewing account tickets", async () => {
    api({
      "GET /api/auth/me": () => ({ status: 200, body: { ok: true, user: ADA } }),
      "GET /api/user/tickets": () => ({
        status: 401,
        body: { ok: false, error: "unauthorized", message: "Please sign in to your account." },
      }),
    });
    renderAt("/account/tickets");
    expect(await screen.findByRole("heading", { name: "Sign in to your account" })).toBeInTheDocument();
  });
});
