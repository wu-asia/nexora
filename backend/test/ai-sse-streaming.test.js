/**
 * Phase 16 — full backend SSE integration tests.
 *
 * Covers the complete streaming chain against a local mock upstream:
 * service orchestration, gateway/routing stream channel, adapter SSE parsing,
 * ledger idempotency, terminal-state handling (complete / truncated /
 * ambiguous / cancelled), recovery status and non-streaming regression.
 * No real API, no real quota, isolated temp database.
 *
 * Run: node --test test/ai-sse-streaming.test.js
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-sse-stream-"));
process.env.DB_PATH = path.join(tmpDir, "ai.db");
process.env.IP_SALT = "sse-stream-ip-salt-value-long-enough";
process.env.FORM_SECRET = "sse-stream-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "s".repeat(64);
process.env.AI_PROVIDER_ALLOWED_HOSTS = "127.0.0.1";
process.env.AI_ALLOW_INSECURE_PROVIDER_HTTP = "true";
process.env.AI_CONFIG_CACHE_TTL_MS = "30000";
process.env.AI_GATEWAY_MAX_RETRIES = "0";
process.env.AI_GATEWAY_TOTAL_TIMEOUT_MS = "8000";
process.env.AI_GATEWAY_CIRCUIT_FAILURE_THRESHOLD = "20";
process.env.AI_GATEWAY_CIRCUIT_COOLDOWN_MS = "1000";
process.env.AI_CHAT_STREAM_ENABLED = "true";
process.env.AI_STREAM_IDLE_TIMEOUT_MS = "1000";
// Streaming is explicitly whitelisted (the capability switch).
process.env.AI_OPENAI_ALLOWED_PARAMS = "model,messages,max_tokens,stream";
process.env.LOG_LEVEL = "error";

const { getDb, closeDb } = await import("../src/database/index.js");
const repo = await import("../src/repositories/aiAdmin.js");
const aiChat = await import("../src/services/aiChat.js");
const adapterModule = await import("../src/ai/adapters/openaiCompatible.js");
const { encryptApiKey } = await import("../src/utils/aiKeyEncryption.js");
const { invalidateAiConfigCache } = await import("../src/ai/configCache.js");

const db = getDb();
const SECRET = "sk-njfu-mock-sse-4444";

/** OpenAI-compatible SSE wire chunk. */
function chunkEvent(delta, { finish = null, usage = null, model = "deepseek-flash" } = {}) {
  const body = {
    id: "chatcmpl-mock",
    object: "chat.completion.chunk",
    created: 1767225600,
    model,
    choices: delta === undefined ? [] : [{ index: 0, delta, finish_reason: finish }],
  };
  if (usage) body.usage = usage;
  return `data: ${JSON.stringify(body)}\n\n`;
}

let scenario = null;
let upstreamSawClose = false;
const upstream = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("close", () => {
    upstreamSawClose = true;
  });
  req.on("end", () => {
    if (req.url === "/v1/models") {
      return res.end(JSON.stringify({ data: [{ id: "deepseek-flash" }] }));
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    // Non-streaming requests always get the plain JSON completion.
    if (body.stream !== true) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({
        id: "chatcmpl-plain",
        object: "chat.completion",
        model: "deepseek-flash",
        choices: [{ index: 0, message: { role: "assistant", content: "plain reply" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }));
    }
    return scenario({ res, body });
  });
});

