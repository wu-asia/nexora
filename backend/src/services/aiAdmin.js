/**
 * AI Admin API service (Phase 2).
 *
 * Owner-only configuration of providers, encrypted API keys, models, routing
 * settings, telemetry and health. All values are read live from SQLite so a
 * settings change takes effect on the next request with no restart.
 *
 * Security invariants:
 *   - Provider Base URLs are constrained by an Owner-independent host
 *     allowlist and SSRF guard; request bodies never supply arbitrary hosts.
 *   - Plaintext API keys are encrypted with AES-256-GCM and only ever returned
 *     as a non-reversible masked hint (`***abcd`).
 *   - Disabled models and disabled providers never appear in schedulable
 *     routing resolution.
 */

import { AppError } from "../utils/errors.js";
import { config } from "../config/index.js";
import {
  encryptApiKey,
  decryptApiKey,
  maskApiKey,
  isAiKeyEncryptionConfigured,
} from "../utils/aiKeyEncryption.js";
import {
  validateProviderUrl,
  safeProviderFetch,
} from "../utils/aiUrlGuard.js";
import * as repo from "../repositories/aiAdmin.js";
import * as usersRepo from "../repositories/users.js";

/** Phase 2 supports NJFU AI Hub only; the list is intentionally extensible. */
export const PROVIDER_TYPES = Object.freeze(["njfu-ai-hub"]);
export const PROTOCOLS = Object.freeze(["openai-compatible", "anthropic-compatible"]);
/**
 * NJFU AI Hub first-phase model catalogue, sourced from the hub console
 * (user-confirmed 2026-12-31). `deepseek-flash` is the only officially
 * confirmed model; others must not be added without official evidence.
 */
export const NJFU_MODEL_IDS = Object.freeze(["deepseek-flash"]);
export const LOG_STATUSES = Object.freeze(["success", "failed", "timeout", "cancelled"]);
export const ERROR_CATEGORIES = Object.freeze([
  "none", "validation", "auth", "rate_limit", "timeout", "upstream", "network", "internal",
]);

const SETTINGS_SPEC = Object.freeze({
  default_model_id: { type: "integer", min: 0, max: 1_000_000_000, nullable: true },
  fallback_model_id: { type: "integer", min: 0, max: 1_000_000_000, nullable: true },
  auto_fallback_enabled: { type: "boolean" },
  request_timeout_ms: { type: "integer", min: 1000, max: 120000 },
  max_output_tokens: { type: "integer", min: 1, max: 32768 },
  chat_enabled: { type: "boolean" },
  daily_requests_per_user: { type: "integer", min: 1, max: 10000 },
  daily_tokens_per_user: { type: "integer", min: 1000, max: 10_000_000 },
  default_context_length: { type: "integer", min: 256, max: 1_000_000 },
});

const BOOL_SETTINGS = new Set(["chat_enabled", "auto_fallback_enabled"]);
const DEFAULT_SETTINGS = Object.freeze({
  chat_enabled: false,
  auto_fallback_enabled: true,
  request_timeout_ms: 30000,
  max_output_tokens: 2048,
  daily_requests_per_user: 20,
  daily_tokens_per_user: 200000,
  default_context_length: 8192,
  default_model_id: null,
  fallback_model_id: null,
});

function badRequest(code, message, fields) {
  return new AppError(code, { status: 400, message, fields });
}

function notFound(message) {
  return new AppError("not_found", { status: 404, message });
}

function conflict(code, message) {
  return new AppError(code, { status: 409, message });
}

function pick(body, snake, camel = snake) {
  if (body && Object.prototype.hasOwnProperty.call(body, snake)) return body[snake];
  if (body && Object.prototype.hasOwnProperty.call(body, camel)) return body[camel];
  return undefined;
}

function asBoolean(value, field, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    throw badRequest("validation_failed", "A boolean value is required.", {
      [field]: "Provide true or false.",
    });
  }
  return value;
}

function asInt(value, field, { min, max, fallback, nullable = false }) {
  if (value === undefined) return fallback;
  if (value === null && nullable) return null;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw badRequest("validation_failed", `Invalid ${field}.`, {
      [field]: `Provide an integer between ${min} and ${max}.`,
    });
  }
  return value;
}

function asText(value, field, { min = 1, max = 200, fallback = undefined, nullable = false } = {}) {
  if (value === undefined) return fallback;
  if (value === null && nullable) return null;
  if (typeof value !== "string") {
    throw badRequest("validation_failed", `Invalid ${field}.`, {
      [field]: "Provide a string.",
    });
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw badRequest("validation_failed", `Invalid ${field}.`, {
      [field]: `Must be ${min} to ${max} characters.`,
    });
  }
  return trimmed;
}

function asOptionalPositiveNumber(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1_000_000) {
    throw badRequest("validation_failed", `Invalid ${field}.`, {
      [field]: "Provide a non-negative number.",
    });
  }
  return value;
}

function asOptionalPositiveInt(value, field, max = 10_000_000) {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw badRequest("validation_failed", `Invalid ${field}.`, {
      [field]: `Provide a positive integer up to ${max}.`,
    });
  }
  return value;
}

function networkOptions() {
  return {
    allowedHosts: config.aiProviderAllowedHosts,
    allowInsecure: config.aiAllowInsecureProviderHttp,
    forceIpv4: config.aiProviderForceIpv4,
  };
}

function publicSecret(row) {
  if (!row) return null;
  return {
    configured: true,
    key_hint: row.key_hint ?? null,
    secret_version: row.secret_version,
    algorithm: row.algorithm,
    encryption_key_version: row.encryption_key_version,
    activated_at: row.activated_at,
    updated_at: row.updated_at,
  };
}

