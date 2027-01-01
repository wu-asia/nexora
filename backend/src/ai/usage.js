/**
 * Usage normalisation: prefer provider-reported usage, fall back to a
 * conservative, auditable estimate when the upstream did not report usage.
 * Unknown is never silently treated as zero.
 */

export function estimateTokens(text) {
  return Math.ceil(String(text ?? "").length / 2);
}

export function estimateUsage({ messages = [], content = "" } = {}) {
  const prompt = Array.isArray(messages)
    ? messages.reduce((sum, message) => sum + estimateTokens(message?.content), 0)
    : 0;
  const completion = estimateTokens(content);
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
}

function normalize(raw) {
  const prompt = Math.max(0, Math.floor(Number(raw?.prompt_tokens) || 0));
  const completion = Math.max(0, Math.floor(Number(raw?.completion_tokens) || 0));
  const total = Math.max(0, Math.floor(Number(raw?.total_tokens) || 0)) || prompt + completion;
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: total };
}

/**
 * @returns {{ usage: {prompt_tokens:number, completion_tokens:number, total_tokens:number},
 *             source: "provider"|"estimated"|"estimated_partial"|"uncertain" }}
 */
export function resolveUsage({ reported, messages, content, partial = false }) {
  const normalized = normalize(reported);
  if (normalized.total_tokens > 0) {
    return { usage: normalized, source: "provider" };
  }
  const estimate = estimateUsage({ messages, content });
  if (estimate.total_tokens > 0) {
    return { usage: estimate, source: partial ? "estimated_partial" : "estimated" };
  }
  return { usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }, source: "uncertain" };
}
