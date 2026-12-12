/**
 * Resend transport — request construction, failure modes, log hygiene.
 *
 * Every test here replaces the global `fetch` with a stub. Nothing leaves the
 * machine, so this file is safe to run in CI without a provider account.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-mailer-"));
process.env.DB_PATH = path.join(tmpDir, "mail.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.RESEND_API_KEY = "re_test_key_not_a_real_secret";
process.env.RESEND_FROM_EMAIL = "Nexora <respond@example.test>";
process.env.RESEND_API_BASE_URL = "https://resend.test";
process.env.RESEND_TIMEOUT_MS = "5000";
process.env.LOG_LEVEL = "error";

const { sendEmail, maskEmail } = await import("../src/services/mailer.js");
const { config } = await import("../src/config/index.js");

const originalFetch = globalThis.fetch;

/**
 * Installs a fetch stub for one test and restores the previous one after.
 * The recorded calls let a test assert on exactly what would have been sent.
 */
function withFetchStub(implementation, fn) {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return implementation(url, options);
  };
  return Promise.resolve()
    .then(() => fn(calls))
    .finally(() => {
      globalThis.fetch = originalFetch;
    });
}

/** Silences console output produced by the module under test. */
function captureConsole(fn) {
  const lines = [];
  const original = { log: console.log, error: console.error, warn: console.warn };
  const capture = (...args) => lines.push(args.join(" "));
  console.log = capture;
  console.error = capture;
  console.warn = capture;
  return Promise.resolve()
    .then(() => fn())
    .finally(() => Object.assign(console, original))
    .then(() => lines);
}

const OK_BODY = JSON.stringify({ id: "01a24932-c430-74e2-a93b-b281ae1eafae" });

// ---------------------------------------------------------------------------
// maskEmail
// ---------------------------------------------------------------------------

test("maskEmail keeps one character and the domain, hides the local part", () => {
  assert.equal(maskEmail("zhangsan@gmail.com"), "z***@gmail.com");
  assert.equal(maskEmail("a@163.com"), "a***@163.com");
});

test("maskEmail refuses to echo anything for malformed input", () => {
  assert.equal(maskEmail(""), "***");
  assert.equal(maskEmail("no-at-sign"), "***");
  assert.equal(maskEmail("@nolocal.com"), "***");
  assert.equal(maskEmail(null), "***");
  assert.equal(maskEmail(42), "***");
});

// ---------------------------------------------------------------------------
// Successful send
// ---------------------------------------------------------------------------

test("sendEmail posts a JSON body with bearer auth to the configured base URL", async () => {
  await withFetchStub(
    async () => new Response(OK_BODY, { status: 200 }),
    async (calls) => {
      const result = await sendEmail({
        to: "visitor@gmail.com",
        subject: "Your Nexora code",
        text: "Your code is 123456",
      });

      assert.equal(result.ok, true);
      assert.equal(result.id, "01a24932-c430-74e2-a93b-b281ae1eafae");
      assert.equal(calls.length, 1);

      const [{ url, options }] = calls;
      assert.equal(url, "https://resend.test/emails");
      assert.equal(options.method, "POST");
      assert.equal(
        options.headers.Authorization,
        `Bearer ${config.resendApiKey}`
      );
      assert.equal(options.headers["Content-Type"], "application/json");

      const body = JSON.parse(options.body);
      assert.deepEqual(body.to, ["visitor@gmail.com"]);
      assert.equal(body.from, config.resendFromEmail);
      assert.equal(body.subject, "Your Nexora code");
      assert.equal(body.text, "Your code is 123456");
      assert.equal(body.html, undefined);
    }
  );
});

test("sendEmail forwards an HTML body when provided", async () => {
  await withFetchStub(
    async () => new Response(OK_BODY, { status: 200 }),
    async (calls) => {
      await sendEmail({
        to: "visitor@gmail.com",
        subject: "s",
        text: "t",
        html: "<p>hi</p>",
      });
      const body = JSON.parse(calls[0].options.body);
      assert.equal(body.html, "<p>hi</p>");
    }
  );
});

test("a 2xx without an id is still reported as sent", async () => {
  await withFetchStub(
    async () => new Response("{}", { status: 200 }),
    async () => {
      const result = await sendEmail({ to: "a@gmail.com", subject: "s", text: "t" });
      assert.equal(result.ok, true);
      assert.equal(result.id, undefined);
    }
  );
});

// ---------------------------------------------------------------------------
// Failure modes — none of these may throw
// ---------------------------------------------------------------------------

test("401 from the provider is reported as auth_failed, not thrown", async () => {
  await withFetchStub(
    async () => new Response("bad key", { status: 401 }),
    async () => {
      let result;
      const lines = await captureConsole(async () => {
        result = await sendEmail({ to: "a@gmail.com", subject: "s", text: "t" });
      });
      assert.equal(result.ok, false);
      assert.equal(result.reason, "auth_failed");
      assert.equal(result.status, 401);
      assert.ok(lines.some((line) => line.includes("reason=auth_failed")));
    }
  );
});

test("422 from the provider is reported as invalid_request", async () => {
  await withFetchStub(
    async () => new Response("bad from", { status: 422 }),
    async () => {
      const lines = await captureConsole(async () => {
        const result = await sendEmail({ to: "a@gmail.com", subject: "s", text: "t" });
        assert.equal(result.reason, "invalid_request");
      });
      assert.ok(lines.some((line) => line.includes("reason=invalid_request")));
    }
  );
});