function publicProvider(row) {
  const secret = repo.activeSecretForProvider(row.id);
  return {
    id: row.id,
    name: row.name,
    display_name: row.display_name,
    provider_type: row.provider_type,
    base_url: row.base_url,
    protocol: row.protocol,
    enabled: Boolean(row.enabled),
    status: row.status,
    health_status: row.health_status,
    timeout_ms: row.timeout_ms,
    priority: row.priority,
    last_checked_at: row.last_checked_at,
    notes: row.notes,
    secret: publicSecret(secret),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function publicModel(row, defaultModelId = null, fallbackModelId = null) {
  return {
    id: row.id,
    provider_id: row.provider_id,
    provider_name: row.provider_name ?? null,
    model_id: row.model_id,
    display_name: row.display_name,
    enabled: Boolean(row.enabled),
    supports_streaming: Boolean(row.supports_streaming),
    context_window: row.context_window,
    max_output_tokens: row.max_output_tokens,
    input_price_per_million: row.input_price_per_million,
    output_price_per_million: row.output_price_per_million,
    priority: row.priority,
    last_verified_at: row.last_verified_at,
    notes: row.notes,
    is_default: row.id === defaultModelId,
    is_fallback: row.id === fallbackModelId,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function readSettingsMap() {
  const values = { ...DEFAULT_SETTINGS };
  for (const row of repo.getSettingsRows()) {
    if (!(row.key in values)) continue;
    values[row.key] = BOOL_SETTINGS.has(row.key)
      ? row.value === "true" || row.value === "1"
      : row.value_type === "integer"
        ? Number.parseInt(row.value, 10)
        : row.value;
  }
  const policy = repo.getDefaultPolicy();
  if (policy) {
    values.default_model_id = policy.primary_model_id;
    values.fallback_model_id = policy.fallback_model_id;
  }
  return values;
}

function isModelSchedulable(modelId) {
  if (modelId == null) return false;
  const model = repo.findModel(modelId);
  if (!model || !model.enabled) return false;
  const provider = repo.findProvider(model.provider_id);
  return Boolean(provider && provider.enabled && provider.status === "active");
}

/**
 * Single source of truth for scheduling eligibility. Disabled models,
 * disabled providers, and policies with chat_enabled=false never resolve to
 * an active model.
 */
export function resolveSchedulableRouting() {
  const settings = readSettingsMap();
  const primary =
    settings.auto_fallback_enabled === false
      ? settings.default_model_id
      : isModelSchedulable(settings.default_model_id)
        ? settings.default_model_id
        : isModelSchedulable(settings.fallback_model_id)
          ? settings.fallback_model_id
          : null;
  const fallback = isModelSchedulable(settings.fallback_model_id)
    ? settings.fallback_model_id
    : null;
  return {
    settings,
    effective_default_model_id: primary,
    effective_fallback_model_id: fallback,
    scheduling_enabled: Boolean(settings.chat_enabled && primary != null),
    used_fallback_as_default:
      primary != null && primary !== settings.default_model_id,
  };
}

// --- Providers -------------------------------------------------------------

export function listProviders() {
  return { ok: true, providers: repo.listProviders().map(publicProvider) };
}

export async function createProvider(body) {
  const name = asText(pick(body, "name"), "name", { min: 2, max: 64 });
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(name)) {
    throw badRequest("validation_failed", "Invalid provider name.", {
      name: "Use lowercase letters, digits and hyphens.",
    });
  }
  const display_name = asText(pick(body, "display_name", "displayName"), "display_name", {
    fallback: name,
  });
  const provider_type = pick(body, "provider_type", "providerType") ?? "njfu-ai-hub";
  if (!PROVIDER_TYPES.includes(provider_type)) {
    throw badRequest("provider_type_unsupported", "Unsupported provider type.", {
      provider_type: `Supported in Phase 2: ${PROVIDER_TYPES.join(", ")}`,
    });
  }
  const protocol = pick(body, "protocol");
  if (!PROTOCOLS.includes(protocol)) {
    throw badRequest("validation_failed", "Invalid provider protocol.", {
      protocol: `Use one of: ${PROTOCOLS.join(", ")}`,
    });
  }
  const base_url_raw = pick(body, "base_url", "baseUrl");
  const enabled = asBoolean(pick(body, "enabled"), "enabled", false);
  const timeout_ms = asInt(pick(body, "timeout_ms", "timeoutMs"), "timeout_ms", {
    min: 1000,
    max: 120000,
    fallback: 15000,
  });
  const notes = asText(pick(body, "notes"), "notes", { min: 0, max: 500, nullable: true, fallback: null });

  if (repo.findProviderByName(name)) throw conflict("provider_exists", "A provider with this name already exists.");

  // Validate the URL through the SSRF guard before any row is written.
  const vetted = await validateProviderUrl(base_url_raw, networkOptions());
  if (vetted.url.includes("?")) throw badRequest("validation_failed", "Base URL cannot contain a query string.", { base_url: "Remove query parameters." });

  try {
    const row = repo.insertProvider({
      name,
      display_name,
      provider_type,
      protocol,
      base_url: vetted.url,
      enabled,
      timeout_ms,
      notes,
    });
    return { ok: true, provider: publicProvider(row) };
  } catch (error) {
    if (typeof error?.code === "string" && error.code.startsWith("SQLITE_CONSTRAINT")) {
      throw conflict("provider_exists", "A provider with this name already exists.");
    }
    throw error;
  }
}

export async function updateProvider(id, body) {
  const existing = repo.findProvider(id);
  if (!existing) throw notFound("AI provider not found.");

  const patch = {};
  if (pick(body, "display_name", "displayName") !== undefined) {
    patch.display_name = asText(pick(body, "display_name", "displayName"), "display_name", { max: 120 });
  }
  if (pick(body, "provider_type", "providerType") !== undefined) {
    const value = pick(body, "provider_type", "providerType");
    if (!PROVIDER_TYPES.includes(value)) {
      throw badRequest("provider_type_unsupported", "Unsupported provider type.");
    }
    patch.provider_type = value;
  }
  if (pick(body, "protocol") !== undefined) {
    const value = pick(body, "protocol");
    if (!PROTOCOLS.includes(value)) throw badRequest("validation_failed", "Invalid provider protocol.");
    patch.protocol = value;
  }
  if (pick(body, "base_url", "baseUrl") !== undefined) {
    const vetted = await validateProviderUrl(pick(body, "base_url", "baseUrl"), networkOptions());
    if (vetted.url.includes("?")) throw badRequest("validation_failed", "Base URL cannot contain a query string.");
    patch.base_url = vetted.url;
  }
  if (pick(body, "timeout_ms", "timeoutMs") !== undefined) {
    patch.timeout_ms = asInt(pick(body, "timeout_ms", "timeoutMs"), "timeout_ms", {
      min: 1000,
      max: 120000,
    });
  }
  if (pick(body, "enabled") !== undefined) {
    patch.enabled = asBoolean(pick(body, "enabled"), "enabled") ? 1 : 0;
    patch.status = patch.enabled ? "active" : "inactive";
  }
  if (pick(body, "notes") !== undefined) {
    patch.notes = asText(pick(body, "notes"), "notes", { min: 0, max: 500, nullable: true });
  }
  patch.updated_at = undefined; // repository manages updated_at
  delete patch.updated_at;

  const row = repo.updateProvider(id, patch);
  return { ok: true, provider: publicProvider(row) };
}

export function deleteProvider(id) {
  const existing = repo.findProvider(id);
  if (!existing) throw notFound("AI provider not found.");
  if (
    existing.enabled === 1 ||
    repo.activeSecretForProvider(id) ||
    repo.countProviderModels(id) > 0
  ) {
    throw conflict(
      "provider_in_use",
      "This provider is in use. Disable it and remove its secret and models before deleting."
    );
  }
  return { ok: true, deleted: repo.deleteProvider(id) };
}

export function setProviderSecret(id, body) {
  const provider = repo.findProvider(id);
  if (!provider) throw notFound("AI provider not found.");
  const apiKey = asText(pick(body, "api_key", "apiKey"), "api_key", {
    min: 1,
    max: 4096,
  });
  if (!isAiKeyEncryptionConfigured()) {
    throw new AppError("ai_key_encryption_unavailable", {
      status: 500,
      message: "AI_KEY_ENCRYPTION_SECRET is not configured; refusing to store a credential.",
    });
  }
  const encrypted = encryptApiKey(apiKey);
  const row = repo.insertSecret({
    provider_id: id,
    ciphertext: encrypted.ciphertext,
    iv: encrypted.iv,
    auth_tag: encrypted.authTag,
    algorithm: encrypted.algorithm,
    key_version: encrypted.keyVersion,
    key_hint: maskApiKey(apiKey),
  });
  // Never echo apiKey or any ciphertext field.
  return { ok: true, secret: publicSecret(row) };
}

export function deleteProviderSecret(id) {
  const provider = repo.findProvider(id);
  if (!provider) throw notFound("AI provider not found.");
  const removed = repo.deleteActiveSecret(id);
  if (!removed) throw notFound("No active API key is configured for this provider.");
  return { ok: true, deleted: true, secret: { configured: false, key_hint: null } };
}

function providerCallHeaders(provider, apiKey) {
  return provider.protocol === "anthropic-compatible"
    ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
    : { Authorization: `Bearer ${apiKey}` };
}

function probeUrl(baseUrl) {
  return `${baseUrl.replace(/\/+$/, "")}/models`;
}

function classifyHttpStatus(status) {
  if (status >= 200 && status < 300) return "none";
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "upstream";
  return "validation";
}

function setProviderHealth(id, healthStatus) {
  repo.updateProvider(id, {
    health_status: healthStatus,
    last_checked_at: new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "").slice(0, 19),
  });
}

/** Owner-triggered connectivity check; never returns a plaintext key. */
export async function testProvider(id) {
  const provider = repo.findProvider(id);
  if (!provider) throw notFound("AI provider not found.");
  const secret = repo.activeSecretForProvider(id);
  if (!secret) throw conflict("missing_credential", "Configure an API key before testing this provider.");

  const apiKey = decryptApiKey(
    {
      ciphertext: secret.ciphertext,
      iv: secret.iv,
      authTag: secret.auth_tag,
      algorithm: secret.algorithm,
      keyVersion: secret.encryption_key_version,
    },
    { purpose: "provider-call" }
  );

  let result;
  try {
    result = await safeProviderFetch(probeUrl(provider.base_url), {
      ...networkOptions(),
      headers: providerCallHeaders(provider, apiKey),
      timeoutMs: Math.min(provider.timeout_ms, config.aiProviderHttpTimeoutMs),
    });
  } catch (error) {
    if (error?.isPublic && error.code === "ai_provider_url_blocked") throw error;
    const category = error?.code === "ai_provider_timeout" ? "timeout" : "network";
    setProviderHealth(id, "unhealthy");
    return {
      ok: true,
      reachable: false,
      http_status: 0,
      latency_ms: null,
      health_status: "unhealthy",
      error_code: error?.code ?? "ai_provider_unreachable",
      error_category: category,
    };
  }

  const health = result.ok
    ? "healthy"
    : [401, 403, 429].includes(result.status)
      ? "degraded"
      : "unhealthy";
  setProviderHealth(id, health);
  return {
    ok: true,
    reachable: result.ok,
    http_status: result.status,
    latency_ms: result.latencyMs,
    health_status: health,
    error_category: classifyHttpStatus(result.status),
  };
}

// --- Models ----------------------------------------------------------------

export function listModels(query = {}) {
  const providerId =
    query.provider_id !== undefined || query.providerId !== undefined
      ? asInt(Number(pick(query, "provider_id", "providerId")), "provider_id", {
          min: 1,
          max: 1_000_000_000,
        })
      : null;
  const { settings } = resolveSchedulableRouting();
  return {
    ok: true,
    models: repo.listModels({ providerId }).map((row) =>
      publicModel(row, settings.default_model_id, settings.fallback_model_id)
    ),
  };
}

export function createModel(body) {
  const provider_id = asInt(pick(body, "provider_id", "providerId"), "provider_id", {
    min: 1,
    max: 1_000_000_000,
  });
  const provider = repo.findProvider(provider_id);
  if (!provider) throw notFound("AI provider not found.");

  const model_id = asText(pick(body, "model_id", "modelId"), "model_id", { min: 1, max: 128 });
  if (!/^[A-Za-z0-9._:-]+$/.test(model_id)) {
    throw badRequest("validation_failed", "Invalid model identifier.", {
      model_id: "Use letters, digits, dots, underscores, colons or hyphens.",
    });
  }
  if (provider.provider_type === "njfu-ai-hub" && !NJFU_MODEL_IDS.includes(model_id)) {
    throw badRequest("model_not_supported", "Unsupported NJFU AI Hub model in Phase 2.", {
      model_id: `First-phase models: ${NJFU_MODEL_IDS.join(", ")}`,
    });
  }
  if (repo.findModelByProviderAndId(provider_id, model_id)) {
    throw conflict("model_exists", "This model is already registered for the provider.");
  }

  const row = repo.insertModel({
    provider_id,
    model_id,
    display_name: asText(pick(body, "display_name", "displayName"), "display_name", {
      fallback: model_id,
    }),
    enabled: asBoolean(pick(body, "enabled"), "enabled", false) ? 1 : 0,
    supports_streaming: asBoolean(pick(body, "supports_streaming", "supportsStreaming"), "supports_streaming", false) ? 1 : 0,
    context_window: asOptionalPositiveInt(pick(body, "context_window", "contextWindow"), "context_window"),
    max_output_tokens: asOptionalPositiveInt(pick(body, "max_output_tokens", "maxOutputTokens"), "max_output_tokens"),
    input_price_per_million: asOptionalPositiveNumber(pick(body, "input_price_per_million"), "input_price_per_million"),
    output_price_per_million: asOptionalPositiveNumber(pick(body, "output_price_per_million"), "output_price_per_million"),
    priority: asInt(pick(body, "priority"), "priority", { min: 0, max: 10000, fallback: 100 }),
    notes: asText(pick(body, "notes"), "notes", { min: 0, max: 500, nullable: true, fallback: null }),
  });
  const { settings } = resolveSchedulableRouting();
  return { ok: true, model: publicModel(row, settings.default_model_id, settings.fallback_model_id) };
}

export function updateModel(id, body) {
  const existing = repo.findModel(id);
  if (!existing) throw notFound("AI model not found.");
  if (pick(body, "provider_id", "providerId") !== undefined || pick(body, "model_id", "modelId") !== undefined) {
    throw badRequest("validation_failed", "A model's provider and upstream identifier cannot be changed.", {
      provider_id: "Immutable field.",
      model_id: "Immutable field.",
    });
  }
  const patch = {};
  if (pick(body, "display_name", "displayName") !== undefined) {
    patch.display_name = asText(pick(body, "display_name", "displayName"), "display_name", { max: 120 });
  }
  if (pick(body, "enabled") !== undefined) {
    patch.enabled = asBoolean(pick(body, "enabled"), "enabled") ? 1 : 0;
  }
  if (pick(body, "supports_streaming", "supportsStreaming") !== undefined) {
    patch.supports_streaming = asBoolean(pick(body, "supports_streaming", "supportsStreaming"), "supports_streaming") ? 1 : 0;
  }
  for (const [snake, camel] of [
    ["input_price_per_million", "inputPricePerMillion"],
    ["output_price_per_million", "outputPricePerMillion"],
  ]) {
    if (pick(body, snake, camel) !== undefined) {
      patch[snake] = asOptionalPositiveNumber(pick(body, snake, camel), snake);
    }
  }
  for (const [snake, camel] of [
    ["context_window", "contextWindow"],
    ["max_output_tokens", "maxOutputTokens"],
  ]) {
    if (pick(body, snake, camel) !== undefined) {
      patch[snake] = asOptionalPositiveInt(pick(body, snake, camel), snake);
    }
  }
  if (pick(body, "priority") !== undefined) {
    patch.priority = asInt(pick(body, "priority"), "priority", { min: 0, max: 10000 });
  }
  if (pick(body, "notes") !== undefined) {
    patch.notes = asText(pick(body, "notes"), "notes", { min: 0, max: 500, nullable: true });
  }
  const row = repo.updateModel(id, patch);
  const { settings } = resolveSchedulableRouting();
  return { ok: true, model: publicModel(row, settings.default_model_id, settings.fallback_model_id) };
}

export function deleteModel(id) {
  const existing = repo.findModel(id);
  if (!existing) throw notFound("AI model not found.");
  const settings = readSettingsMap();
  if (settings.default_model_id === id || settings.fallback_model_id === id) {
    throw conflict("model_in_use", "This model is selected as the default or fallback model.");
  }
  try {
    return { ok: true, deleted: repo.deleteModel(id) };
  } catch (error) {
    if (typeof error?.code === "string" && error.code.startsWith("SQLITE_CONSTRAINT")) {
      throw conflict("model_in_use", "This model is referenced by a routing policy.");
    }
    throw error;
  }
}

/** Lightweight model availability probe: checks upstream /models, no tokens consumed. */
export async function testModel(id) {
  const model = repo.findModel(id);
  if (!model) throw notFound("AI model not found.");
  if (!model.provider_enabled || model.provider_status !== "active") {
    throw conflict("provider_disabled", "Enable the provider before testing its models.");
  }
  const secret = repo.activeSecretForProvider(model.provider_id);
  if (!secret) throw conflict("missing_credential", "Configure an API key before testing this model.");

  const apiKey = decryptApiKey(
    {
      ciphertext: secret.ciphertext,
      iv: secret.iv,
      authTag: secret.auth_tag,
      algorithm: secret.algorithm,
      keyVersion: secret.encryption_key_version,
    },
    { purpose: "provider-call" }
  );

  let result;
  try {
    result = await safeProviderFetch(probeUrl(model.provider_base_url), {
      ...networkOptions(),
      headers: providerCallHeaders(
        { protocol: model.provider_protocol },
        apiKey
      ),
      timeoutMs: Math.min(model.provider_timeout_ms, config.aiProviderHttpTimeoutMs),
    });
  } catch (error) {
    if (error?.isPublic && error.code === "ai_provider_url_blocked") throw error;
    return {
      ok: true,
      reachable: false,
      model_available: false,
      http_status: 0,
      latency_ms: null,
      error_code: error?.code ?? "ai_provider_unreachable",
    };
  }

  let modelAvailable = false;
  if (result.ok) {
    try {
      const parsed = JSON.parse(result.body);
      const list = Array.isArray(parsed) ? parsed : parsed?.data ?? parsed?.models ?? [];
      modelAvailable = list.some(
        (entry) => entry?.id === model.model_id || entry?.name === model.model_id
      );
    } catch {
      modelAvailable = false;
    }
  }
  let lastVerifiedAt = model.last_verified_at;
  if (modelAvailable) {
    const ts = new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "").slice(0, 19);
    repo.updateModel(id, { last_verified_at: ts });
    lastVerifiedAt = ts;
  }
  return {
    ok: true,
    reachable: result.ok,
    model_available: modelAvailable,
    http_status: result.status,
    latency_ms: result.latencyMs,
    last_verified_at: lastVerifiedAt,
    error_category: classifyHttpStatus(result.status),
  };
}

// --- Settings --------------------------------------------------------------

export function getSettings() {
  const routing = resolveSchedulableRouting();
  return {
    ok: true,
    settings: routing.settings,
    resolved: {
      default_model: routing.settings.default_model_id
        ? publicModelOrNull(routing.settings.default_model_id)
        : null,
      fallback_model: routing.settings.fallback_model_id
        ? publicModelOrNull(routing.settings.fallback_model_id)
        : null,
      effective_default_model_id: routing.effective_default_model_id,
      effective_fallback_model_id: routing.effective_fallback_model_id,
      scheduling_enabled: routing.scheduling_enabled,
      used_fallback_as_default: routing.used_fallback_as_default,
    },
  };
}

function publicModelOrNull(id) {
  const row = repo.findModel(id);
  if (!row) return null;
  const { settings } = resolveSchedulableRouting();
  return publicModel(row, settings.default_model_id, settings.fallback_model_id);
}

function parseSettingValue(key, value) {
  const spec = SETTINGS_SPEC[key];
  if (spec.type === "boolean") {
    return asBoolean(value, key);
  }
  return asInt(value, key, {
    min: spec.min,
    max: spec.max,
    nullable: spec.nullable === true,
  });
}

/**
 * Applies any subset of settings in one transaction. Validation is performed
 * against live rows, so disabling a model or provider immediately removes it
 * from scheduling without a restart.
 */
export function updateSettings(body, adminId) {
  const before = readSettingsMap();
  const patch = {};
  for (const key of Object.keys(SETTINGS_SPEC)) {
    if (pick(body, key) !== undefined) {
      patch[key] = parseSettingValue(key, pick(body, key));
    }
  }
  if (Object.keys(patch).length === 0) {
    throw badRequest("validation_failed", "Provide at least one AI setting.");
  }

  const defaultModelId = patch.default_model_id !== undefined ? patch.default_model_id : before.default_model_id;
  const fallbackModelId = patch.fallback_model_id !== undefined ? patch.fallback_model_id : before.fallback_model_id;

  for (const [field, id] of [["default_model_id", defaultModelId], ["fallback_model_id", fallbackModelId]]) {
    if (id != null && !isModelSchedulable(id)) {
      throw badRequest("validation_failed", "Only an enabled model on an enabled provider can be selected.", {
        [field]: "Select an enabled and verified model.",
      });
    }
  }
  if (defaultModelId != null && defaultModelId === fallbackModelId) {
    throw badRequest("validation_failed", "The fallback model must differ from the default model.", {
      fallback_model_id: "Choose a different model.",
    });
  }

  const after = { ...before, ...patch };
  // Persist scalar settings and keep the default routing policy in lockstep.
  const scalarKeys = Object.keys(patch).filter((key) => key in DEFAULT_SETTINGS && !["default_model_id", "fallback_model_id"].includes(key));
  try {
    if (defaultModelId == null) {
      repo.deleteDefaultPolicy();
    } else {
      repo.upsertDefaultPolicy({
        primary_model_id: defaultModelId,
        fallback_model_id: fallbackModelId,
        enabled: after.auto_fallback_enabled,
        timeout_ms: after.request_timeout_ms,
        max_retries: after.auto_fallback_enabled ? 1 : 0,
      });
    }
    for (const key of scalarKeys) {
      repo.upsertSetting({
        key,
        value: after[key],
        value_type: BOOL_SETTINGS.has(key) ? "boolean" : "integer",
        updated_by_admin_id: adminId ?? null,
      });
    }
  } catch (error) {
    if (typeof error?.code === "string" && error.code.startsWith("SQLITE_CONSTRAINT")) {
      throw badRequest("validation_failed", "Selected model no longer exists.");
    }
    throw error;
  }

  const changes = {};
  for (const key of Object.keys(patch)) {
    if (before[key] !== after[key]) changes[key] = { before: before[key], after: after[key] };
  }
  return { ok: true, settings: after, changes };
}

// --- Logs, statistics and health ------------------------------------------

function parseTimestamp(value, field) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?$/.test(value)) {
    throw badRequest("validation_failed", `Invalid ${field} timestamp.`, {
      [field]: "Use YYYY-MM-DD or YYYY-MM-DD HH:MM:SS.",
    });
  }
  return value.replace("T", " ").slice(0, 19);
}

