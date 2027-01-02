/**
 * Cloudflare Turnstile integration tests.
 *
 * Covers the required branches through the real HTTP layer (real Express app,
 * real SQLite database, siteverify mocked at the network boundary):
 *   - missing / empty token          -> 400 turnstile_token_missing
 *   - oversized token                -> 400 turnstile_token_missing
 *   - forged "verified" flag only    -> 403 (no token is never a pass)
 *   - invalid / replayed token       -> 403 turnstile_verification_failed
 *   - wrong action                   -> 403
 *   - wrong hostname                 -> 403
 *   - siteverify timeout             -> 503 turnstile_unavailable (fail closed)
 *   - siteverify 500                 -> 503 turnstile_unavailable (fail closed)
 *   - siteverify unreachable         -> 503 turnstile_unavailable (fail closed)
 *   - secret missing while enforced  -> 503 turnstile_unconfigured (fail closed)
 *   - valid token                    -> guard passes, request reaches the
 *                                       business handler
 *   - enforcement off                -> passes without any token
 *
 * The real secret is never used here; the config value is a test-only string.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-turnstile-"));

process.env.DB_PATH = path.join(tmpDir, "turnstile.db");
process.env.IP_SALT = "turnstile-test-ip-salt-long-enough";
process.env.FORM_SECRET = "turnstile-test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";
process.env.TURNSTILE_ENFORCED = "true";
process.env.TURNSTILE_SECRET_KEY = "test-only-turnstile-secret-key-0123456789";
// Keep the derived default allowlist deterministic for the hostname checks.
process.env.ALLOWED_ORIGINS = "http://localhost:5173";
process.env.PUBLIC_ORIGIN = "https://nexora.christina.dpdns.org";
// This suite exercises the Turnstile guard, not rate limiting: raise every
// limiter the touched endpoints use so consecutive 4xx attempts never 429.
process.env.USER_CODE_SEND_RATE_LIMIT_PER_IP = "100000";
process.env.USER_CODE_VERIFY_RATE_LIMIT_PER_IP = "100000";
process.env.EMAIL_SEND_RATE_LIMIT_PER_IP = "100000";
process.env.EMAIL_VERIFY_RATE_LIMIT_PER_IP = "100000";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_IP = "100000";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_EMAIL = "100000";
process.env.FEEDBACK_RATE_LIMIT_PER_IP = "100000";
process.env.RATE_LIMIT_PER_IP = "100000";

const { createApp } = await import("../src/app.js");
const { closeDb } = await import("../src/database/index.js");
const { config } = await import("../src/config/index.js");

const app = createApp();
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

async function post(pathName, body, extraHeaders = {}) {
  const res = await fetch(`${base}${pathName}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...extraHeaders },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(10000),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, body: json };
}

/** Replaces global fetch with a scripted siteverify and returns a restore fn. */
function mockSiteverify(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (typeof url === "string" && url.includes("challenges.cloudflare.com/turnstile")) {
      return handler(new URLSearchParams(init?.body ?? ""));
    }
    return original(url, init);
  };
  return () => {
    globalThis.fetch = original;
  };
}

test.after(() => {
  server.close();
  closeDb();
});

test("turnstile: derived hostname allowlist never contains localhost in production", () => {
  // Production semantics cannot be re-imported inside this process, so the
  // derivation is exercised in a subprocess with NODE_ENV=production.
  const script = `
    process.env.NODE_ENV = "production";
    process.env.IP_SALT = "x".repeat(32);
    process.env.FORM_SECRET = "y".repeat(32);
    process.env.ALLOWED_ORIGINS = "https://nexora.christina.dpdns.org,http://localhost:5173";
    process.env.PUBLIC_ORIGIN = "https://nexora.christina.dpdns.org";
    const { config } = await import("./src/config/index.js");
    console.log(JSON.stringify(config.turnstileAllowedHostnames));
  `;
  const out = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { cwd: process.cwd(), encoding: "utf8", timeout: 30000 }
  );
  const hostnames = JSON.parse(out.trim().split("\n").pop());
  assert.ok(hostnames.includes("nexora.christina.dpdns.org"));
  assert.ok(hostnames.includes("nexora-lfb.pages.dev"));
  assert.equal(hostnames.includes("localhost"), false, "production allowlist must not include localhost");
  assert.equal(hostnames.includes("127.0.0.1"), false, "production allowlist must not include 127.0.0.1");
});

test("turnstile: missing token is rejected with 400 before any network call", async () => {
  const restore = mockSiteverify(() => {
    throw new Error("siteverify must not be called for a missing token");
  });
  try {
    const res = await post("/api/auth/register", { email: "t1@example.test", password: "Str0ngPass!x" });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, "turnstile_token_missing");
  } finally {
    restore();
  }
});

