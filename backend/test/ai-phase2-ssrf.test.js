/**
 * Nexora AI Phase 2 — SSRF guard unit tests.
 *
 * Pure validation plus local mock upstream tests. No external network access.
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { validateProviderUrl, safeProviderFetch } from "../src/utils/aiUrlGuard.js";

const PUBLIC_OPTIONS = {
  allowedHosts: ["acm.njfu.edu.cn"],
  allowInsecure: false,
};

function resolvesTo(...addresses) {
  return async () => addresses.map((address, i) => ({ address, family: address.includes(":") ? 6 : 4 + i * 0 }));
}

test("HTTPS is mandatory outside the development opt-in", async () => {
  await assert.rejects(
    () =>
      validateProviderUrl("http://acm.njfu.edu.cn/aihub/api/v1", {
        ...PUBLIC_OPTIONS,
        resolveHost: resolvesTo("202.119.216.20"),
      }),
    { code: "ai_provider_url_blocked" }
  );

  const ok = await validateProviderUrl("https://acm.njfu.edu.cn/aihub/api/v1", {
    ...PUBLIC_OPTIONS,
    resolveHost: resolvesTo("202.119.216.20"),
  });
  assert.equal(ok.url, "https://acm.njfu.edu.cn/aihub/api/v1");
  assert.equal(ok.hostname, "acm.njfu.edu.cn");
  assert.equal(ok.address, "202.119.216.20");
});

test("blocks private, loopback, link-local, CGNAT, reserved and cloud metadata targets", async () => {
  const blockedIps = [
    "127.0.0.1", "10.0.0.5", "172.16.4.2", "192.168.1.1",
    "169.254.169.254", "100.100.100.200", "0.0.0.0", "224.0.0.1",
    "::1", "fc00::1", "fd00:ec2::254", "fe80::1", "::ffff:127.0.0.1",
    "::ffff:10.0.0.1", "2001:db8::1", "2002:0a00:0001::1", "64:ff9b::a9fe:a9fe",
  ];
  for (const address of blockedIps) {
    await assert.rejects(
      () =>
        validateProviderUrl("https://acm.njfu.edu.cn/aihub/api/v1", {
          ...PUBLIC_OPTIONS,
          resolveHost: resolvesTo(address),
        }),
      { code: "ai_provider_url_blocked" },
      `should block ${address}`
    );
  }

  // If ANY DNS answer is unsafe, the whole host is rejected.
  await assert.rejects(
    () =>
      validateProviderUrl("https://acm.njfu.edu.cn/aihub/api/v1", {
        ...PUBLIC_OPTIONS,
        resolveHost: resolvesTo("202.119.216.20", "169.254.169.254"),
      }),
    { code: "ai_provider_url_blocked" }
  );
});

test("blocks arbitrary hosts, credentials, query strings and non-standard production ports", async () => {
  const opts = { ...PUBLIC_OPTIONS, resolveHost: resolvesTo("8.8.8.8") };
  for (const url of [
    "https://evil.example.com/v1",
    "https://user:pass@acm.njfu.edu.cn/aihub/api/v1",
    "https://acm.njfu.edu.cn/aihub/api/v1?key=1",
    "https://acm.njfu.edu.cn:8443/aihub/api/v1",
    "https://metadata.google.internal/computeMetadata/v1/",
    "https://localhost/v1",
    "https://service.internal/v1",
    "file:///etc/passwd",
  ]) {
    await assert.rejects(() => validateProviderUrl(url, opts), { code: "ai_provider_url_blocked" }, url);
  }
});

test("development opt-in allows loopback only when explicitly allowlisted", async () => {
  await assert.rejects(
    () => validateProviderUrl("http://127.0.0.1:9999/v1", { allowedHosts: ["127.0.0.1"], allowInsecure: false }),
    { code: "ai_provider_url_blocked" }
  );
  const ok = await validateProviderUrl("http://127.0.0.1:9999/v1", {
    allowedHosts: ["127.0.0.1"],
    allowInsecure: true,
  });
  assert.equal(ok.url, "http://127.0.0.1:9999/v1");
  // A non-loopback private address is still blocked even with the opt-in.
  await assert.rejects(
    () =>
      validateProviderUrl("http://10.0.0.5/v1", {
        allowedHosts: ["10.0.0.5"],
        allowInsecure: true,
      }),
    { code: "ai_provider_url_blocked" }
  );
});

test("safeProviderFetch pins the vetted DNS answer and enforces redirect limits", async () => {
  let authOnFinalHop = null;
  let hostHeader = null;
  let redirects = 0;
  const upstream = http.createServer((req, res) => {
    hostHeader = req.headers.host;
    if (req.url === "/loop") {
      redirects += 1;
      res.writeHead(302, { Location: "/loop" });
      return res.end();
    }
    if (req.url === "/to-metadata") {
      res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
      return res.end();
    }
    if (req.url === "/cross-origin") {
      res.writeHead(302, { Location: `http://127.0.0.1:${upstream.address().port}/final` });
      return res.end();
    }
    authOnFinalHop = req.headers.authorization || null;
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = upstream.address().port;
  const opts = {
    allowedHosts: ["mock.upstream.test", "localhost", "127.0.0.1"],
    allowInsecure: true,
    resolveHost: async () => [{ address: "127.0.0.1", family: 4 }],
    headers: { Authorization: "Bearer test-secret" },
  };

  try {
    const ok = await safeProviderFetch(`http://mock.upstream.test:${port}/models`, opts);
    assert.equal(ok.status, 200);
    assert.equal(ok.ok, true);
    assert.equal(hostHeader, `mock.upstream.test:${port}`);
    assert.equal(authOnFinalHop, "Bearer test-secret");

    await assert.rejects(
      () => safeProviderFetch(`http://mock.upstream.test:${port}/loop`, opts),
      { code: "ai_provider_url_blocked" }
    );
    assert.ok(redirects >= 2, "redirect chain should have been attempted then blocked");

    await assert.rejects(
      () => safeProviderFetch(`http://mock.upstream.test:${port}/to-metadata`, opts),
      { code: "ai_provider_url_blocked" }
    );

    // Cross-origin redirect strips the Authorization header.
    const cross = await safeProviderFetch(`http://mock.upstream.test:${port}/cross-origin`, opts);
    assert.equal(cross.status, 200);
    assert.equal(authOnFinalHop, null);
  } finally {
    await new Promise((resolve) => upstream.close(resolve));
  }
});
