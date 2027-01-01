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
import { callUpstream } from "../providerManager.js";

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
});
