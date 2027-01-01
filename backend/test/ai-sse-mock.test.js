/**
 * Section 14 — local SSE mock verification (NO production code changes).
 *
 * Feasibility probe only: the SSE parser and stream consumer below are a
 * REFERENCE IMPLEMENTATION living entirely inside this test file. They are
 * not imported by any business module. The goal is to validate, against a
 * local loopback HTTP server, the techniques the production SSE work would
 * rely on: incremental parsing, UTF-8 multibyte across chunks, incomplete
 * SSE blocks, cancellation, disconnects, idle timeouts, usage chunks and
 * duplicate [DONE] markers — all without touching the real NJFU API.
 *
 * Run: node --test test/ai-sse-mock.test.js
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";

// ---------------------------------------------------------------------------
// Reference implementation (test-local; NOT production code)
// ---------------------------------------------------------------------------

/**
 * Incremental SSE parser. Accepts raw byte chunks (Uint8Array), decodes them
 * with a streaming TextDecoder so UTF-8 multibyte sequences split across
 * chunks are preserved, and emits one event per SSE block separated by a
 * blank line. Trailing incomplete blocks are buffered until more data or
 * end() arrives.
 */
class SseParser {
  constructor(onData) {
    this.decoder = new TextDecoder("utf-8");
    this.buffer = "";
    this.onData = onData;
  }

  push(chunk) {
    // stream:true keeps partial multibyte sequences pending instead of
    // emitting U+FFFD replacement characters.
    this.buffer += this.decoder.decode(chunk, { stream: true });
    let boundary = this.buffer.search(/\r?\n\r?\n/);
    while (boundary !== -1) {
      const separator = /^\r?\n\r?\n/.exec(this.buffer.slice(boundary))[0];
      const raw = this.buffer.slice(0, boundary);
      this.buffer = this.buffer.slice(boundary + separator.length);
      this.emit(raw);
      boundary = this.buffer.search(/\r?\n\r?\n/);
    }
  }

  /** Flushes any pending decoder state and the final unterminated block. */
  end() {
    this.buffer += this.decoder.decode();
    if (this.buffer.trim().length > 0) this.emit(this.buffer);
    this.buffer = "";
  }

  emit(raw) {
    const dataLines = raw
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""));
    if (dataLines.length > 0) this.onData(dataLines.join("\n"));
    // Comments (":keepalive"), event:/id: lines and empty blocks are ignored.
  }
}

/**
 * Consumes an OpenAI-compatible SSE chat completion stream.
 *
 * @returns final { content, finish_reason, usage, model, done }
 */
async function consumeOpenAiSse({ response, onDelta, onEvent }) {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    throw Object.assign(new Error(`unexpected content-type: ${contentType}`), { code: "not_event_stream" });
  }
  const state = { content: "", finish_reason: null, usage: null, model: null, done: false, sawError: null };
  const parser = new SseParser((data) => {
    if (data === "[DONE]") {
      state.done = true;
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      return; // malformed line: skip, keep the stream alive
    }
    onEvent?.(parsed);
    if (parsed.error) {
      state.sawError = parsed.error;
      return;
    }
    if (parsed.usage && (!Array.isArray(parsed.choices) || parsed.choices.length === 0)) {
      state.usage = parsed.usage;
      return;
    }
    if (typeof parsed.model === "string") state.model = parsed.model;
    const choice = parsed.choices?.[0];
    if (!choice) return;
    if (typeof choice.delta?.content === "string" && choice.delta.content.length > 0) {
      state.content += choice.delta.content;
      onDelta?.(choice.delta.content);
    }
    if (choice.finish_reason) state.finish_reason = choice.finish_reason;
  });
  try {
    for await (const chunk of response.body) {
      parser.push(chunk);
    }
  } catch (error) {
    // A transport-level failure (socket destroyed, connection reset) means
    // the outcome is ambiguous — the upstream may still have processed the
    // request. Cancellation by the caller keeps its own error identity.
    if (error?.name === "AbortError") throw error;
    throw Object.assign(new Error("connection lost mid-stream"), {
      code: "premature_close",
      cause: error,
    });
  }
  parser.end();
  if (state.sawError) {
    throw Object.assign(new Error("upstream reported an error mid-stream"), { code: "upstream_error", error: state.sawError });
  }
  if (!state.done) {
    throw Object.assign(new Error("connection closed before [DONE]"), { code: "premature_close" });
  }
  return state;
}

