/**
 * Nexora AI Phase 12 — forced-IPv4 outbound tests.
 *
 * Production evidence (2026-12-31): the LXI host has no IPv6 route
 * (ENETUNREACH), while the dual-stack resolver can place AAAA records first;
 * the SSRF layer then pins the unreachable IPv6 address and every provider
 * call fails at connect. Phase 12 makes the provider outbound path prefer
 * IPv4 (prefer-not-force, AAAA-only hosts keep IPv6).
 *
 * Uses an isolated temporary SQLite database and local loopback mock
 * upstreams via the non-production AI_ALLOW_INSECURE_PROVIDER_HTTP opt-in.
 * No real external API call, no real API key, no production data.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import dnsPromises from "node:dns/promises";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase12-"));
process.env.DB_PATH = path.join(tmpDir, "ai.db");
process.env.IP_SALT = "phase12-ip-salt-value-long-enough";
process.env.FORM_SECRET = "phase12-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "r".repeat(64);
process.env.AI_PROVIDER_ALLOWED_HOSTS = "provider.test,127.0.0.1";
process.env.AI_ALLOW_INSECURE_PROVIDER_HTTP = "true";
process.env.AI_CONFIG_CACHE_TTL_MS = "30000";
process.env.AI_GATEWAY_MAX_RETRIES = "1";
process.env.AI_GATEWAY_TOTAL_TIMEOUT_MS = "8000";
process.env.AI_GATEWAY_CIRCUIT_FAILURE_THRESHOLD = "20";
process.env.AI_GATEWAY_CIRCUIT_COOLDOWN_MS = "1000";
process.env.LOG_LEVEL = "error";

const { getDb, closeDb } = await import("../src/database/index.js");
const repo = await import("../src/repositories/aiAdmin.js");
const { config } = await import("../src/config/index.js");
const { validateProviderUrl, safeProviderFetch } = await import("../src/utils/aiUrlGuard.js");
const { callUpstream, networkOptions } = await import("../src/ai/providerManager.js");
const { openAiCompatibleAdapter } = await import("../src/ai/adapters/openaiCompatible.js");
const { completeChat } = await import("../src/ai/gateway.js");
const { AIError, classifyTransportError } = await import("../src/ai/errors.js");
const { encryptApiKey } = await import("../src/utils/aiKeyEncryption.js");
const { resetCircuitBreakers } = await import("../src/ai/providerManager.js");
const { resetChatConcurrency } = await import("../src/ai/chatConcurrency.js");
const { invalidateAiConfigCache } = await import("../src/ai/configCache.js");

const db = getDb();
const SECRET = "sk-njfu-mock-SECRET-2222";
const MESSAGES = [
  { role: "system", content: "You are a concise assistant." },
  { role: "user", content: "Hello" },
];

// Fake AAAA answer used to prove the IPv4 path wins. 3fff::/20 is reserved
// for documentation and never routed, so a broken selection would fail
// loudly instead of silently reaching a real Internet host.
const FAKE_IPV6 = "3fff:ffff::1";

let ipv4Upstream;
let ipv4Url;
const ipv4Hits = [];

let ipv6Upstream;
let ipv6Url;
const ipv6Hits = [];

let closedPort = null;

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function completionBody(model) {
  return {
    id: "chatcmpl-mock",
    object: "chat.completion",
    model,
    choices: [
      { index: 0, message: { role: "assistant", content: `reply from ${model}` }, finish_reason: "stop" },
    ],
    usage: { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 },
  };
}

test.before(async () => {
  const makeServer = (host, hits) =>
    new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => {
          hits.push({
            url: req.url,
            method: req.method,
            remoteAddress: req.socket.remoteAddress,
            headers: { ...req.headers },
            body: Buffer.concat(chunks).toString("utf8"),
          });
          if (req.url === "/v1/models") {
            return sendJson(res, 200, { data: [{ id: "deepseek-flash" }] });
          }
          if (req.url === "/v1/chat/completions" && req.method === "POST") {
            let body = null;
            try {
              body = JSON.parse(chunks.length ? Buffer.concat(chunks).toString("utf8") : "{}");
            } catch {
              body = {};
            }
            return sendJson(res, 200, completionBody(body.model));
          }
          return sendJson(res, 404, { error: "not_found" });
        });
      });
      server.listen(0, host, () => resolve(server));
    });

  ipv4Upstream = await makeServer("127.0.0.1", ipv4Hits);
  ipv4Url = `http://provider.test:${ipv4Upstream.address().port}/v1`;
  ipv6Upstream = await makeServer("::1", ipv6Hits);
  ipv6Url = `http://provider.test:${ipv6Upstream.address().port}/v1`;

  // Reserve a port nobody listens on for deterministic ECONNREFUSED.
  const placeholder = http.createServer();
  await new Promise((resolve) => placeholder.listen(0, "127.0.0.1", resolve));
  closedPort = placeholder.address().port;
  await new Promise((resolve) => placeholder.close(resolve));

  db.prepare(
    `INSERT INTO users (email, password_hash, display_name, status)
     VALUES ('phase12-user@example.test', 'scrypt$test$hash', 'Phase12 User', 'active')`
  ).run();
});

test.after(async () => {
  closeDb();
  for (const server of [ipv4Upstream, ipv6Upstream]) {
    if (server) await new Promise((resolve) => server.close(resolve));
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// --- Fixtures ---------------------------------------------------------------

/** Installs a controllable fake DNS resolver for the default lookup path. */
function mockDns(answers) {
  return test.mock.method(dnsPromises, "lookup", async (_hostname, _options) => answers);
}

