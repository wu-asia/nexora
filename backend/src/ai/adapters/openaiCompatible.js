/**
 * OpenAI-compatible NJFU Adapter (Phase 3).
 *
 * IMPORTANT — Phase 0 did NOT verify any public NJFU AI Hub API document, and
 * no real API call has been authorized. This adapter therefore uses a
 * conservative capability profile: only the parameters explicitly listed in
 * AI_OPENAI_ALLOWED_PARAMS are ever sent. It does NOT assume that every
 * standard OpenAI Chat Completions parameter (temperature, top_p, tools,
 * response_format, stream, n, stop, logprobs, ...) is supported by the host.
 *
 * Supported: chat completions, system/user/assistant messages, multi-turn
 * context, optional max output token cap, request timeout, unified error
 * classification, and token usage parsing.
 */

import { config } from "../../config/index.js";
import { AIError, classifyUpstreamResponse } from "../errors.js";
import { callUpstream, callUpstreamStream } from "../providerManager.js";
import { SseParser, readStreamBody } from "../sseParser.js";

const ALLOWED_ROLES = new Set(["system", "user", "assistant"]);

function parseUsage(raw) {
  if (!raw || typeof raw !== "object") {
    return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  }
  const pick = (...keys) => {
    for (const key of keys) {
      const value = raw[key];
      if (Number.isFinite(value) && value >= 0) return Math.floor(value);
    }
    return 0;
  };
  const promptTokens = pick("prompt_tokens", "input_tokens", "promptTokens", "inputTokens");
  const completionTokens = pick("completion_tokens", "output_tokens", "completionTokens", "outputTokens");
  const totalTokens = pick("total_tokens", "totalTokens") || promptTokens + completionTokens;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
  };
}

function extractContent(message) {
  if (typeof message?.content === "string") return message.content;
  if (Array.isArray(message?.content)) {
    const parts = message.content
      .filter((part) => part && (part.type === "text" || typeof part.text === "string"))
      .map((part) => (typeof part.text === "string" ? part.text : ""));
    return parts.length ? parts.join("") : null;
  }
  return null;
}

