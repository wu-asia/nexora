/**
 * Short-lived AI configuration cache with eager invalidation.
 *
 * Admin writes call invalidateAiConfigCache() so a provider/model/settings
 * change takes effect on the very next Gateway call (no restart, no stale
 * generation). The TTL is only a bounded safety net for out-of-band DB edits.
 */

import { config } from "../config/index.js";

let cached = null;
let generation = 0;
let invalidations = 0;

export function invalidateAiConfigCache() {
  cached = null;
  generation += 1;
  invalidations += 1;
}

export function getAiConfigCacheStats() {
  return {
    cached: cached !== null,
    generation,
    invalidations,
    ttlMs: config.aiConfigCacheTtlMs,
    expiresAt: cached ? new Date(cached.expiresAt).toISOString() : null,
  };
}

/** Loads a single coherent snapshot shared by ProviderManager and ModelManager. */
export function getCachedGatewaySnapshot(loader, ttlMs = config.aiConfigCacheTtlMs) {
  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.snapshot;
  const snapshot = loader();
  cached = { snapshot, expiresAt: now + ttlMs };
  return snapshot;
}

/** Test helper: clears counters as well as the snapshot. */
export function resetAiConfigCacheStats() {
  cached = null;
  generation = 0;
  invalidations = 0;
}