function parseOptionalId(value, field) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw badRequest("validation_failed", `Invalid ${field}.`, { [field]: "Provide a positive integer." });
  }
  return parsed;
}

const RANGE_PRESETS = Object.freeze({
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
});

function utcSqlTimestamp(date) {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

/** Resolves an explicit range/preset into concrete UTC bounds for display. */
function resolvePeriod(query = {}) {
  const preset = query.range ? String(query.range) : null;
  if (preset && !(preset in RANGE_PRESETS) && preset !== "all" && preset !== "custom") {
    throw badRequest("validation_failed", "Invalid range preset.", {
      range: "Use 24h, 7d, 30d, custom or all.",
    });
  }
  const explicitFrom = parseTimestamp(query.from, "from");
  const explicitTo = parseTimestamp(query.to, "to");
  let from = explicitFrom;
  // A date-only `to` bound must include the entire UTC day; raw lexicographic
  // comparison against "YYYY-MM-DD" would silently drop that day's rows.
  let to = explicitTo && /^\d{4}-\d{2}-\d{2}$/.test(explicitTo)
    ? `${explicitTo} 23:59:59`
    : explicitTo;
  if (preset in RANGE_PRESETS && !from) {
    from = utcSqlTimestamp(new Date(Date.now() - RANGE_PRESETS[preset]));
  }
  if (from && to && from > to) {
    throw badRequest("validation_failed", "The start of the range must not be after its end.", {
      from: "Start must be before end.",
    });
  }
  return {
    from,
    to,
    preset,
    timezone: "UTC",
    basis: "ai_request_logs (one row per upstream attempt); ai_usage_events for accounting",
  };
}

function logFilters(query = {}) {
  const status = query.status || undefined;
  if (status && !LOG_STATUSES.includes(status)) {
    throw badRequest("validation_failed", "Invalid status filter.");
  }
  const errorCategory = query.error_category || query.errorCategory || undefined;
  if (errorCategory && !ERROR_CATEGORIES.includes(errorCategory)) {
    throw badRequest("validation_failed", "Invalid error category filter.");
  }
  let streaming;
  const rawStreaming = query.streaming ?? query.isStreaming;
  if (rawStreaming !== undefined && rawStreaming !== "") {
    if (rawStreaming === "true" || rawStreaming === "1" || rawStreaming === 1 || rawStreaming === true) {
      streaming = true;
    } else if (rawStreaming === "false" || rawStreaming === "0" || rawStreaming === 0 || rawStreaming === false) {
      streaming = false;
    } else {
      throw badRequest("validation_failed", "Invalid streaming filter.", {
        streaming: "Use true or false.",
      });
    }
  }
  const requestIdRaw = query.request_id || query.requestId;
  if (requestIdRaw !== undefined && (typeof requestIdRaw !== "string" || requestIdRaw.length > 128)) {
    throw badRequest("validation_failed", "Invalid request_id filter.");
  }
  const period = resolvePeriod(query);
  return {
    page: Math.max(Number.parseInt(query.page, 10) || 1, 1),
    pageSize: Math.min(Math.max(Number.parseInt(query.page_size || query.pageSize, 10) || 25, 1), 100),
    from: period.from,
    to: period.to,
    preset: period.preset,
    status,
    errorCategory,
    providerId: parseOptionalId(query.provider_id || query.providerId, "provider_id"),
    modelId: parseOptionalId(query.model_id || query.modelId, "model_id"),
    userId: parseOptionalId(query.user_id || query.userId, "user_id"),
    streaming,
    requestId: requestIdRaw ? requestIdRaw.trim() : undefined,
    sort: query.sort,
    order: query.order,
  };
}

const LOG_FIELDS = [
  "id", "request_id", "user_id", "conversation_id", "provider_id", "provider_name",
  "model_id", "model_name", "policy_id", "protocol", "status", "http_status",
  "error_code", "error_category", "prompt_tokens", "completion_tokens",
  "total_tokens", "latency_ms", "attempt", "is_fallback", "streaming",
  "ip_hash", "created_at",
];

/**
 * Explicit field allowlist: logs can never leak keys, sessions, CSRF tokens,
 * conversation IDs beyond the opaque link, or any user/assistant message body.
 * `user_ref` is a pseudonymous operator label; no email or raw message is ever
 * selected by the log query.
 */
function publicLog(row) {
  const out = {};
  for (const field of LOG_FIELDS) {
    if (row[field] !== undefined) out[field] = row[field];
  }
  if (row.user_id != null) out.user_ref = `u#${row.user_id}`;
  out.request_type = row.streaming ? "streaming" : "standard";
  out.error_summary = row.status === "success"
    ? null
    : [row.error_code, row.error_category].filter(Boolean).join(" / ") || row.status || "failed";
  return out;
}

export function getLogs(query = {}) {
  const filters = logFilters(query);
  const { rows, page, pageSize, total } = repo.listRequestLogs(filters);
  return {
    ok: true,
    period: { from: filters.from, to: filters.to, timezone: "UTC" },
    logs: rows.map(publicLog),
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    },
  };
}