test.before(async () => {
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${upstream.address().port}/v1`;

  db.prepare(
    `INSERT INTO users (email, password_hash, display_name, status)
     VALUES ('sse-user@example.test', 'scrypt$test$hash', 'SSE User', 'active')`
  ).run();

  const provider = repo.insertProvider({
    name: "njfu-sse",
    display_name: "NJFU SSE",
    provider_type: "njfu-ai-hub",
    protocol: "openai-compatible",
    base_url: baseUrl,
    enabled: true,
    timeout_ms: 5000,
  });
  const encrypted = encryptApiKey(SECRET);
  repo.insertSecret({
    provider_id: provider.id,
    ciphertext: encrypted.ciphertext,
    iv: encrypted.iv,
    auth_tag: encrypted.authTag,
    algorithm: encrypted.algorithm,
    key_version: encrypted.keyVersion,
    key_hint: "***4444",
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
    timeout_ms: 7000,
    max_retries: 0,
  });
  repo.upsertSetting({ key: "chat_enabled", value: true, value_type: "boolean" });
  invalidateAiConfigCache();
});

test.after(async () => {
  closeDb();
  upstream.closeAllConnections?.();
  await new Promise((resolve) => upstream.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** Runs one streaming turn and returns the collected events plus the result. */
async function runStream(message, { signal } = {}) {
  const events = [];
  let result = null;
  let error = null;
  try {
    result = await aiChat.chatStream({
      user: { id: 1 },
      payload: { message },
      signal,
      onEvent: (event) => events.push(event),
    });
  } catch (e) {
    error = e;
  }
  return { events, result, error };
}

function rowsFor(requestId) {
  return {
    message: db
      .prepare("SELECT status, content, error_code FROM ai_messages WHERE request_id = ? AND role = 'assistant'")
      .get(requestId),
    reservation: db
      .prepare("SELECT status, release_reason FROM ai_chat_quota_reservations WHERE request_id = ?")
      .get(requestId),
    usageEvents: db
      .prepare("SELECT COUNT(*) AS n FROM ai_usage_events WHERE request_id = ?")
      .get(requestId).n,
    log: db
      .prepare("SELECT streaming, status, prompt_tokens, completion_tokens, total_tokens, latency_ms FROM ai_request_logs WHERE request_id = ?")
      .get(requestId),
  };
}

test("01 normal streaming turn: deltas stream live, ledger and persistence settle once", async () => {
  scenario = ({ res }) => {
    res.writeHead(200, { "content-type": "text/event-stream", "transfer-encoding": "chunked" });
    res.write(chunkEvent({ role: "assistant", content: "" }));
    res.write(chunkEvent({ content: "你好" }));
    res.write(chunkEvent({ content: "，世界" }));
    res.write(chunkEvent({ content: "" }, { finish: "stop" }));
    res.write(chunkEvent(undefined, { usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 } }));
    res.write("data: [DONE]\n\n");
    res.end();
  };
  const { events, result, error } = await runStream("Stream a greeting");
  assert.equal(error, null);
  assert.equal(result.ok, true);

  const types = events.map((e) => e.type);
  assert.equal(types[0], "message_start");
  assert.ok(types.includes("content_delta"));
  assert.ok(types.includes("first_delta"));
  assert.equal(types[types.length - 1], "message_complete");
  const deltas = events.filter((e) => e.type === "content_delta").map((e) => e.data.text);
  assert.deepEqual(deltas, ["你好", "，世界"]);
  const complete = events.find((e) => e.type === "message_complete");
  assert.equal(complete.data.truncated, false);
  assert.equal(complete.data.finish_reason, "stop");
  assert.deepEqual(complete.data.usage, { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 });
  assert.ok(complete.data.timing.total_ms > 0);
  assert.ok(complete.data.timing.first_delta_ms >= 0);

  const requestId = complete.data.request_id ?? events[0].data.request_id;
  const rows = rowsFor(requestId);
  assert.equal(rows.message.status, "completed");
  assert.equal(rows.message.content, "你好，世界");
  assert.equal(rows.reservation.status, "committed");
  assert.equal(rows.usageEvents, 1, "usage must be settled exactly once");
  assert.equal(rows.log.streaming, 1, "request log must be marked streaming");
  assert.equal(rows.log.status, "success");
  assert.equal(rows.log.total_tokens, 18);

  // Non-secret events only.
  const serialized = JSON.stringify(events);
  assert.ok(!serialized.includes(SECRET));
  assert.ok(!/sk-/.test(serialized));
});

test("02 Chinese UTF-8 multibyte split across transport chunks survives", async () => {
  scenario = ({ res }) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const head = Buffer.from(`data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{"content":"`, "utf8");
    const e4b8 = Buffer.from([0xe4, 0xb8]); // first two bytes of 世
    const rest = Buffer.concat([
      Buffer.from([0x96]), // third byte of 世
      Buffer.from("界\"},\"finish_reason\":null}]}\n\n", "utf8"),
      Buffer.from("data: [DONE]\n\n", "utf8"),
    ]);
    res.write(head);
    res.write(e4b8);
    res.write(rest);
    res.end();
  };
  const { events, error } = await runStream("Split a chinese char");
  assert.equal(error, null);
  const complete = events.find((e) => e.type === "message_complete");
  assert.ok(complete, "turn must complete");
  const rows = rowsFor(events[0].data.request_id);
  assert.equal(rows.message.content, "世界");
});

test("03 reasoning_content deltas never mix into the answer content", async () => {
  scenario = ({ res }) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(chunkEvent({ role: "assistant", content: "" }));
    res.write(chunkEvent({ reasoning_content: "We need answer only OK." }));
    res.write(chunkEvent({ content: "OK" }));
    res.write(chunkEvent({ content: "" }, { finish: "stop" }));
    res.write(chunkEvent(undefined, { usage: { prompt_tokens: 35, completion_tokens: 8, total_tokens: 43, completion_tokens_details: { reasoning_tokens: 6 } } }));
    res.write("data: [DONE]\n\n");
    res.end();
  };
  const { events, error } = await runStream("Reasoning test");
  assert.equal(error, null);
  const deltas = events.filter((e) => e.type === "content_delta").map((e) => e.data.text);
  assert.deepEqual(deltas, ["OK"], "reasoning must not appear as content deltas");
  const rows = rowsFor(events[0].data.request_id);
  assert.equal(rows.message.content, "OK");
  assert.equal(rows.log.total_tokens, 43);
});