const insecureOpts = {
  allowedHosts: ["provider.test", "127.0.0.1"],
  allowInsecure: true,
  forceIpv4: true,
};

let seededProviderId = null;

function seedProvider(baseUrl) {
  if (seededProviderId) return seededProviderId;
  const provider = repo.insertProvider({
    name: "njfu-phase12",
    display_name: "NJFU Phase12",
    provider_type: "njfu-ai-hub",
    protocol: "openai-compatible",
    base_url: baseUrl,
    enabled: true,
    timeout_ms: 3000,
  });
  const encrypted = encryptApiKey(SECRET);
  repo.insertSecret({
    provider_id: provider.id,
    ciphertext: encrypted.ciphertext,
    iv: encrypted.iv,
    auth_tag: encrypted.authTag,
    algorithm: encrypted.algorithm,
    key_version: encrypted.keyVersion,
    key_hint: "***2222",
  });
  const model = repo.insertModel({
    provider_id: provider.id,
    model_id: "deepseek-flash",
    display_name: "DeepSeek Flash",
    enabled: true,
  });
  repo.upsertDefaultPolicy({
    primary_model_id: model.id,
    fallback_model_id: null,
    enabled: true,
    timeout_ms: 5000,
    max_retries: 1,
  });
  repo.upsertSetting({ key: "chat_enabled", value: true, value_type: "boolean" });
  invalidateAiConfigCache();
  seededProviderId = provider.id;
  return seededProviderId;
}

function fakePrepared(baseUrl) {
  return {
    provider: { id: 901, base_url: baseUrl, timeout_ms: 3000, protocol: "openai-compatible" },
    apiKey: SECRET,
    headers: { Authorization: `Bearer ${SECRET}` },
    networkOptions: { ...insecureOpts },
    timeoutMs: 3000,
  };
}

function clearTelemetry() {
  db.prepare("DELETE FROM ai_request_logs").run();
  db.prepare("DELETE FROM ai_usage_events").run();
  db.prepare("DELETE FROM ai_messages").run();
  db.prepare("DELETE FROM ai_conversations").run();
  db.prepare("DELETE FROM ai_chat_quota_reservations").run();
}

// --- Tests ------------------------------------------------------------------

test("01 config defaults to preferring IPv4 for provider outbound calls", () => {
  assert.equal(config.aiProviderForceIpv4, true);
  assert.deepEqual(networkOptions().forceIpv4, true);
});

test("02 URL validation selects only the IPv4 answer when both families resolve", async () => {
  const vetted = await validateProviderUrl(`http://provider.test:${ipv4Upstream.address().port}/v1`, {
    ...insecureOpts,
    resolveHost: async () => [
      { address: FAKE_IPV6, family: 6 },
      { address: "127.0.0.1", family: 4 },
    ],
  });
  assert.equal(vetted.address, "127.0.0.1");
  assert.equal(vetted.family, 4);
});

test("03 full outbound request reaches the IPv4 server despite an AAAA-first resolver", async () => {
  const restoreDns = mockDns([
    { address: FAKE_IPV6, family: 6 },
    { address: "127.0.0.1", family: 4 },
  ]);
  try {
    const before = ipv4Hits.length;
    const result = await safeProviderFetch(`${ipv4Url}/models`, insecureOpts);
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.match(result.body, /deepseek-flash/);
    assert.equal(ipv4Hits.length, before + 1, "exactly one new upstream hit");
    assert.match(ipv4Hits.at(-1).remoteAddress, /^127\.0\.0\.1/);
  } finally {
    restoreDns.mock.restore();
  }
});

