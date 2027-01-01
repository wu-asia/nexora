/**
 * Provider Manager (Phase 3).
 *
 * Owns provider credential decryption, SSRF-vetted outbound calls, and a
 * per-provider circuit breaker with timed half-open recovery probing.
 * Business layers never touch HTTP clients or decrypted API keys directly.
 */

import { config } from "../config/index.js";
import { decryptApiKey } from "../utils/aiKeyEncryption.js";
import { safeProviderFetch, safeProviderFetchStream } from "../utils/aiUrlGuard.js";
import { AIError, classifyTransportError } from "./errors.js";
import { getGatewaySnapshot } from "./snapshot.js";

const BREAKER_CLOSED = "closed";
const BREAKER_OPEN = "open";
const BREAKER_HALF_OPEN = "half_open";

const breakers = new Map();

function breakerFor(providerId) {
  let state = breakers.get(providerId);
  if (!state) {
    state = {
      state: BREAKER_CLOSED,
      consecutiveFailures: 0,
      openedAt: 0,
      lastFailureCode: null,
      probeInFlight: null,
      successes: 0,
    };
    breakers.set(providerId, state);
  }
  return state;
}

export function getCircuitStates() {
  const out = {};
  for (const [id, state] of breakers.entries()) {
    out[id] = {
      state: state.state,
      consecutive_failures: state.consecutiveFailures,
      opened_at: state.openedAt ? new Date(state.openedAt).toISOString() : null,
      last_failure_code: state.lastFailureCode,
      successes: state.successes,
    };
  }
  return out;
}

export function resetCircuitBreakers() {
  breakers.clear();
}

export function recordProviderSuccess(providerId) {
  const breaker = breakerFor(providerId);
  breaker.state = BREAKER_CLOSED;
  breaker.consecutiveFailures = 0;
  breaker.openedAt = 0;
  breaker.lastFailureCode = null;
  breaker.successes += 1;
}

/** Only retryable/failover-class errors trip the breaker. */
export function recordProviderFailure(providerId, error) {
  const breaker = breakerFor(providerId);
  breaker.consecutiveFailures += 1;
  breaker.lastFailureCode = error?.code || "AI_PROVIDER_UNAVAILABLE";
  if (breaker.consecutiveFailures >= config.aiGatewayCircuitFailureThreshold) {
    breaker.state = BREAKER_OPEN;
    breaker.openedAt = Date.now();
  }
}

export function networkOptions() {
  return {
    allowedHosts: config.aiProviderAllowedHosts,
    allowInsecure: config.aiAllowInsecureProviderHttp,
    forceIpv4: config.aiProviderForceIpv4,
  };
}

function providerHeaders(provider, apiKey) {
  return provider.protocol === "anthropic-compatible"
    ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
    : { Authorization: `Bearer ${apiKey}` };
}

/**
 * Prepares an authenticated provider call from a cached model snapshot.
 * Fails closed if the provider is disabled, has no credential, or cannot be
 * decrypted (AI_KEY_ENCRYPTION_SECRET missing/invalid).
 */
export function prepareProviderCall(model, snapshot = getGatewaySnapshot()) {
  const provider = model?.provider;
  if (!provider || !provider.enabled || provider.status !== "active") {
    throw new AIError("AI_PROVIDER_UNAVAILABLE", {
      retryable: false,
      detail: "provider_disabled",
    });
  }
  if (!model.enabled) {
    throw new AIError("AI_MODEL_UNAVAILABLE", {
      retryable: false,
      detail: "model_disabled",
    });
  }
  const secret = provider.activeSecret;
  if (!secret) {
    throw new AIError("AI_PROVIDER_AUTH_ERROR", {
      retryable: false,
      detail: "missing_credential",
    });
  }
  let apiKey;
  try {
    apiKey = decryptApiKey(
      {
        ciphertext: secret.ciphertext,
        iv: secret.iv,
        authTag: secret.auth_tag,
        algorithm: secret.algorithm,
        keyVersion: secret.encryption_key_version,
      },
      { purpose: "provider-call" }
    );
  } catch (error) {
    throw new AIError("AI_PROVIDER_AUTH_ERROR", {
      retryable: false,
      detail: "credential_decryption_failed",
    });
  }
  return {
    provider,
    apiKey,
    headers: providerHeaders(provider, apiKey),
    networkOptions: networkOptions(),
    timeoutMs: Math.min(provider.timeout_ms || 15000, config.aiGatewayTotalTimeoutMs),
  };
}

