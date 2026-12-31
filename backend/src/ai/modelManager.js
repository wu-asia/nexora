/**
 * Model Manager (Phase 3).
 *
 * Resolves which models are eligible for scheduling from the coherent Gateway
 * snapshot: enabled model + enabled active provider + global AI switch.
 * Implements the explicit primary/fallback routing steps without scoring.
 */

import { AIError } from "./errors.js";
import { getGatewaySnapshot } from "./snapshot.js";

const DEFAULT_SETTINGS = Object.freeze({
  chat_enabled: false,
  auto_fallback_enabled: true,
  request_timeout_ms: 30000,
  max_output_tokens: 2048,
  daily_requests_per_user: 20,
  daily_tokens_per_user: 200000,
  daily_requests_global: 1000,
  default_context_length: 8192,
  default_model_id: null,
  fallback_model_id: null,
});

const BOOL_SETTINGS = new Set(["chat_enabled", "auto_fallback_enabled"]);

export function readSettings(snapshot = getGatewaySnapshot()) {
  const values = { ...DEFAULT_SETTINGS };
  for (const row of snapshot.settingsRows) {
    if (!(row.key in values)) continue;
    values[row.key] = BOOL_SETTINGS.has(row.key)
      ? row.value === "true" || row.value === "1"
      : row.value_type === "integer"
        ? Number.parseInt(row.value, 10)
        : row.value;
  }
  if (snapshot.policy) {
    values.default_model_id = snapshot.policy.primary_model_id;
    values.fallback_model_id = snapshot.policy.fallback_model_id;
  }
  return values;
}

export function findProviderRow(providerId, snapshot = getGatewaySnapshot()) {
  return snapshot.providers.find((p) => p.id === providerId) || null;
}

export function getEnrichedModel(modelId, snapshot = getGatewaySnapshot()) {
  const row = snapshot.models.find((m) => m.id === modelId);
  if (!row) return null;
  const provider = findProviderRow(row.provider_id, snapshot);
  return {
    ...row,
    enabled: Boolean(row.enabled),
    provider: provider
      ? {
          ...provider,
          enabled: Boolean(provider.enabled),
          activeSecret: snapshot.secretsByProvider.get(provider.id) || null,
        }
      : null,
  };
}

export function isModelSchedulable(model, settings) {
  if (!model || !model.enabled || !model.provider) return false;
  if (!model.provider.enabled || model.provider.status !== "active") return false;
  return Boolean(settings.chat_enabled);
}

/**
 * Explicit primary/fallback routing resolution (Gateway steps 1–6).
 * Returns an ordered candidate list of schedulable models plus resolved
 * settings. Disabled models and disabled providers never become candidates.
 */
export function resolveRouting(snapshot = getGatewaySnapshot()) {
  const settings = readSettings(snapshot);
  const primary = getEnrichedModel(settings.default_model_id, snapshot);
  const fallback = getEnrichedModel(settings.fallback_model_id, snapshot);

  const effectiveDefault = isModelSchedulable(primary, settings) ? primary : null;
  const effectiveFallback = isModelSchedulable(fallback, settings) ? fallback : null;
  const candidates = [];
  if (effectiveDefault) candidates.push(effectiveDefault);
  if (
    settings.auto_fallback_enabled &&
    effectiveFallback &&
    effectiveFallback.id !== effectiveDefault?.id
  ) {
    candidates.push(effectiveFallback);
  }

  return {
    settings,
    primary,
    fallback,
    effective_default_model_id: effectiveDefault?.id ?? null,
    effective_fallback_model_id: effectiveFallback?.id ?? null,
    used_fallback_as_default:
      effectiveDefault != null && effectiveDefault.id !== settings.default_model_id,
    scheduling_enabled: candidates.length > 0,
    candidates,
  };
}

/**
 * Validates user-supplied chat input before any provider call.
 * Only system / user / assistant messages are accepted in Phase 3.
 */
export function normalizeChatInput(input, routing) {
  const messages = input?.messages;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 100) {
    throw new AIError("AI_INVALID_REQUEST", {
      detail: "messages_length",
      userMessage: "Provide between 1 and 100 conversation messages.",
    });
  }
  const normalized = [];
  let estimatedChars = 0;
  for (const message of messages) {
    if (!message || typeof message !== "object") {
      throw new AIError("AI_INVALID_REQUEST", { detail: "invalid_message_shape" });
    }
    const role = message.role;
    if (!["system", "user", "assistant"].includes(role)) {
      throw new AIError("AI_INVALID_REQUEST", { detail: "unsupported_role" });
    }
    if (typeof message.content !== "string" || message.content.length === 0) {
      throw new AIError("AI_INVALID_REQUEST", { detail: "empty_message_content" });
    }
    if (message.content.length > 32000) {
      throw new AIError("AI_INVALID_REQUEST", { detail: "message_too_long" });
    }
    estimatedChars += message.content.length;
    normalized.push({ role, content: message.content });
  }

  const maxOutputTokens = input.max_output_tokens ?? input.maxOutputTokens;
  if (maxOutputTokens !== undefined && maxOutputTokens !== null) {
    if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > routing.settings.max_output_tokens) {
      throw new AIError("AI_INVALID_REQUEST", {
        detail: "max_output_tokens_out_of_range",
        userMessage: "The requested maximum output length is not allowed.",
      });
    }
  }

  // Conservative context guard: ~4 chars per token upper bound for mixed
  // CJK/ASCII text, plus the configured output budget.
  const contextBudget = routing.settings.default_context_length;
  const estimatedPromptTokens = Math.ceil(estimatedChars / 2);
  if (estimatedPromptTokens > contextBudget) {
    throw new AIError("AI_INVALID_REQUEST", {
      detail: "context_length_exceeded",
      userMessage: "The conversation is too long for the current context limit.",
    });
  }
  for (const candidate of routing.candidates) {
    if (candidate.context_window && estimatedPromptTokens > candidate.context_window) {
      throw new AIError("AI_INVALID_REQUEST", {
        detail: "model_context_length_exceeded",
      });
    }
  }

  return { messages: normalized, maxOutputTokens: maxOutputTokens ?? null };
}
