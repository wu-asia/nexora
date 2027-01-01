/**
 * Phase 16 — Test A2: single authorized real `stream:true` request to NJFU AIHub.
 * (Revision of Phase 15 Test A: connection now uses the production
 * aiUrlGuard-equivalent IPv4 preference — custom lookup pins ONE address so
 * Node 24 happy-eyeballs never abandons the ~280ms IPv4 connect.)
 *
 * Authorization scope: exactly ONE real POST /chat/completions with
 * stream=true, max_tokens=16, prompt "请只回复：OK", no stream_options, 90s
 * total timeout, no retry / fallback / second request — success OR failure.
 *
 * Execution model (unchanged from Test A): runs on LXI, opens the production
 * DB READ-ONLY, decrypts the AES-256-GCM provider key in memory only, injects
 * it into process.env of this process, never writes/prints it. Marker guard
 * lives in /workspace/tmp (persistent) instead of /tmp (session-scoped).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import dns from "node:dns";
import { DatabaseSync } from "node:sqlite";

const MARKER = "/workspace/tmp/nexora_sse_test_a2_executed";
const TOTAL_TIMEOUT_MS = 90_000;

const [dbPath, envPath] = process.argv.slice(2);
if (!dbPath || !envPath) {
  console.error("usage: node ai-sse-validate.mjs <dbPath> <envPath>");
  process.exit(2);
}

const record = {
  test: "phase16-sse-test-A2",
  started_at: new Date().toISOString(),
  connection_strategy: "production aiUrlGuard equivalent: dns all:true -> prefer IPv4 -> custom lookup pins ONE address (no happy-eyeballs abandon window); SNI/TLS verification/Host untouched",
  single_request_guard: "exactly one HTTP request; persistent marker-guarded",
  preflight: {},
  dns: null,
  connection: null,
  request: null,
  response: null,
  events: [],
  usage: null,
  content_assembled: null,
  reasoning_assembled: null,
  timing: null,
  outcome: null,
  error: null,
};

function fail(message) {
  record.error = message;
  record.outcome = record.outcome ?? "ERROR";
  record.finished_at = new Date().toISOString();
  console.log(JSON.stringify(record, null, 2));
  process.exit(1);
}
function note(msg) {
  console.error(`[testA2] ${msg}`);
}

// ---------------------------------------------------------------- preflight
if (fs.existsSync(MARKER)) {
  fail(`marker exists (${MARKER}) — Test A2 was already initiated; refusing to run again.`);
}

let env;
try {
  const text = fs.readFileSync(envPath, "utf8");
  env = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
} catch (e) {
  fail(`cannot read env file: ${e.message}`);
}

let db;
try {
  db = new DatabaseSync(dbPath, { readOnly: true });
} catch (e) {
  fail(`cannot open DB read-only: ${e.message}`);
}

const provider = db
  .prepare("SELECT id, name, display_name, base_url, protocol, status, enabled FROM ai_providers WHERE base_url LIKE '%njfu%' LIMIT 1")
  .get();
if (!provider) fail("no provider with njfu base_url found");
record.preflight.provider = {
  id: provider.id,
  name: provider.name,
  protocol: provider.protocol,
  status: provider.status,
  enabled: provider.enabled,
  base_url: provider.base_url,
};

const secret = db
  .prepare("SELECT secret_version, encryption_key_version, algorithm, ciphertext, iv, auth_tag, status FROM ai_provider_secrets WHERE provider_id = ? AND status = 'active' ORDER BY secret_version DESC LIMIT 1")
  .get(provider.id);
if (!secret) fail("no active secret for provider");
record.preflight.secret = {
  secret_version: secret.secret_version,
  key_version: secret.encryption_key_version,
  algorithm: secret.algorithm,
  status: secret.status,
};
record.preflight.db_open_mode = "read-only";

const baseUrl = String(provider.base_url).replace(/\/+$/, "");
if (!/^https:\/\/acm\.njfu\.edu\.cn\/aihub\/api\/v\d+$/.test(baseUrl)) {
  fail(`unexpected base_url: ${baseUrl}`);
}

function masterKey(version) {
  const name = version === 1 ? "AI_KEY_ENCRYPTION_SECRET" : `AI_KEY_ENCRYPTION_SECRET_V${version}`;
  const value = typeof env[name] === "string" ? env[name].trim() : "";
  if (value.length < 32) throw new Error(`master key ${name} missing/short`);
  return crypto.createHash("sha256").update(value, "utf8").digest();
}
function aadFor(version) {
  return Buffer.from(`nexora:ai-provider-key:aes-256-gcm:v${version}`, "utf8");
}

let apiKey;
try {
  if (secret.algorithm !== "aes-256-gcm") throw new Error("unexpected algorithm");
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    masterKey(secret.encryption_key_version),
    Buffer.from(secret.iv, "base64"),
  );
  decipher.setAAD(aadFor(secret.encryption_key_version));
  decipher.setAuthTag(Buffer.from(secret.auth_tag, "base64"));
  apiKey = Buffer.concat([
    decipher.update(Buffer.from(secret.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
} catch (e) {
  fail(`decryption failed (key never printed): ${e.message}`);
}
process.env.NJFU_API_KEY = apiKey;
apiKey = undefined;
record.preflight.decryption = "ok (in-memory only, never logged)";

// ------------------------------------------------------------- the ONE request
const requestId = `sse-validate-${crypto.randomUUID()}`;
const body = JSON.stringify({
  model: "deepseek-flash",
  messages: [{ role: "user", content: "请只回复：OK" }],
  stream: true,
  max_tokens: 16,
});

const url = new URL(`${baseUrl}/chat/completions`);
const host = url.hostname;
record.request = {
  method: "POST",
  url: url.toString(),
  request_id: requestId,
  headers: {
    Authorization: "Bearer ***",
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    "X-Request-Id": requestId,
  },
  body: JSON.parse(body),
};

// DNS resolve (all families, verbatim + ipv4first views) — evidence only.
try {
  const a4 = await dns.promises.resolve4(host).catch(() => []);
  const a6 = await dns.promises.resolve6(host).catch(() => []);
  const all = await dns.promises.lookup(host, { all: true, order: "ipv4first" }).catch(() => []);
  record.dns = { host, a4, aaaa: a6, lookup_all_ipv4first: all };
} catch (e) {
  record.dns = { host, error: e.code ?? e.message };
}
note("dns resolved");

// Production-equivalent pin: prefer the first IPv4; keep IPv6 only if the
// host has no A record (AAAA-only hosts must still work). SNI, TLS
// verification and the Host header are NOT touched — we only pin the
// address the socket connects to, exactly like aiUrlGuard.
const candidates = (record.dns?.lookup_all_ipv4first ?? []);
const pinned = candidates.find((c) => c.family === 4) ?? candidates[0];
if (!pinned) fail("no address resolved — cannot connect");
record.connection = {
  selected_address: pinned.address,
  selected_family: pinned.family,
  prefer_not_force_note: "IPv4 preferred; AAAA-only hosts would keep v6 (aiUrlGuard policy)",
};

const T0 = Date.now();
let ttfbMs = null;
let doneAtMs = null;
let sawFinishReason = null;
let timedOut = false;
let contentBuf = "";
let reasoningBuf = "";
let deltaCount = 0;
let firstDeltaMs = null;
let chunkCount = 0;
let sseBuffer = "";
const decoder = new TextDecoder("utf-8");

function handleSseBlock(block) {
  const dataLines = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    else if (line.startsWith(":")) record.events.push({ t_ms: Date.now() - T0, type: "comment", raw: line });
    else if (line.startsWith("event:")) record.events.push({ t_ms: Date.now() - T0, type: "named_event", name: line.slice(6).trim() });
  }
  if (dataLines.length === 0) return;
  const payload = dataLines.join("\n");
  if (payload === "[DONE]") {
    doneAtMs = Date.now() - T0;
    record.events.push({ t_ms: doneAtMs, type: "done_marker" });
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(payload);
  } catch {
    record.events.push({ t_ms: Date.now() - T0, type: "unparseable_data", preview: payload.slice(0, 200) });
    return;
  }
  if (parsed.error) {
    record.events.push({ t_ms: Date.now() - T0, type: "stream_error_event", error: parsed.error });
    return;
  }
  if (parsed.usage) {
    record.usage = { t_ms: Date.now() - T0, ...parsed.usage, carried_in_choices_empty: Array.isArray(parsed.choices) && parsed.choices.length === 0 };
  }
  const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : undefined;
  if (!choice) {
    record.events.push({ t_ms: Date.now() - T0, type: "choices_empty_chunk" });
    return;
  }
  const delta = choice.delta ?? {};
  const ev = { t_ms: Date.now() - T0, type: "chunk", finish_reason: choice.finish_reason ?? null };
  if (typeof delta.role === "string") ev.role = delta.role;
  if (typeof delta.content === "string" && delta.content.length > 0) {
    ev.content_delta = delta.content;
    contentBuf += delta.content;
    deltaCount += 1;
    if (firstDeltaMs === null) firstDeltaMs = Date.now() - T0;
  }
  if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) {
    ev.reasoning_delta = delta.reasoning_content;
    reasoningBuf += delta.reasoning_content;
  }
  if (choice.finish_reason) sawFinishReason = choice.finish_reason;
  record.events.push(ev);
}

// Custom lookup: hands the socket exactly ONE pinned address. With a single
// candidate, Node's autoSelectFamily has no second family to race and no
// 250ms per-family abandon window applies. Note: when autoSelectFamily is on,
// Node calls lookup with all:true and expects callback(err, [entries]).
const pinnedLookup = (hostname, opts, cb) => {
  const entry = { address: pinned.address, family: pinned.family };
  process.nextTick(() => {
    if (opts && opts.all) cb(null, [entry]);
    else cb(null, entry.address, entry.family);
  });
};

const reqOptions = {
  host: url.host,
  hostname: host, // preserved → TLS SNI + Host header intact
  path: url.pathname + url.search,
  method: "POST",
  lookup: pinnedLookup,
  headers: {
    Authorization: `Bearer ${process.env.NJFU_API_KEY}`,
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    "X-Request-Id": requestId,
  },
};

fs.writeFileSync(MARKER, `${new Date().toISOString()} test A2 initiated\n`);
note(`initiating the single authorized stream:true request (pinned ${pinned.address} family ${pinned.family})`);

const req = https.request(reqOptions, (res) => {
  ttfbMs = Date.now() - T0;
  record.response = {
    http_status: res.statusCode,
    content_type: res.headers["content-type"] ?? null,
    transfer_encoding: res.headers["transfer-encoding"] ?? null,
    connection: res.headers["connection"] ?? null,
    cache_control: res.headers["cache-control"] ?? null,
    server: res.headers["server"] ?? null,
    via: res.headers["via"] ?? null,
    x_accel_buffering: res.headers["x-accel-buffering"] ?? null,
    all_header_names: Object.keys(res.headers),
    ttfb_ms: ttfbMs,
  };
  note(`HTTP ${res.statusCode} ${res.headers["content-type"] ?? ""} ttfb=${ttfbMs}ms`);

  res.on("data", (chunk) => {
    chunkCount += 1;
    record.events.push({ t_ms: Date.now() - T0, type: "transport_chunk", bytes: chunk.length, index: chunkCount });
    sseBuffer += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = sseBuffer.search(/\r?\n\r?\n/)) !== -1) {
      const sepLen = sseBuffer.slice(idx).startsWith("\r\n\r\n") ? 4 : 2;
      const block = sseBuffer.slice(0, idx);
      sseBuffer = sseBuffer.slice(idx + sepLen);
      handleSseBlock(block);
    }
  });

  res.on("end", () => {
    sseBuffer += decoder.decode();
    if (sseBuffer.trim()) handleSseBlock(sseBuffer);
    const totalMs = Date.now() - T0;
    record.content_assembled = contentBuf;
    if (reasoningBuf) record.reasoning_assembled = reasoningBuf;
    record.timing = {
      ttfb_ms: ttfbMs,
      first_delta_ms: firstDeltaMs,
      done_ms: doneAtMs,
      end_ms: totalMs,
      total_ms: totalMs,
      transport_chunks: chunkCount,
      delta_content_events: deltaCount,
      finish_reason: sawFinishReason,
      done_marker_seen: doneAtMs !== null,
      timed_out: timedOut,
    };
    record.outcome = doneAtMs !== null && sawFinishReason
      ? "SSE_COMPLETE"
      : doneAtMs !== null
        ? "SSE_DONE_WITHOUT_FINISH_REASON"
        : "PREMATURE_CLOSE";
    record.finished_at = new Date().toISOString();
    note("response stream ended");
    console.log(JSON.stringify(record, null, 2));
    process.exit(0);
  });

  res.on("error", (e) => {
    record.error = `response stream error: ${e.message}`;
    record.timing = {
      ttfb_ms: ttfbMs, first_delta_ms: firstDeltaMs, done_ms: doneAtMs,
      transport_chunks: chunkCount, delta_content_events: deltaCount,
      finish_reason: sawFinishReason, done_marker_seen: doneAtMs !== null, timed_out: timedOut,
    };
    fail(record.error);
  });
});

req.on("socket", (socket) => {
  socket.on("connect", () => {
    record.connection.tcp_connect_ms = Date.now() - T0;
    note(`TCP connected to ${pinned.address} at ${record.connection.tcp_connect_ms}ms`);
  });
  socket.on("secureConnect", () => {
    record.connection.tls_handshake_ms = Date.now() - T0;
    record.connection.tls_protocol = socket.getProtocol?.() ?? null;
    note(`TLS established at ${record.connection.tls_handshake_ms}ms (${record.connection.tls_protocol})`);
  });
});

const totalTimer = setTimeout(() => {
  timedOut = true;
  req.destroy(new Error("total_timeout_90s"));
}, TOTAL_TIMEOUT_MS);

req.on("error", (e) => {
  clearTimeout(totalTimer);
  record.error = `request error: ${e.constructor.name} ${e.message}` + (e.errors ? ` errors=${JSON.stringify(e.errors.map((x) => ({ code: x.code, message: x.message })))}` : "");
  record.timing = {
    ttfb_ms: ttfbMs, first_delta_ms: firstDeltaMs, done_ms: doneAtMs,
    transport_chunks: chunkCount, delta_content_events: deltaCount,
    finish_reason: sawFinishReason, done_marker_seen: doneAtMs !== null, timed_out: timedOut,
  };
  fail(record.error);
});

req.setTimeout(TOTAL_TIMEOUT_MS, () => {
  timedOut = true;
  req.destroy(new Error("socket_idle_or_total_timeout_90s"));
});

req.write(body);
req.end();