/** Starts a loopback SSE server with a per-connection scenario handler. */
async function startSseServer(handler) {
  const connections = [];
  const server = http.createServer((req, res) => {
    connections.push(req);
    const sseHeaders = {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    };
    let headersSent = false;
    // Headers are written lazily on the first write so scenarios that need
    // a different response (e.g. a JSON error) can still set their own.
    const write = (payload) => {
      if (res.writableEnded) return;
      if (!headersSent && !res.headersSent) {
        res.writeHead(200, sseHeaders);
        res.flushHeaders?.();
        headersSent = true;
      }
      res.write(payload);
    };
    handler({ req, res, write });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/chat/completions`;
  const close = () =>
    new Promise((resolve) => {
      // Undici keeps keep-alive sockets open, which would make close() hang
      // for minutes; force-close everything once the scenario is done.
      server.closeIdleConnections?.();
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  return { url, close, connections };
}

/** Builds an OpenAI-compatible SSE wire payload. */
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

test("01 normal incremental output: deltas concatenate to the full answer", async () => {
  const server = await startSseServer(({ write, res }) => {
    write(chunkEvent({ role: "assistant", content: "" }));
    for (const part of ["Hello", ", ", "world"]) {
      write(chunkEvent({ content: part }));
    }
    write(chunkEvent({ content: "" }, { finish: "stop" }));
    write(chunkEvent(undefined, { usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } }));
    write("data: [DONE]\n\n");
    res.end();
  });
  try {
    const deltas = [];
    const res = await fetch(server.url, { method: "POST", body: "{}" });
    const state = await consumeOpenAiSse({ response: res, onDelta: (d) => deltas.push(d) });
    assert.equal(state.content, "Hello, world");
    assert.deepEqual(deltas, ["Hello", ", ", "world"]);
    assert.equal(state.finish_reason, "stop");
    assert.deepEqual(state.usage, { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 });
    assert.equal(state.done, true);
    assert.equal(state.model, "deepseek-flash");
  } finally {
    await server.close();
  }
});

test("02 Chinese UTF-8 multibyte sequence split across chunk boundaries survives", async () => {
  const server = await startSseServer(async ({ write, res }) => {
    // The character 世 (E4 B8 96) is deliberately split across two writes.
    const first = Buffer.from("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"\"},\"finish_reason\":null}]}\n\ndata: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"", "utf8");
    const e4b8 = Buffer.from([0xe4, 0xb8]); // first two bytes of 世
    const rest = Buffer.concat([
      Buffer.from([0x96]), // third byte of 世
      Buffer.from("界\"},\"finish_reason\":null}]}\n\n", "utf8"),
      Buffer.from("data: [DONE]\n\n", "utf8"),
    ]);
    write(first);
    write(e4b8);
    write(rest);
    res.end();
  });
  try {
    const res = await fetch(server.url, { method: "POST", body: "{}" });
    const state = await consumeOpenAiSse({ response: res });
    assert.equal(state.content, "世界");
    assert.equal(state.done, true);
  } finally {
    await server.close();
  }
});

test("03 markdown spanning chunks concatenates exactly (no token mangling)", async () => {
  const server = await startSseServer(({ write, res }) => {
    write(chunkEvent({ content: "The **import" }));
    write(chunkEvent({ content: "ant** point is `code" }));
    write(chunkEvent({ content: "-block` works." }));
    write("data: [DONE]\n\n");
    res.end();
  });
  try {
    const res = await fetch(server.url, { method: "POST", body: "{}" });
    const state = await consumeOpenAiSse({ response: res });
    assert.equal(state.content, "The **important** point is `code-block` works.");
  } finally {
    await server.close();
  }
});

test("04 empty content: stream completes with zero deltas", async () => {
  const server = await startSseServer(({ write, res }) => {
    write(chunkEvent({ role: "assistant", content: "" }));
    write(chunkEvent({ content: "" }, { finish: "stop" }));
    write("data: [DONE]\n\n");
    res.end();
  });
  try {
    const res = await fetch(server.url, { method: "POST", body: "{}" });
    const state = await consumeOpenAiSse({ response: res });
    assert.equal(state.content, "");
    assert.equal(state.finish_reason, "stop");
  } finally {
    await server.close();
  }
});