export function getStatistics(query = {}) {
  const filters = logFilters(query);
  const requests = repo.requestLogAggregates(filters) || {};
  const usage = repo.usageAggregates(filters) || {};
  const percentiles = repo.latencyPercentiles(filters);
  const routing = resolveSchedulableRouting();
  const providers = repo.listProviders();
  const models = repo.listModels();
  const logTokens = requests.total_tokens ?? 0;
  const ledgerTokens = usage.total_tokens ?? 0;
  return {
    ok: true,
    period: {
      from: filters.from || null,
      to: filters.to || null,
      preset: filters.preset || "all",
      timezone: "UTC",
      basis:
        "Request metrics from ai_request_logs (one row per upstream attempt); " +
        "token accounting reconciled against ai_usage_events (one event per logical request).",
    },
    summary: {
      total_requests: requests.total_requests ?? 0,
      success_count: requests.success_count ?? 0,
      failed_count: requests.failed_count ?? 0,
      timeout_count: requests.timeout_count ?? 0,
      cancelled_count: requests.cancelled_count ?? 0,
      fallback_count: requests.fallback_count ?? 0,
      success_rate: requests.total_requests
        ? Number(((requests.success_count / requests.total_requests) * 100).toFixed(2))
        : 0,
      avg_latency_ms: requests.avg_latency_ms == null ? null : Math.round(requests.avg_latency_ms),
      p50_latency_ms: percentiles.p50_latency_ms,
      p95_latency_ms: percentiles.p95_latency_ms,
      measured_latency_count: percentiles.measured_latency_count,
      prompt_tokens: requests.prompt_tokens ?? 0,
      completion_tokens: requests.completion_tokens ?? 0,
      total_tokens: logTokens,
      usage_event_tokens: ledgerTokens,
      token_basis_consistent: logTokens === ledgerTokens,
      active_users: usage.active_users ?? 0,
      estimated_cost_micros: usage.estimated_cost_micros ?? 0,
    },
    inventory: {
      providers_total: providers.length,
      providers_enabled: providers.filter((p) => p.enabled === 1).length,
      models_total: models.length,
      models_enabled: models.filter((m) => m.enabled === 1).length,
      scheduling_enabled: routing.scheduling_enabled,
    },
    trend: repo.dailyRequestTrend(filters),
    anomalies: repo.anomalyBreakdown(filters),
    by_model: repo.breakdownByModel(filters),
    by_error_category: repo.breakdownByErrorCategory(filters),
    by_day: repo.usageByDay(filters),
  };
}