export const openAiCompatibleAdapter = Object.freeze({
  name: "openai-compatible",
  protocol: "openai-compatible",

  /** Builds the conservative request body allowed by configuration. */
  buildPayload({ model, messages, maxOutputTokens }) {
    const allowed = new Set(config.aiOpenAiAllowedParams);
    const payload = {};
    if (allowed.has("model")) payload.model = model.model_id;
    if (allowed.has("messages")) {
      payload.messages = messages.map((message) => {
        if (!ALLOWED_ROLES.has(message.role)) {
          throw new AIError("AI_INVALID_REQUEST", { detail: "unsupported_role" });
        }
        return { role: message.role, content: message.content };
      });
    }
    if (maxOutputTokens != null && allowed.has(config.aiOpenAiMaxOutputField)) {
      payload[config.aiOpenAiMaxOutputField] = maxOutputTokens;
    }
    if (Object.keys(payload).length === 0) {
      throw new AIError("AI_INTERNAL_ERROR", { detail: "empty_adapter_payload" });
    }
    return payload;
  },

  /** Executes one upstream Chat Completions call and normalizes its response. */
  async complete({ prepared, model, messages, maxOutputTokens, timeoutMs, requestId }) {
    const payload = this.buildPayload({ model, messages, maxOutputTokens });
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Request-Id": requestId,
    };
    if (config.aiOpenAiIdempotencyHeader) {
      headers[config.aiOpenAiIdempotencyHeader] = requestId;
    }
    const response = await callUpstream(prepared, {
      path: "/chat/completions",
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      timeoutMs,
    });

    if (response.status < 200 || response.status >= 300) {
      throw classifyUpstreamResponse({
        status: response.status,
        body: response.body,
        headers: response.headers,
      });
    }

    let parsed;
    try {
      parsed = JSON.parse(response.body);
    } catch {
      throw new AIError("AI_INTERNAL_ERROR", {
        detail: "invalid_json",
        httpStatusFromProvider: response.status,
      });
    }
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.choices)) {
      throw new AIError("AI_INTERNAL_ERROR", {
        detail: "invalid_response_format",
        httpStatusFromProvider: response.status,
      });
    }
    const first = parsed.choices[0];
    const content = extractContent(first?.message);
    if (typeof content !== "string") {
      throw new AIError("AI_INTERNAL_ERROR", {
        detail: "missing_message_content",
        httpStatusFromProvider: response.status,
      });
    }
    const usage = parseUsage(parsed.usage);
    return {
      content,
      finish_reason: first?.finish_reason ?? null,
      upstream_model: typeof parsed.model === "string" ? parsed.model : model.model_id,
      usage,
      http_status: response.status,
      latency_ms: response.latencyMs,
      connect_ms: response.connectMs ?? null,
      ttfb_ms: response.ttfbMs ?? null,
    };
  },

  /**
   * Streaming Chat Completions call (Phase 16).
   *
   * Gated on "stream" being present in AI_OPENAI_ALLOWED_PARAMS: the
   * whitelist is the explicit capability switch, not a passive filter.
   *
   * @param {object} hooks
   * @param {(text: string) => void} [hooks.onDelta]   every content increment
   * @param {(ms: number) => void} [hooks.onFirstDelta] ttfb of the first token
   * @param {AbortSignal} [hooks.signal]               caller-side cancellation
   * @returns {object} { content, finish_reason, usage, upstream_model,
   *   http_status, latency_ms, connect_ms, ttfb_ms, first_delta_ms, deltas }
   */
  async streamComplete({ prepared, model, messages, maxOutputTokens, timeoutMs, requestId, signal, onDelta = null, onFirstDelta = null }) {
    if (!config.aiOpenAiAllowedParams.includes("stream")) {
      throw new AIError("AI_INTERNAL_ERROR", {
        detail: "streaming_not_allowed_by_whitelist",
      });
    }
    const payload = this.buildPayload({ model, messages, maxOutputTokens });
    payload.stream = true;
    const headers = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "X-Request-Id": requestId,
    };
    if (config.aiOpenAiIdempotencyHeader) {
      headers[config.aiOpenAiIdempotencyHeader] = requestId;
    }
    const startedAt = Date.now();
    const upstream = await callUpstreamStream(prepared, {
      path: "/chat/completions",
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      timeoutMs,
      signal,
    });

    // Non-2xx: the error body is a small JSON document — buffer it and map
    // through the unified upstream taxonomy (401/429/5xx/...).
    if (upstream.status < 200 || upstream.status >= 300) {
      let body = "";
      try {
        body = await readStreamBody(upstream.stream);
      } catch {
        body = "";
      }
      throw classifyUpstreamResponse({
        status: upstream.status,
        body,
        headers: upstream.headers,
      });
    }

    const contentType = String(upstream.headers["content-type"] ?? "");

    // Graceful adaption: if the upstream ignored stream:true and answered
    // with a normal JSON completion, treat it as a one-delta stream instead
    // of failing the request (the generation did succeed).
    if (!contentType.includes("text/event-stream")) {
      let parsed;
      try {
        parsed = JSON.parse(await readStreamBody(upstream.stream));
      } catch {
        throw new AIError("AI_INTERNAL_ERROR", {
          detail: "upstream_not_streaming",
          httpStatusFromProvider: upstream.status,
        });
      }
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.choices)) {
        throw new AIError("AI_INTERNAL_ERROR", {
          detail: "invalid_response_format",
          httpStatusFromProvider: upstream.status,
        });
      }
      const content = extractContent(parsed.choices[0]?.message);
      if (typeof content !== "string") {
        throw new AIError("AI_INTERNAL_ERROR", {
          detail: "missing_message_content",
          httpStatusFromProvider: upstream.status,
        });
      }
      const totalMs = Date.now() - startedAt;
      onDelta?.(content);
      onFirstDelta?.(totalMs);
      return {
        content,
        finish_reason: parsed.choices[0]?.finish_reason ?? null,
        upstream_model: typeof parsed.model === "string" ? parsed.model : model.model_id,
        usage: parseUsage(parsed.usage),
        http_status: upstream.status,
        latency_ms: totalMs,
        connect_ms: upstream.connectMs ?? null,
        ttfb_ms: upstream.ttfbMs ?? null,
        first_delta_ms: totalMs,
        deltas: 1,
        streamed: false,
      };
    }

    // ---- Real SSE consumption -------------------------------------------
    const state = {
      content: "",
      reasoning: "",
      finish_reason: null,
      usage: null,
      done: false,
      sawError: null,
      upstreamModel: null,
      deltas: 0,
    };
    let firstDeltaMs = null;
    let idleTimer = null;
    let settled = false;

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
      if (parsed.error) {
        state.sawError = parsed.error;
        return;
      }
      // usage may ride a choices-empty chunk (spec) or a normal chunk (NJFU
      // default behaviour verified live on 2027-01-01).
      if (parsed.usage) {
        state.usage = parsed.usage;
      }
      if (typeof parsed.model === "string") state.upstreamModel = parsed.model;
      const choice = parsed.choices?.[0];
      if (!choice) return;
      const delta = choice.delta ?? {};
      // Reasoning models emit delta.reasoning_content before the answer.
      // It is captured for telemetry but must never mix into the content.
      if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) {
        state.reasoning += delta.reasoning_content;
      }
      if (typeof delta.content === "string" && delta.content.length > 0) {
        state.content += delta.content;
        state.deltas += 1;
        if (firstDeltaMs === null) {
          firstDeltaMs = Date.now() - startedAt;
          onFirstDelta?.(firstDeltaMs);
        }
        onDelta?.(delta.content);
      }
      if (choice.finish_reason) state.finish_reason = choice.finish_reason;
    });

    return await new Promise((resolve, reject) => {
      const stream = upstream.stream;
      const finishSettled = () => {
        clearTimeout(idleTimer);
        if (signal) signal.removeEventListener("abort", onAbort);
        settled = true;
      };
      const onAbort = () => {
        // Caller cancellation (client disconnect): destroy quietly; the
        // caller detects this via its own signal and handles the ledger.
        // Partial content already generated is attached so the Gateway can
        // record an auditable estimate instead of assuming zero consumption.
        finishSettled();
        stream.destroy();
        const aborted = new AIError("AI_INVALID_REQUEST", {
          detail: "client_cancelled",
          retryable: false,
        });
        aborted.partialContent = state.content;
        reject(aborted);
      };

      const armIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          stream.destroy(new AIError("AI_REQUEST_TIMEOUT", {
            retryable: true,
            ambiguous: true,
            detail: "stream_idle_timeout",
          }));
        }, config.aiStreamIdleTimeoutMs);
      };

      const rejectPrematureClose = (detail) => {
        const wrapped = new AIError("AI_PROVIDER_UNAVAILABLE", {
          retryable: true,
          ambiguous: true,
          detail,
        });
        wrapped.partialContent = state.content;
        reject(wrapped);
      };
      armIdle();

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }

      stream.on("data", (chunk) => {
        armIdle();
        parser.push(chunk);
      });
      stream.on("end", () => {
        if (settled) return;
        finishSettled();
        parser.end();
        if (state.sawError) {
          reject(new AIError("AI_PROVIDER_UNAVAILABLE", {
            retryable: false,
            detail: "upstream_stream_error",
            httpStatusFromProvider: upstream.status,
          }));
          return;
        }
        if (!state.done && state.finish_reason === null) {
          // No [DONE] and no finish_reason: the upstream may still have been
          // generating — ambiguous, and the caller may keep partial content.
          const error = new AIError("AI_PROVIDER_UNAVAILABLE", {
            retryable: true,
            ambiguous: true,
            detail: "stream_premature_close",
          });
          error.partialContent = state.content;
          reject(error);
          return;
        }
        resolve({
          content: state.content,
          reasoning_content: state.reasoning.length > 0 ? state.reasoning : null,
          finish_reason: state.finish_reason,
          upstream_model: state.upstreamModel ?? model.model_id,
          usage: parseUsage(state.usage),
          http_status: upstream.status,
          latency_ms: Date.now() - startedAt,
          connect_ms: upstream.connectMs ?? null,
          ttfb_ms: upstream.ttfbMs ?? null,
          first_delta_ms: firstDeltaMs,
          deltas: state.deltas,
          saw_done: state.done,
          streamed: true,
        });
      });
      stream.on("error", (error) => {
        if (settled) return;
        finishSettled();
        if (error instanceof AIError) {
          reject(error);
          return;
        }
        // Socket destroyed / reset mid-stream: ambiguous transport failure.
        rejectPrematureClose(`stream_premature_close:${error?.code ?? "unknown"}`);
      });
      // Some disconnect paths (RST-less teardown) emit close without any
      // error event — treat a close before "end" exactly like a reset.
      let ended = false;
      stream.on("end", () => {
        ended = true;
      });
      stream.on("close", () => {
        if (settled || ended) return;
        finishSettled();
        rejectPrematureClose("stream_premature_close:no_end");
      });
    });
  },
});