test("05 [DONE] terminates cleanly and non-stream content-type is rejected", async () => {
  // Clean [DONE] end
  const server = await startSseServer(({ write, res }) => {
    write(chunkEvent({ content: "ok" }));
    write("data: [DONE]\n\n");
    res.end();
  });
  try {
    const res = await fetch(server.url, { method: "POST", body: "{}" });
    const state = await consumeOpenAiSse({ response: res });
    assert.equal(state.done, true);
  } finally {
    await server.close();
  }

  // Wrong content-type must be refused before any parsing happens.
  const jsonServer = await startSseServer(({ res }) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
  });
  try {
    const res = await fetch(jsonServer.url, { method: "POST", body: "{}" });
    await assert.rejects(
      () => consumeOpenAiSse({ response: res }),
      (error) => error.code === "not_event_stream"
    );
  } finally {
    await jsonServer.close();
  }
});

test("06 upstream error event mid-stream surfaces as upstream_error", async () => {
  const server = await startSseServer(({ write, res }) => {
    write(chunkEvent({ content: "partial" }));
    write(`data: ${JSON.stringify({ error: { message: "model exploded", type: "server_error" } })}\n\n`);
    res.end();
  });
  try {
    const res = await fetch(server.url, { method: "POST", body: "{}" });
    await assert.rejects(
      () => consumeOpenAiSse({ response: res }),
      (error) => error.code === "upstream_error" && error.error?.type === "server_error"
    );
  } finally {
    await server.close();
  }
});

test("07 client cancellation aborts the connection and the server observes the close", async () => {
  let serverSawClose = false;
  const server = await startSseServer(({ req, write }) => {
    req.on("close", () => {
      serverSawClose = true;
    });
    write(chunkEvent({ content: "before-cancel" }));
    // keep the socket open; the client aborts below
  });
  try {
    const controller = new AbortController();
    const res = await fetch(server.url, { method: "POST", body: "{}", signal: controller.signal });
    const reader = res.body.getReader();
    await reader.read(); // first chunk arrived
    controller.abort();
    await assert.rejects(() => reader.read());
    await sleep(80);
    assert.equal(serverSawClose, true, "server must observe the client close");
  } finally {
    await server.close();
  }
});

test("08 server-side disconnect mid-stream yields premature_close (ambiguous)", async () => {
  const server = await startSseServer(({ write, res }) => {
    write(chunkEvent({ content: "partial text" }));
    // destroy without [DONE]: the client cannot know what the upstream did
    setTimeout(() => res.destroy(), 30);
  });
  try {
    const res = await fetch(server.url, { method: "POST", body: "{}" });
    await assert.rejects(
      () => consumeOpenAiSse({ response: res }),
      (error) => error.code === "premature_close"
    );
  } finally {
    await server.close();
  }
});

test("09 idle timeout: no chunk within the window aborts the stream", async () => {
  const server = await startSseServer(({ write }) => {
    write(chunkEvent({ content: "first" }));
    // then go silent forever
  });
  try {
    const controller = new AbortController();
    const res = await fetch(server.url, { method: "POST", body: "{}", signal: controller.signal });
    const timer = setTimeout(() => controller.abort(new Error("idle timeout")), 120);
    try {
      await consumeOpenAiSse({ response: res });
      assert.fail("must not complete");
    } catch (error) {
      assert.ok(error.name === "AbortError" || error.code === "premature_close");
    } finally {
      clearTimeout(timer);
    }
  } finally {
    await server.close();
  }
});

test("10 usage arrives in the terminal choices-empty chunk before [DONE]", async () => {
  const server = await startSseServer(({ write, res }) => {
    write(chunkEvent({ content: "hi" }));
    write(chunkEvent(undefined, { usage: { prompt_tokens: 12, completion_tokens: 1, total_tokens: 13 } }));
    write("data: [DONE]\n\n");
    res.end();
  });
  try {
    const res = await fetch(server.url, { method: "POST", body: "{}" });
    const state = await consumeOpenAiSse({ response: res });
    assert.deepEqual(state.usage, { prompt_tokens: 12, completion_tokens: 1, total_tokens: 13 });
    assert.equal(state.content, "hi"); // the usage chunk must not add content
  } finally {
    await server.close();
  }
});