test("04 upstream error event mid-stream: explicit failure, ledger stays consistent", async () => {
  scenario = ({ res }) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(chunkEvent({ content: "partial" }));
    res.write(`data: ${JSON.stringify({ error: { message: "model exploded", type: "server_error" } })}\n\n`);
    res.end();
  };
  const { events, error } = await runStream("Make upstream fail");
  assert.ok(error, "must surface an error");
  assert.equal(error.streamDetails?.code, "AI_PROVIDER_UNAVAILABLE");
  assert.equal(error.streamDetails?.ambiguous, false, "an explicit upstream error is not ambiguous");
  const rows = rowsFor(events[0]?.data.request_id);
  assert.equal(rows.message.status, "failed");
  assert.equal(rows.reservation.status, "failed");
});

test("05 premature close with partial content: truncated persistence + pending reservation", async () => {
  scenario = ({ res }) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(chunkEvent({ content: "partial text" }));
    setTimeout(() => res.destroy(), 40);
  };
  const { events, result, error } = await runStream("Drop mid-stream");
  assert.equal(error, null, "partial content must be delivered as a truncated completion");
  assert.equal(result.truncated, true);
  const complete = events.find((e) => e.type === "message_complete");
  assert.equal(complete.data.truncated, true);
  const rows = rowsFor(events[0].data.request_id);
  assert.equal(rows.message.status, "completed");
  assert.equal(rows.message.content, "partial text");
  assert.equal(rows.message.error_code, "AI_STREAM_TRUNCATED");
  assert.equal(rows.reservation.status, "reserved", "ambiguous outcome keeps the reservation unsettled for recovery");
});

test("06 premature close with zero content: failed message + pending reservation", async () => {
  scenario = ({ res }) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    setTimeout(() => res.destroy(), 40);
  };
  const { events, error } = await runStream("Drop before first delta");
  assert.ok(error, "must surface an error");
  assert.equal(error.streamDetails?.ambiguous, true);
  const rows = rowsFor(events[0]?.data.request_id);
  assert.equal(rows.message.status, "failed");
  assert.equal(rows.reservation.status, "reserved", "ambiguous: recovery sweep settles later");
});

test("07 idle timeout aborts the stream as an ambiguous timeout", async () => {
  scenario = ({ res }) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(chunkEvent({ content: "first" }));
    // then go silent forever; idle timeout (700ms) must end the attempt
  };
  const { error } = await runStream("Go silent");
  assert.ok(error, "idle timeout must surface as an error");
  assert.equal(error.streamDetails?.code, "AI_REQUEST_TIMEOUT");
  assert.equal(error.streamDetails?.ambiguous, true);
});

test("08 client cancellation: upstream observes the close, ledger released", async () => {
  scenario = ({ res }) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(chunkEvent({ content: "before-cancel" }));
    // keep the socket open; the client aborts after the first delta
  };
  const controller = new AbortController();
  let aborted = false;
  const { events, result, error } = await runStream("Cancel me", {
    signal: controller.signal,
  });
  void aborted; void upstreamSawClose;
  // Re-run with real cancellation: runStream does not abort mid-flight, so
  // drive the abort through the event hook manually here.
  const events2 = [];
  const controller2 = new AbortController();
  let outcome = null;
  let failure = null;
  try {
    outcome = await aiChat.chatStream({
      user: { id: 1 },
      payload: { message: "Cancel mid-stream" },
      signal: controller2.signal,
      onEvent: (event) => {
        events2.push(event);
        if (event.type === "content_delta" && !controller2.signal.aborted) {
          controller2.abort();
        }
      },
    });
  } catch (e) {
    failure = e;
  }
  void events; void result; void error; void controller; void aborted; void upstreamSawClose;

  assert.equal(failure, null, "cancellation must be a controlled outcome");
  assert.equal(outcome.cancelled, true);
  const cancelled = events2.find((e) => e.type === "cancelled");
  assert.ok(cancelled, "must emit the cancelled event");
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(upstreamSawClose, true, "the upstream must observe the client close");
  const rows = rowsFor(events2[0].data.request_id);
  assert.equal(rows.message.status, "cancelled");
  assert.equal(rows.message.error_code, "AI_CLIENT_CANCELLED");
  assert.equal(rows.reservation.status, "released");
  assert.equal(rows.reservation.release_reason, "client_cancelled");
});