/**
 * Operational health is derived from configuration + existing telemetry only.
 * No automatic upstream probe is issued, so viewing the dashboard never
 * consumes provider tokens or triggers unexpected provider traffic.
 */
export function getHealth(query = {}) {
  const routing = resolveSchedulableRouting();
  const providers = repo.listProviders();
  const models = repo.listModels();
  const secretsConfigured = providers.filter((p) => repo.activeSecretForProvider(p.id)).length;
  const encryptionReady = isAiKeyEncryptionConfigured();
  const status = !routing.settings.chat_enabled
    ? "disabled"
    : !encryptionReady || !routing.scheduling_enabled
      ? "degraded"
      : "ready";
  const windowFrom = utcSqlTimestamp(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));
  const runtime = repo.providerRuntimeStats(windowFrom);
  const statsByProvider = new Map(runtime.stats.map((row) => [row.provider_id, row]));
  const providerHealth = providers.map((provider) => {
    const secret = repo.activeSecretForProvider(provider.id);
    const configured = Boolean(secret);
    const enabledModels = models.filter(
      (m) => m.provider_id === provider.id && m.enabled === 1
    ).length;
    const configComplete = provider.enabled === 1 && configured && enabledModels > 0 && encryptionReady;
    const stat = statsByProvider.get(provider.id);
    const requests = stat?.requests ?? 0;
    const successes = stat?.successes ?? 0;
    const failures = stat?.failures ?? 0;
    const successRate = requests ? Number(((successes / requests) * 100).toFixed(2)) : null;
    const lastError = runtime.lastErrorByProvider.get(provider.id);
    const insufficientData = requests < 5;
    let state;
    if (!provider.enabled) state = "disabled";
    else if (!configured || enabledModels === 0) state = "config_incomplete";
    else if (requests === 0) state = "insufficient_data";
    else if (insufficientData) state = successes === requests ? "insufficient_data" : "degraded";
    else if (successRate >= 95) state = "healthy";
    else if (successRate >= 50) state = "degraded";
    else state = "unavailable";
    return {
      id: provider.id,
      name: provider.name,
      display_name: provider.display_name,
      enabled: Boolean(provider.enabled),
      secret_configured: configured,
      key_hint: secret?.key_hint ?? null,
      enabled_models: enabledModels,
      config_complete: configComplete,
      state,
      insufficient_data: insufficientData,
      window_from: windowFrom,
      window_timezone: "UTC",
      requests,
      successes,
      failures,
      success_rate: successRate,
      avg_latency_ms: stat?.avg_latency_ms == null ? null : Math.round(stat.avg_latency_ms),
      last_success_at: stat?.last_success_at ?? null,
      last_failure_at: stat?.last_failure_at ?? null,
      last_error_category: lastError?.error_category ?? null,
      last_error_code: lastError?.error_code ?? null,
      persistent_issue:
        !insufficientData && failures >= 5 && successRate != null && successRate < 50,
      health_status: provider.health_status,
      last_checked_at: provider.last_checked_at,
    };
  });
  return {
    ok: true,
    status,
    encryption_configured: encryptionReady,
    chat_enabled: routing.settings.chat_enabled,
    scheduling_enabled: routing.scheduling_enabled,
    providers_total: providers.length,
    providers_enabled: providers.filter((p) => p.enabled === 1).length,
    secrets_configured: secretsConfigured,
    models_total: models.length,
    models_enabled: models.filter((m) => m.enabled === 1).length,
    effective_default_model_id: routing.effective_default_model_id,
    effective_fallback_model_id: routing.effective_fallback_model_id,
    used_fallback_as_default: routing.used_fallback_as_default,
    request_timeout_ms: routing.settings.request_timeout_ms,
    default_context_length: routing.settings.default_context_length,
    health_basis: "Configuration and existing ai_request_logs telemetry (last 7 UTC days); no automatic API calls.",
    providers: providerHealth,
  };
}

