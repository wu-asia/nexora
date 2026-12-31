import { openAiCompatibleAdapter } from "./openaiCompatible.js";
import { anthropicCompatibleAdapter } from "./anthropicCompatible.js";
import { AIError } from "../errors.js";

const ADAPTERS = Object.freeze({
  "openai-compatible": openAiCompatibleAdapter,
  "anthropic-compatible": anthropicCompatibleAdapter,
});

export function getAdapter(protocol) {
  const adapter = ADAPTERS[protocol];
  if (!adapter) {
    throw new AIError("AI_INTERNAL_ERROR", {
      retryable: false,
      detail: "unknown_protocol",
    });
  }
  return adapter;
}

export { openAiCompatibleAdapter, anthropicCompatibleAdapter };