test("04 unreachable IPv6 answer does not affect the IPv4 request", async () => {
  // Same as 03 but the AAAA answer comes first AND is unroutable; success
  // proves the IPv4 leg was chosen without any dual-stack fall-back attempt.
  const restoreDns = mockDns([
    { address: FAKE_IPV6, family: 6 },
    { address: "127.0.0.1", family: 4 },
  ]);
  try {
    const result = await safeProviderFetch(`${ipv4Url}/models`, {
      ...insecureOpts,
      method: "GET",
      headers: { Authorization: `Bearer test` },
    });
    assert.equal(result.ok, true);
    assert.ok(result.latencyMs >= 0);
  } finally {
    restoreDns.mock.restore();
  }
});

test("05 adapter chat completion over the IPv4 path keeps Idempotency-Key and payload unchanged", async () => {
  const restoreDns = mockDns([
    { address: FAKE_IPV6, family: 6 },
    { address: "127.0.0.1", family: 4 },
  ]);
  try {
    const before = ipv4Hits.length;
    const result = await openAiCompatibleAdapter.complete({
      prepared: fakePrepared(ipv4Url),
      model: { model_id: "deepseek-flash" },
      messages: MESSAGES,
      maxOutputTokens: 256,
      timeoutMs: 3000,
      requestId: "req-ipv4-idem-1",
    });
    assert.equal(result.content, "reply from deepseek-flash");
    assert.equal(result.http_status, 200);
    assert.equal(result.usage.total_tokens, 30);

    const hit = ipv4Hits.at(-1);
    assert.equal(ipv4Hits.length, before + 1);
    assert.match(hit.remoteAddress, /^127\.0\.0\.1/);
    assert.equal(hit.headers["idempotency-key"], "req-ipv4-idem-1");
    assert.equal(hit.headers["x-request-id"], "req-ipv4-idem-1");
    const sent = JSON.parse(hit.body);
    assert.equal(sent.model, "deepseek-flash");
    assert.deepEqual(
      sent.messages,
      MESSAGES.map((m) => ({ role: m.role, content: m.content }))
    );
  } finally {
    restoreDns.mock.restore();
  }
});

test("06 IPv4 connection failure is classified as a tcp transport error", async () => {
  const restoreDns = mockDns([{ address: "127.0.0.1", family: 4 }]);
  try {
    await assert.rejects(
      callUpstream(fakePrepared(`http://provider.test:${closedPort}/v1`), {
        path: "/chat/completions",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        timeoutMs: 3000,
      }),
      (error) => {
        assert.ok(error instanceof AIError);
        assert.equal(error.code, "AI_PROVIDER_UNAVAILABLE");
        assert.equal(error.retryable, true);
        assert.equal(error.ambiguous, true, "connect failure stays ambiguous");
        assert.equal(error.detail, "transport_failure:tcp_failure");
        return true;
      }
    );
  } finally {
    restoreDns.mock.restore();
  }
});

test("07 TLS certificate verification and SNI remain enabled on outbound requests", async (t) => {
  const original = https.request;
  const captured = [];
  const spy = t.mock.method(https, "request", (...args) => {
    captured.push(args[1]);
    return original(...args);
  });
  try {
    const restoreDns = mockDns([{ address: "127.0.0.1", family: 4 }]);
    try {
      await assert.rejects(
        // No HTTPS server is listening on the closed port; the point is to
        // observe the options the transport was created with, not to succeed.
        safeProviderFetch(`https://provider.test:${closedPort}/v1/models`, insecureOpts)
      );
    } finally {
      restoreDns.mock.restore();
    }
    assert.ok(spy.mock.calls.length >= 1, "https.request must be used for https targets");
    for (const options of captured) {
      assert.equal(options.rejectUnauthorized, true, "certificate verification must stay on");
      assert.equal(options.servername, "provider.test", "SNI must keep the hostname");
      assert.equal(typeof options.lookup, "function", "DNS pinning must stay in place");
    }
  } finally {
    spy.mock.restore();
  }
});

test("08 AbortSignal cancels an in-flight provider request", async () => {
  const slowServer = http.createServer(() => {
    /* respond only when destroyed */
  });
  await new Promise((resolve) => slowServer.listen(0, "127.0.0.1", resolve));
  try {
    const controller = new AbortController();
    const started = Date.now();
    // Abort while the request is still in flight.
    setTimeout(() => controller.abort(), 150);
    await assert.rejects(
      safeProviderFetch(`http://127.0.0.1:${slowServer.address().port}/v1/models`, {
        ...insecureOpts,
        allowedHosts: [...insecureOpts.allowedHosts, "127.0.0.1"],
        signal: controller.signal,
        timeoutMs: 5000,
      }),
      (error) => {
        assert.equal(error.code, "ai_provider_timeout");
        return true;
      }
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 3000, `abort must be prompt, got ${elapsed}ms`);
  } finally {
    await new Promise((resolve) => slowServer.close(resolve));
  }
});

