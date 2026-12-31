/**
 * In-process per-user concurrency guard for AI chat (Phase 4).
 *
 * The Gateway call is asynchronous, so the daily-quota reservation alone does
 * not bound how many provider calls one account can have in flight at once.
 * This guard is acquired before the reservation and released in a finally
 * block, so a timeout, provider failure or unexpected throw always frees the
 * slot. Default limit is 1, which also keeps context read/write order stable.
 */

import { config } from "../config/index.js";

const active = new Map();

export function acquireChatSlot(userId) {
  const current = active.get(userId) ?? 0;
  if (current >= config.aiChatMaxConcurrentPerUser) return false;
  active.set(userId, current + 1);
  return true;
}

export function releaseChatSlot(userId) {
  const current = active.get(userId) ?? 0;
  if (current <= 1) active.delete(userId);
  else active.set(userId, current - 1);
}

/** Diagnostics + test isolation; never exposes user ids to clients. */
export function getChatConcurrencyStats() {
  return {
    maxPerUser: config.aiChatMaxConcurrentPerUser,
    activeUsers: active.size,
    activeSlots: [...active.values()].reduce((sum, value) => sum + value, 0),
  };
}

export function resetChatConcurrency() {
  active.clear();
}