/** Circuit-breaker gate with half-open recovery probe. */
export async function ensureProviderAvailable(provider) {
  const breaker = breakerFor(provider.id);
  const now = Date.now();

  if (breaker.state === BREAKER_OPEN) {
    const elapsed = now - breaker.openedAt;
    if (elapsed < config.aiGatewayCircuitCooldownMs) {
      throw new AIError("AI_PROVIDER_UNAVAILABLE", {
        retryable: true,
        detail: "circuit_open",
      });
    }
    breaker.state = BREAKER_HALF_OPEN;
  }

  if (breaker.state === BREAKER_HALF_OPEN) {
    if (!breaker.probeInFlight) {
      breaker.probeInFlight = (async () => {
        try {
          const prepared = prepareProviderCall({ provider, enabled: true });
          const probe = await safeProviderFetch(
            `${provider.base_url.replace(/\/+$/, "")}/models`,
            {
              ...prepared.networkOptions,
              headers: prepared.headers,
              method: "GET",
              timeoutMs: Math.min(5000, prepared.timeoutMs),
            }
          );
          if (probe.ok) {
            breaker.state = BREAKER_CLOSED;
            breaker.consecutiveFailures = 0;
            breaker.openedAt = 0;
          } else {
            breaker.state = BREAKER_OPEN;
            breaker.openedAt = Date.now();
          }
        } catch {
          breaker.state = BREAKER_OPEN;
          breaker.openedAt = Date.now();
        } finally {
          breaker.probeInFlight = null;
        }
      })();
    }
    await breaker.probeInFlight;
    if (breaker.state !== BREAKER_CLOSED) {
      throw new AIError("AI_PROVIDER_UNAVAILABLE", {
        retryable: true,
        detail: "circuit_recovery_probe_failed",
      });
    }
  }
}

/**
 * Performs one SSRF-vetted upstream call. Returns status/body/headers/latency
 * without throwing for HTTP error statuses; transport failures become AIError.
 */
export async function callUpstream(prepared, { path, method = "POST", headers = {}, body = null, timeoutMs }) {
  const url = `${prepared.provider.base_url.replace(/\/+$/, "")}${path}`;
  try {
    const result = await safeProviderFetch(url, {
      ...prepared.networkOptions,
      method,
      headers: { ...prepared.headers, ...headers },
      body,
      timeoutMs: Math.min(timeoutMs ?? prepared.timeoutMs, config.aiGatewayTotalTimeoutMs),
      maxRedirects: 0, // never follow redirects on a credentialed completion POST
    });
    return result;
  } catch (error) {
    throw classifyTransportError(error);
  }
}

/**
 * Streaming variant of callUpstream: resolves with the response HEADERS and
 * an unconsumed body stream (SSE). Same SSRF/IPv4/TLS/timeout controls as the
 * buffered call; transport failures surface as unified AIErrors.
 */
export async function callUpstreamStream(prepared, { path, method = "POST", headers = {}, body = null, timeoutMs, signal }) {
  const url = `${prepared.provider.base_url.replace(/\/+$/, "")}${path}`;
  try {
    return await safeProviderFetchStream(url, {
      ...prepared.networkOptions,
      method,
      headers: { ...prepared.headers, ...headers },
      body,
      timeoutMs: Math.min(timeoutMs ?? prepared.timeoutMs, config.aiGatewayTotalTimeoutMs),
      maxRedirects: 0, // never follow redirects on a credentialed completion POST
      signal,
    });
  } catch (error) {
    throw classifyTransportError(error);
  }
}