// --- User quota management -------------------------------------------------

function maskedUserRef(userId) {
  return `u#${userId}`;
}

export function getUserQuotas(query = {}) {
  const period = resolvePeriod(query);
  const settings = readSettingsMap();
  const rows = repo.listAiUsageUsers({ from: period.from, to: period.to });
  const users = rows.map((row) => {
    const allowanceTokens =
      row.override?.daily_tokens_per_user ?? settings.daily_tokens_per_user;
    const allowanceRequests =
      row.override?.daily_requests_per_user ?? settings.daily_requests_per_user;
    const today = new Date().toISOString().slice(0, 10);
    // Per-user daily consumption is read directly from the usage ledger.
    const userRow = repo.getUserDailyUsage(row.user_id, today);
    return {
      user_id: row.user_id,
      user_ref: maskedUserRef(row.user_id),
      period_events: row.period_events,
      period_total_tokens: row.period_total_tokens,
      period_prompt_tokens: row.period_prompt_tokens,
      period_completion_tokens: row.period_completion_tokens,
      period_estimated_cost_micros: row.period_estimated_cost_micros,
      cumulative_requests: row.cumulative_requests,
      cumulative_successes: row.cumulative_successes,
      cumulative_failures: row.cumulative_failures,
      last_usage_at: row.last_usage_at,
      daily_quota_day_utc: today,
      daily_tokens_used: userRow.tokens,
      daily_tokens_allowance: allowanceTokens,
      daily_tokens_remaining: Math.max(0, allowanceTokens - userRow.tokens),
      daily_requests_used: userRow.requests,
      daily_requests_allowance: allowanceRequests,
      daily_requests_remaining: Math.max(0, allowanceRequests - userRow.requests),
      override_active: Boolean(row.override),
      updated_at: row.override?.updated_at ?? null,
    };
  });
  return {
    ok: true,
    period: {
      from: period.from || null,
      to: period.to || null,
      preset: period.preset || "all",
      timezone: "UTC",
    },
    global_defaults: {
      daily_tokens_per_user: settings.daily_tokens_per_user,
      daily_requests_per_user: settings.daily_requests_per_user,
    },
    users,
  };
}