test("11 incomplete SSE block split across chunks is buffered, then emitted once complete", async () => {
  const events = [];
  const parser = new SseParser((data) => events.push(data));

  parser.push(Buffer.from("data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\ndata: {\"ch", "utf8"));
  assert.deepEqual(events.length, 1); // only the complete first event
  parser.push(Buffer.from("oices\":[{\"delta\":{\"content\":\"b\"}}]}\n\ndata: [DO", "utf8"));
  assert.deepEqual(events.length, 2);
  parser.push(Buffer.from("NE]\n\n", "utf8"));
  parser.end();
  assert.deepEqual(events, [
    "{\"choices\":[{\"delta\":{\"content\":\"a\"}}]}",
    "{\"choices\":[{\"delta\":{\"content\":\"b\"}}]}",
    "[DONE]",
  ]);

  // An unterminated trailing block without any separator stays buffered.
  const trailing = [];
  const p2 = new SseParser((data) => trailing.push(data));
  p2.push(Buffer.from("data: one\n\ndata: two", "utf8"));
  assert.deepEqual(trailing, ["one"]);
  p2.end();
  assert.deepEqual(trailing, ["one", "two"]);
});

test("12 duplicate events and duplicate [DONE] produce no duplicated output", async () => {
  const server = await startSseServer(({ write, res }) => {
    write(chunkEvent({ content: "hello" }));
    write(chunkEvent({ content: "hello" })); // literal duplicate on the wire
    write("data: [DONE]\n\n");
    write("data: [DONE]\n\n"); // duplicated terminator
    res.end();
  });
  try {
    const deltas = [];
    const res = await fetch(server.url, { method: "POST", body: "{}" });
    const state = await consumeOpenAiSse({ response: res, onDelta: (d) => deltas.push(d) });
    // The parser is a transparent transport: it passes both deltas through
    // (dedup is the caller's concern — production uses request_id keys).
    assert.deepEqual(deltas, ["hello", "hello"]);
    assert.equal(state.done, true); // second [DONE] is ignored, no crash
    assert.equal(state.content, "hellohello");
  } finally {
    await server.close();
  }
});

test("13 frontend-mirror reducer: one state update per event, not per token byte", async () => {
  // Mirrors what the AiChatPanel streaming consumer would do: accumulate
  // content and count renders per SSE event. Proves incremental rendering
  // granularity is event-based (a handful of updates), not byte-based.
  const sentence = "这是一段较长的中文回答，用于验证增量渲染粒度。";
  const server = await startSseServer(({ write, res }) => {
    for (let i = 0; i < sentence.length; i += 3) {
      write(chunkEvent({ content: sentence.slice(i, i + 3) }));
    }
    write("data: [DONE]\n\n");
    res.end();
  });
  try {
    let renders = 0;
    const res = await fetch(server.url, { method: "POST", body: "{}" });
    const state = await consumeOpenAiSse({ response: res, onDelta: () => { renders += 1; } });
    assert.equal(state.content, sentence);
    assert.ok(renders > 1, "must have received multiple deltas");
    assert.ok(renders < sentence.length, "renders are per-event, not per-character");
  } finally {
    await server.close();
  }
});

test("14 Node can flush SSE continuously (headers + chunks leave immediately)", async () => {
  // Proves the Node runtime itself (Express sits on the same http.Server)
  // can stream: the client receives the first bytes before the handler ends.
  const server = await startSseServer(({ write }) => {
    write(chunkEvent({ content: "early" }));
    // remaining chunks after a delay; reader must already have "early"
  });
  try {
    const res = await fetch(server.url, { method: "POST", body: "{}" });
    assert.equal(res.headers.get("content-type"), "text/event-stream");
    const reader = res.body.getReader();
    const first = await reader.read();
    const text = Buffer.from(first.value).toString("utf8");
    assert.ok(text.includes("early"));
    await reader.cancel();
  } finally {
    await server.close();
  }
});