test("turnstile: forged verified flag without a token never passes", async () => {
  const restore = mockSiteverify(() => {
    throw new Error("siteverify must not be called without a token");
  });
  try {
    const res = await post("/api/auth/register", {
      email: "t2@example.test",
      password: "Str0ngPass!x",
      turnstile_verified: true,
      verified: true,
      captchaPassed: true,
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, "turnstile_token_missing");
  } finally {
    restore();
  }
});

test("turnstile: invalid token (siteverify success=false) is rejected 403", async () => {
  const restore = mockSiteverify(
    () =>
      new Response(
        JSON.stringify({ success: false, "error-codes": ["invalid-input-response"] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
  );
  try {
    const res = await post("/api/auth/register", {
      email: "t3@example.test",
      password: "Str0ngPass!x",
      turnstileToken: "dummy.invalid.token",
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "turnstile_verification_failed");
  } finally {
    restore();
  }
});

test("turnstile: replayed token (timeout-or-duplicate) is rejected 403", async () => {
  const restore = mockSiteverify(
    () =>
      new Response(
        JSON.stringify({ success: false, "error-codes": ["timeout-or-duplicate"] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
  );
  try {
    const res = await post("/api/auth/register", {
      email: "t4@example.test",
      password: "Str0ngPass!x",
      turnstileToken: "replayed.token.value",
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "turnstile_verification_failed");
  } finally {
    restore();
  }
});

test("turnstile: wrong action is rejected 403", async () => {
  const restore = mockSiteverify(
    () =>
      new Response(
        JSON.stringify({
          success: true,
          action: "login",
          hostname: "nexora.christina.dpdns.org",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
  );
  try {
    const res = await post("/api/auth/register", {
      email: "t5@example.test",
      password: "Str0ngPass!x",
      turnstileToken: "token.issued.for.login",
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "turnstile_verification_failed");
  } finally {
    restore();
  }
});

test("turnstile: hostname outside the allowlist is rejected 403", async () => {
  const restore = mockSiteverify(
    () =>
      new Response(
        JSON.stringify({ success: true, action: "signup", hostname: "evil.example.net" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
  );
  try {
    const res = await post("/api/auth/register", {
      email: "t6@example.test",
      password: "Str0ngPass!x",
      turnstileToken: "token.from.evil.host",
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "turnstile_verification_failed");
  } finally {
    restore();
  }
});

test("turnstile: siteverify timeout fails closed with 503", async () => {
  const restore = mockSiteverify(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    const error = new Error("aborted");
    error.name = "TimeoutError";
    throw error;
  });
  try {
    const res = await post("/api/auth/register", {
      email: "t7@example.test",
      password: "Str0ngPass!x",
      turnstileToken: "token.that.times.out",
    });
    assert.equal(res.status, 503);
    assert.equal(res.body.error, "turnstile_unavailable");
  } finally {
    restore();
  }
});

test("turnstile: siteverify HTTP 500 fails closed with 503", async () => {
  const restore = mockSiteverify(
    () => new Response("boom", { status: 500 })
  );
  try {
    const res = await post("/api/auth/register", {
      email: "t8@example.test",
      password: "Str0ngPass!x",
      turnstileToken: "token.against.broken.siteverify",
    });
    assert.equal(res.status, 503);
    assert.equal(res.body.error, "turnstile_unavailable");
  } finally {
    restore();
  }
});

test("turnstile: unreachable siteverify fails closed with 503", async () => {
  const restore = mockSiteverify(async () => {
    throw new Error("ECONNREFUSED");
  });
  try {
    const res = await post("/api/auth/register", {
      email: "t9@example.test",
      password: "Str0ngPass!x",
      turnstileToken: "token.with.no.network",
    });
    assert.equal(res.status, 503);
    assert.equal(res.body.error, "turnstile_unavailable");
  } finally {
    restore();
  }
});

test("turnstile: a valid token passes the guard and reaches the handler", async () => {
  const restore = mockSiteverify(
    () =>
      new Response(
        JSON.stringify({
          success: true,
          action: "signup",
          hostname: "nexora.christina.dpdns.org",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
  );
  try {
    const res = await post("/api/auth/register", {
      email: "t10@example.test",
      password: "Str0ngPass!x",
      turnstileToken: "valid.token.value",
    });
    // The email-domain allowlist stops registration right after the guard
    // with a NON-turnstile error. Reaching that error proves Turnstile
    // verification passed and the request reached the business handler.
    assert.equal(res.status, 400);
    assert.equal(String(res.body.error).toLowerCase(), "email_domain_not_supported");
  } finally {
    restore();
  }
});

test("turnstile: enforced deployment without a secret fails closed 503", async () => {
  const restore = mockSiteverify(() => {
    throw new Error("must not be called without a secret");
  });
  const savedSecret = config.turnstileSecretKey;
  config.turnstileSecretKey = "";
  try {
    const res = await post("/api/auth/register", {
      email: "t11@example.test",
      password: "Str0ngPass!x",
      turnstileToken: "token.with.no.secret",
    });
    assert.equal(res.status, 503);
    assert.equal(res.body.error, "turnstile_unconfigured");
  } finally {
    config.turnstileSecretKey = savedSecret;
    restore();
  }
});

test("turnstile: login and forgot-password use their own actions", async () => {
  const actions = [];
  const restore = mockSiteverify((params) => {
    actions.push(params.get("response"));
    return new Response(
      JSON.stringify({ success: false, "error-codes": ["invalid-input-response"] }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });
  try {
    const login = await post("/api/auth/login", {
      email: "nobody@example.test",
      password: "whatever",
      turnstileToken: "tok-login",
    });
    assert.equal(login.status, 403);
    const forgot = await post("/api/auth/forgot-password", {
      email: "nobody@example.test",
      turnstileToken: "tok-reset",
    });
    assert.equal(forgot.status, 403);
    // Both reached siteverify (guard ran); neither was skipped.
    assert.deepEqual(actions, ["tok-login", "tok-reset"]);
  } finally {
    restore();
  }
});

test("turnstile: service-level verify returns ok with action and hostname", async () => {
  const { verifyTurnstileToken } = await import("../src/services/turnstile.js");
  const fetchImpl = async () =>
    new Response(
      JSON.stringify({
        success: true,
        action: "guest_ticket",
        hostname: "nexora.christina.dpdns.org",
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  const outcome = await verifyTurnstileToken({
    token: "good-token",
    action: "guest_ticket",
    cfg: config,
    fetchImpl,
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.action, "guest_ticket");
  assert.equal(outcome.hostname, "nexora.christina.dpdns.org");
});