export function getUserQuotaDetail(userId, query = {}) {
  const id = parseOptionalId(userId, "user_id");
  if (id == null) throw notFound("User not found.");
  const user = usersRepo.findUserById(id);
  if (!user) throw notFound("User not found.");
  const period = resolvePeriod(query);
  const settings = readSettingsMap();
  const override = repo.getUserQuotaOverride(id);
  const allowanceTokens = override?.daily_tokens_per_user ?? settings.daily_tokens_per_user;
  const allowanceRequests = override?.daily_requests_per_user ?? settings.daily_requests_per_user;
  const today = new Date().toISOString().slice(0, 10);
  const todayRow = repo.getUserDailyUsage(id, today);
  const cumulative = repo.getUserCumulativeUsage(id);
  const recentRequests = repo.getUserRecentRequestLogs(id, 50);
  return {
    ok: true,
    user_id: id,
    user_ref: maskedUserRef(id),
    period: { from: period.from || null, to: period.to || null, timezone: "UTC" },
    daily_quota_day_utc: today,
    allowance: {
      daily_tokens_per_user: allowanceTokens,
      daily_requests_per_user: allowanceRequests,
      is_overridden: Boolean(override),
      override: override,
    },
    daily_usage: {
      tokens: todayRow.tokens,
      requests: todayRow.requests,
      tokens_remaining: Math.max(0, allowanceTokens - todayRow.tokens),
      requests_remaining: Math.max(0, allowanceRequests - todayRow.requests),
    },
    cumulative_usage: cumulative,
    usage_events: repo.getUserUsageEvents(id, period.from, period.to),
    recent_requests: recentRequests,
    adjustments: repo.getUserQuotaAdjustments(id),
  };
}