test("09 pre-aborted signal rejects immediately without opening a socket", async () => {
  const restoreDns = mockDns([{ address: "127.0.0.1", family: 4 }]);
  const controller = new AbortController();
  controller.abort();
  const started = Date.now();
  try {
    await assert.rejects(
      safeProviderFetch(`${ipv4Url}/models`, {
        ...insecureOpts,
        signal: controller.signal,
        timeoutMs: 5000,
      }),
      (error) => error.code === "ai_provider_timeout"
    );
    assert.ok(Date.now() - started < 200);
  } finally {
    restoreDns.mock.restore();
  }
});

test("10 connect/read timeout still fires without a signal", async () => {
  const slowServer = http.createServer((_req, res) => {
    setTimeout(() => {
      if (!res.destroyed) sendJson(res, 200, { data: [] });
    }, 3000);
  });
  await new Promise((resolve) => slowServer.listen(0, "127.0.0.1", resolve));
  try {
    const started = Date.now();
    await assert.rejects(
      safeProviderFetch(`http://127.0.0.1:${slowServer.address().port}/v1/models`, {
        ...insecureOpts,
        timeoutMs: 500,
      }),
      (error) => error.code === "ai_provider_timeout"
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 500 && elapsed < 2500, `timeout must fire near 500ms, got ${elapsed}ms`);
  } finally {
    await new Promise((resolve) => slowServer.close(resolve));
  }
});

test("11 connection-refused chat failure records real latency in the request log", async () => {
  // Literal-IP base URL: no DNS involvement, deterministic ECONNREFUSED.
  seedProvider(`http://127.0.0.1:${closedPort}/v1`);
  resetCircuitBreakers();
  resetChatConcurrency();
  clearTelemetry();

  await assert.rejects(
    completeChat({
      userId: 1,
      messages: MESSAGES,
      max_output_tokens: 256,
      requestId: "req-ipv4-refused",
    }),
    (error) => {
      assert.ok(error instanceof AIError);
      assert.equal(error.code, "AI_PROVIDER_UNAVAILABLE");
      assert.equal(error.detail, "transport_failure:tcp_failure");
      return true;
    }
  );

  const log = db.prepare("SELECT * FROM ai_request_logs WHERE request_id = 'req-ipv4-refused'").get();
  assert.ok(log, "request log must exist");
  assert.equal(log.status, "failed");
  assert.equal(log.error_code, "AI_PROVIDER_UNAVAILABLE");
  assert.equal(log.http_status, null);
  assert.equal(typeof log.latency_ms, "number", "failed attempt must record real latency");
  assert.ok(log.latency_ms >= 0);
  const usage = db.prepare("SELECT * FROM ai_usage_events WHERE request_id = 'req-ipv4-refused'").get();
  assert.equal(usage.event_type, "error");
  assert.equal(usage.total_tokens, 0);
});

test("12 AAAA-only provider keeps working over IPv6 (other providers unaffected)", async () => {
  const restoreDns = mockDns([{ address: "::1", family: 6 }]);
  try {
    const before = ipv6Hits.length;
    const result = await safeProviderFetch(`${ipv6Url}/models`, insecureOpts);
    assert.equal(result.ok, true, "provider without any A record must still be reachable");
    assert.equal(ipv6Hits.length, before + 1);
    assert.equal(ipv6Hits.at(-1).remoteAddress, "::1");
  } finally {
    restoreDns.mock.restore();
  }
});

test("13 transport layer classification maps each socket failure family", async () => {
  const cases = [
    [{ code: "ENOTFOUND" }, "transport_failure:dns_failure"],
    [{ code: "EAI_AGAIN" }, "transport_failure:dns_failure"],
    [{ code: "ECONNREFUSED" }, "transport_failure:tcp_failure"],
    [{ code: "ENETUNREACH" }, "transport_failure:tcp_failure"],
    [{ code: "ERR_TLS_CERT_ALTNAME_INVALID" }, "transport_failure:tls_failure"],
    [{ code: "CERT_HAS_EXPIRED" }, "transport_failure:tls_failure"],
    [{ code: "ECONNRESET" }, "transport_failure:tcp_failure"],
    [{ code: null, message: "weird" }, "transport_failure:network_failure"],
  ];
  for (const [input, expectedDetail] of cases) {
    const aiError = classifyTransportError(input);
    assert.equal(aiError.detail, expectedDetail, `code ${input.code}`);
    assert.equal(aiError.code, "AI_PROVIDER_UNAVAILABLE");
    assert.equal(aiError.ambiguous, true);
  }
});
