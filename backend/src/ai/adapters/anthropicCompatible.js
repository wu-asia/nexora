/**
 * Reserved Anthropic-compatible Adapter interface (Phase 3).
 *
 * Phase 3 explicitly does NOT implement the Anthropic Messages protocol.
 * Keeping the interface in the adapter registry ensures the Gateway has a
 * single dispatch point and a future implementation can be dropped in without
 * changing business code or the routing engine.
 */

import { AIError } from "../errors.js";

function notImplemented() {
  throw new AIError("AI_INTERNAL_ERROR", {
    retryable: false,
    detail: "anthropic_adapter_not_implemented",
    userMessage: "This AI protocol is not enabled yet. Please contact support.",
  });
}

export const anthropicCompatibleAdapter = Object.freeze({
  name: "anthropic-compatible",
  protocol: "anthropic-compatible",
  buildPayload: notImplemented,
  complete: async () => notImplemented(),
});