const QUOTA_FIELDS = Object.freeze({
  daily_tokens_per_user: { min: 1000, max: 10_000_000 },
  daily_requests_per_user: { min: 1, max: 10_000 },
});

/**
 * Owner-only quota change. Uses a transaction and an idempotency key, writes
 * an append-only adjustment record plus an Operator audit entry, and NEVER
 * inserts or modifies ai_usage_events (consumption is immutable ledger data).
 */
export function adjustUserQuota(userId, body, adminId) {
  const id = parseOptionalId(userId, "user_id");
  if (id == null) throw notFound("User not found.");
  const user = usersRepo.findUserById(id);
  if (!user) throw notFound("User not found.");
  const field = body?.field;
  if (!Object.prototype.hasOwnProperty.call(QUOTA_FIELDS, field)) {
    throw badRequest("validation_failed", "Invalid quota field.", {
      field: "Use daily_tokens_per_user or daily_requests_per_user.",
    });
  }
  const value = body?.value;
  const spec = QUOTA_FIELDS[field];
  if (!Number.isInteger(value) || value < spec.min || value > spec.max) {
    throw badRequest("validation_failed", "Invalid quota value.", {
      value: `Provide an integer between ${spec.min} and ${spec.max}.`,
    });
  }
  const reason = asText(body?.reason, "reason", { min: 3, max: 300 });
  const idempotencyKey = asText(body?.idempotency_key ?? body?.idempotencyKey, "idempotency_key", {
    min: 8,
    max: 128,
  });
  const previous = repo.findQuotaAdjustmentByIdempotencyKey(idempotencyKey);
  if (previous) {
    if (previous.user_id === id && previous.field === field && previous.after_value === value) {
      return {
        ok: true,
        idempotent_replay: true,
        adjustment: {
          id: previous.id,
          user_id: previous.user_id,
          field: previous.field,
          before_value: previous.before_value,
          after_value: previous.after_value,
          reason: previous.reason,
          idempotency_key: previous.idempotency_key,
          created_at: previous.created_at,
        },
        allowance: dailyAllowanceMap(repo.getUserQuotaOverride(id), readSettingsMap()),
      };
    }
    throw conflict("idempotency_conflict", "This idempotency key was already used for a different quota change.");
  }
  const settings = readSettingsMap();
  const beforeValue = dailyAllowanceMap(repo.getUserQuotaOverride(id), settings)[field];
  const result = repo.applyUserQuotaAdjustment({
    userId: id,
    adminId,
    field,
    beforeValue,
    afterValue: value,
    reason,
    idempotencyKey,
  });
  return {
    ok: true,
    idempotent_replay: false,
    adjustment: {
      id: result.adjustmentId,
      user_id: id,
      field,
      before_value: beforeValue,
      after_value: value,
      reason,
      idempotency_key: idempotencyKey,
    },
    allowance: dailyAllowanceMap(result.override, settings),
  };
}

function dailyAllowanceMap(override, settings) {
  return {
    daily_tokens_per_user: override?.daily_tokens_per_user ?? settings.daily_tokens_per_user,
    daily_requests_per_user: override?.daily_requests_per_user ?? settings.daily_requests_per_user,
  };
}