test("09 non-2xx upstream response maps through the unified taxonomy", async () => {
  scenario = ({ res }) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "bad key", type: "auth" } }));
  };
  const { events, error } = await runStream("Bad auth");
  assert.ok(error);
  assert.equal(error.streamDetails?.code, "AI_PROVIDER_AUTH_ERROR");
  const rows = rowsFor(events[0]?.data.request_id);
  assert.equal(rows.message.status, "failed");
  assert.equal(rows.reservation.status, "failed");
});

test("10 upstream ignoring stream:true (plain JSON) adapts to a one-delta stream", async () => {
  scenario = ({ res }) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "chatcmpl-fallback",
      object: "chat.completion",
      model: "deepseek-flash",
      choices: [{ index: 0, message: { role: "assistant", content: "complete answer" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
    }));
  };
  const { events, error } = await runStream("No stream please");
  assert.equal(error, null);
  const deltas = events.filter((e) => e.type === "content_delta").map((e) => e.data.text);
  assert.deepEqual(deltas, ["complete answer"]);
  const rows = rowsFor(events[0].data.request_id);
  assert.equal(rows.message.status, "completed");
  assert.equal(rows.reservation.status, "committed");
});

test("11 recovery status endpoint logic across terminal states", async () => {
  // completed (from test 01's request)
  const doneRow = db
    .prepare("SELECT request_id FROM ai_messages WHERE status = 'completed' AND role = 'assistant' AND error_code IS NULL ORDER BY id ASC LIMIT 1")
    .get();
  const completed = aiChat.getChatRequestStatus({ userId: 1, requestId: doneRow.request_id });
  assert.equal(completed.state, "completed");

  // truncated (test 05) must NOT look like a clean completion
  const truncatedRow = db
    .prepare("SELECT request_id FROM ai_messages WHERE error_code = 'AI_STREAM_TRUNCATED' LIMIT 1")
    .get();
  const truncated = aiChat.getChatRequestStatus({ userId: 1, requestId: truncatedRow.request_id });
  assert.equal(truncated.state, "truncated");
  assert.equal(truncated.has_partial_content, true);

  // pending (tests 06/07: ambiguous failure kept the reservation unsettled)
  const pendingRow = db
    .prepare(
      `SELECT r.request_id FROM ai_chat_quota_reservations r
         JOIN ai_messages m ON m.request_id = r.request_id AND m.role = 'assistant'
        WHERE r.status = 'reserved' AND m.status = 'failed' LIMIT 1`
    )
    .get();
  const pending = aiChat.getChatRequestStatus({ userId: 1, requestId: pendingRow.request_id });
  assert.equal(pending.state, "pending");

  // unknown id
  const unknown = aiChat.getChatRequestStatus({ userId: 1, requestId: "00000000-0000-4000-8000-000000000000" });
  assert.equal(unknown.state, "unknown");

  // invalid id is rejected
  assert.throws(() => aiChat.getChatRequestStatus({ userId: 1, requestId: "../../etc" }));
});

test("12 non-streaming regression: chat() still works and is marked non-streaming", async () => {
  scenario = null; // the plain JSON branch handles stream !== true
  const result = await aiChat.chat({
    user: { id: 1 },
    payload: { message: "Plain mode check" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.data.content, "plain reply");
  const requestId = db
    .prepare("SELECT request_id FROM ai_request_logs WHERE streaming = 0 ORDER BY id DESC LIMIT 1")
    .get();
  assert.ok(requestId, "a non-streaming request log must exist");
});

test("13 duplicate [DONE] and duplicate usage chunks never double-settle the ledger", async () => {
  scenario = ({ res }) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(chunkEvent({ content: "hi" }));
    res.write(chunkEvent(undefined, { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }));
    res.write(chunkEvent(undefined, { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }));
    res.write("data: [DONE]\n\n");
    res.write("data: [DONE]\n\n");
    res.end();
  };
  const { events, error } = await runStream("Duplicate everything");
  assert.equal(error, null);
  const requestId = events[0].data.request_id;
  const rows = rowsFor(requestId);
  assert.equal(rows.message.content, "hi");
  assert.equal(rows.usageEvents, 1);
  assert.equal(rows.reservation.status, "committed");
});

test("14 markdown across chunks concatenates losslessly through the full chain", async () => {
  scenario = ({ res }) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(chunkEvent({ content: "The **import" }));
    res.write(chunkEvent({ content: "ant** point is `code" }));
    res.write(chunkEvent({ content: "-block` works." }));
    res.write(chunkEvent({ content: "" }, { finish: "stop" }));
    res.write("data: [DONE]\n\n");
    res.end();
  };
  const { events, error } = await runStream("Markdown please");
  assert.equal(error, null);
  const rows = rowsFor(events[0].data.request_id);
  assert.equal(rows.message.content, "The **important** point is `code-block` works.");
});