test("429 from the provider is distinguished from our own limiter", async () => {
  await withFetchStub(
    async () => new Response("slow down", { status: 429 }),
    async () => {
      const lines = await captureConsole(async () => {
        const result = await sendEmail({ to: "a@gmail.com", subject: "s", text: "t" });
        assert.equal(result.reason, "provider_rate_limited");
      });
      assert.ok(lines.length >= 1);
    }
  );
});

test("5xx from the provider is reported as provider_unavailable", async () => {
  await withFetchStub(
    async () => new Response("", { status: 503 }),
    async () => {
      const lines = await captureConsole(async () => {
        const result = await sendEmail({ to: "a@gmail.com", subject: "s", text: "t" });
        assert.equal(result.reason, "provider_unavailable");
      });
      assert.ok(lines.length >= 1);
    }
  );
});

test("a network failure is reported as network_error, not thrown", async () => {
  await withFetchStub(
    async () => {
      throw Object.assign(new Error("connect ECONNREFUSED"), {
        name: "TypeError",
      });
    },
    async () => {
      const lines = await captureConsole(async () => {
        const result = await sendEmail({ to: "a@gmail.com", subject: "s", text: "t" });
        assert.equal(result.ok, false);
        assert.equal(result.reason, "network_error");
      });
      assert.ok(lines.some((line) => line.includes("reason=network_error")));
    }
  );
});

test("a timeout is reported as timeout, distinctly from a network error", async () => {
  await withFetchStub(
    async () => {
      const error = new Error("The operation was aborted due to timeout");
      error.name = "TimeoutError";
      throw error;
    },
    async () => {
      const lines = await captureConsole(async () => {
        const result = await sendEmail({ to: "a@gmail.com", subject: "s", text: "t" });
        assert.equal(result.reason, "timeout");
      });
      assert.ok(lines.some((line) => line.includes("reason=timeout")));
    }
  );
});

test("a non-JSON 2xx body does not throw", async () => {
  await withFetchStub(
    async () => new Response("<html>ok</html>", { status: 200 }),
    async () => {
      const result = await sendEmail({ to: "a@gmail.com", subject: "s", text: "t" });
      assert.equal(result.ok, true);
      assert.equal(result.id, undefined);
    }
  );
});

test("an empty recipient is rejected without calling the provider", async () => {
  await withFetchStub(
    async () => new Response(OK_BODY, { status: 200 }),
    async (calls) => {
      const result = await sendEmail({ to: "", subject: "s", text: "t" });
      assert.equal(result.ok, false);
      assert.equal(result.reason, "invalid_request");
      assert.equal(calls.length, 0);
    }
  );
});

// ---------------------------------------------------------------------------
// Log hygiene — the important one
// ---------------------------------------------------------------------------

test("logs never contain the API key, the body, the code, or the full address", async () => {
  const secretCode = "482913";
  await withFetchStub(
    async () => new Response("bad key", { status: 401 }),
    async () => {
      const lines = await captureConsole(async () => {
        await sendEmail({
          to: "zhangsan@gmail.com",
          subject: `Your code ${secretCode}`,
          text: `Your verification code is ${secretCode}. It expires in 10 minutes.`,
        });
      });

      const joined = lines.join("\n");
      assert.ok(joined.length > 0, "a failure should be logged");
      assert.ok(!joined.includes(config.resendApiKey), "API key leaked into logs");
      assert.ok(!joined.includes("zhangsan@gmail.com"), "full address leaked");
      assert.ok(!joined.includes(secretCode), "verification code leaked");
      assert.ok(
        !joined.includes("verification code is"),
        "email body leaked into logs"
      );
    }
  );
});

test("a successful send logs a masked recipient and no provider body", async () => {
  await withFetchStub(
    async () => new Response(OK_BODY, { status: 200 }),
    async () => {
      const lines = await captureConsole(async () => {
        await sendEmail({
          to: "zhangsan@gmail.com",
          subject: "s",
          text: "t",
        });
      });
      const joined = lines.join("\n");
      assert.ok(joined.includes("z***@gmail.com"), "expected a masked address");
      assert.ok(!joined.includes("zhangsan@gmail.com"));
      // The provider's raw message id is an internal detail; only its presence
      // is logged.
      assert.ok(!joined.includes("01a24932-c430-74e2-a93b-b281ae1eafae"));
    }
  );
});

// ---------------------------------------------------------------------------
// Unconfigured transport
// ---------------------------------------------------------------------------

test("an unconfigured transport reports not_configured without network access", async () => {
  // Simulate a deployment with no mail credentials by mutating the config the
  // module reads. Restored immediately afterwards.
  const savedKey = config.resendApiKey;
  const savedFrom = config.resendFromEmail;
  config.resendApiKey = "";
  config.resendFromEmail = "";
  try {
    await withFetchStub(
      async () => new Response(OK_BODY, { status: 200 }),
      async (calls) => {
        const result = await sendEmail({ to: "a@gmail.com", subject: "s", text: "t" });
        assert.equal(result.ok, false);
        assert.equal(result.reason, "not_configured");
        assert.equal(calls.length, 0, "must not call the provider");
      }
    );
  } finally {
    config.resendApiKey = savedKey;
    config.resendFromEmail = savedFrom;
  }
});

test.after(() => {
  globalThis.fetch = originalFetch;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
