/**
 * Startup recovery for orphaned AI chat turns (Phase 8A).
 *
 * If the process dies while a provider call is in flight, the assistant
 * message stays `pending` and its quota reservation stays `reserved` until
 * the UTC day rolls over, silently occupying one request of the user's daily
 * quota. This module runs ONCE at startup — after the database is open and
 * BEFORE the server listens, so no request of this process can be in flight —
 * and finalizes such turns locally.
 *
 * Safety properties:
 *   - Timeout-gated: only assistant messages still `pending` whose
 *     `updated_at` is older than AI_CHAT_PENDING_TIMEOUT_SECONDS are touched.
 *     The minimum (60s) equals the gateway total timeout and the default
 *     (300s) exceeds the platform request timeout, so a healthy in-flight
 *     request can never be mistaken for an orphan.
 *   - Conditionally idempotent: the message UPDATE matches only
 *     `status = 'pending'`; the reservation UPDATE matches only
 *     `status = 'reserved'`. Already-finalized rows are never rewritten, so
 *     repeated runs (or a concurrent writer winning the race) are no-ops.
 *   - Quota disposition follows the same billing policy as the in-process
 *     failure path, decided by the unique usage-ledger row for the request:
 *       * no ai_usage_events row  -> released  (nothing reached the ledger)
 *       * event_type = 'error'    -> failed    (provider-side attempt, same as
 *                                               RELEASE_ON_ERROR keeping it)
 *       * event_type = 'completion' -> committed (the reply was produced; only
 *                                               the content write was lost)
 *   - Short transaction, pure DB writes: no network call, no provider
 *     invocation, no conversation content is read or modified.
 *   - Failure rolls the transaction back and is reported to the caller;
 *     the caller decides whether to abort boot (it does not).
 */

import { getDb, transaction } from "../database/index.js";
import { config } from "../config/index.js";
import * as quota from "./quota.js";

const RECOVERY_REASON = "startup_recovery_stale_pending";

const nowSql = () =>
  new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "").slice(0, 19);

/** Formats a Date the same way the repositories do ('YYYY-MM-DD HH:MM:SS'). */
function sqlTimestamp(date) {
  return date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "").slice(0, 19);
}

/**
 * Finalizes stale pending assistant messages and settles their quota
 * reservations. Returns a summary without any conversation content.
 *
 * @param {{ now?: Date }} [options]
 * @returns {{ scanned: number, recovered: number, released: number, billed: number,
 *             pendingTimeoutSeconds: number, details: Array<object> }}
 */
export function recoverStalePendingChatTurns({ now = new Date() } = {}) {
  const cutoff = sqlTimestamp(
    new Date(now.getTime() - config.aiChatPendingTimeoutSeconds * 1000)
  );

  const details = transaction(() => {
    const db = getDb();

    const stale = db
      .prepare(
        `SELECT am.id, am.request_id, am.conversation_id, c.user_id
           FROM ai_messages am
           JOIN ai_conversations c ON c.id = am.conversation_id
          WHERE am.role = 'assistant'
            AND am.status = 'pending'
            AND am.updated_at < ?
          ORDER BY am.id ASC`
      )
      .all(cutoff);

    const results = [];
    for (const row of stale) {
      // The unique ledger row for this logical request decides whether the
      // provider side may already account for the call.
      const usageEvent = row.request_id
        ? db
            .prepare(
              "SELECT event_type, usage_source FROM ai_usage_events WHERE request_id = ? LIMIT 1"
            )
            .get(row.request_id)
        : null;
      const reservationStatus = usageEvent
        ? usageEvent.event_type === "completion"
          ? "committed"
          : "failed"
        : "released";

      // Guarded by status='pending': a request that legitimately completed in
      // a racing writer is left untouched and reports changes = 0.
      const messageUpdate = db
        .prepare(
          `UPDATE ai_messages
              SET status = 'failed', content = '',
                  error_code = 'AI_PROVIDER_UNAVAILABLE',
                  error_category = 'internal',
                  request_log_id = COALESCE(
                    (SELECT id FROM ai_request_logs
                      WHERE request_id = ?
                      ORDER BY id DESC LIMIT 1),
                    request_log_id),
                  updated_at = ?
            WHERE id = ? AND status = 'pending'`
        )
        .run(row.request_id ?? null, nowSql(), row.id);

      if (messageUpdate.changes === 0) {
        // Lost a race with a concurrent completion/failure writer: skip the
        // reservation too, that writer owns the settlement.
        continue;
      }

      // Guarded by status='reserved' inside settleReservation(): settled rows
      // (committed/failed/released) are never touched again, so recovery can
      // never double-release or double-charge. Any provider/estimated tokens
      // already recorded in the usage ledger are carried onto the reservation
      // (charged_tokens) and mirrored into the token ledger exactly once.
      let reservationUpdated = false;
      if (row.request_id) {
        const evidence = db
          .prepare(
            "SELECT COALESCE(SUM(total_tokens), 0) AS tokens FROM ai_usage_events WHERE request_id = ?"
          )
          .get(row.request_id);
        const settlement = quota.settleReservation(row.request_id, {
          status: reservationStatus,
          reason: RECOVERY_REASON,
          usage: { total_tokens: Number(evidence?.tokens ?? 0) },
          usageSource: usageEvent
            ? (usageEvent.usage_source ?? usageEvent.event_type)
            : "recovery_no_usage",
          now,
        });
        reservationUpdated = settlement.settled === true;
      }

      results.push({
        messageId: row.id,
        conversationId: row.conversation_id,
        userId: row.user_id,
        requestId: row.request_id ?? null,
        reservationStatus,
        reservationUpdated,
      });
    }
    return results;
  });

  const released = details.filter((d) => d.reservationStatus === "released").length;
  const billed = details.length - released;

  return {
    scanned: details.length,
    recovered: details.length,
    released,
    billed,
    pendingTimeoutSeconds: config.aiChatPendingTimeoutSeconds,
    details,
  };
}

/**
 * Structured startup log line. Emits ids and dispositions only — never
 * message content, provider data or credentials.
 */
export function logRecoverySummary(summary) {
  if (summary.recovered === 0) {
    console.log(
      `[ai-recovery] stale pending scan: 0 orphaned turns (timeout=${summary.pendingTimeoutSeconds}s)`
    );
    return;
  }
  console.log(
    `[ai-recovery] stale pending scan: recovered=${summary.recovered} ` +
      `released=${summary.released} billed=${summary.billed} ` +
      `(timeout=${summary.pendingTimeoutSeconds}s)`
  );
  for (const detail of summary.details) {
    console.log(
      `[ai-recovery] event ${JSON.stringify({
        action: "fail_stale_pending",
        message_id: detail.messageId,
        conversation_id: detail.conversationId,
        user_id: detail.userId,
        request_id: detail.requestId,
        reservation_status: detail.reservationStatus,
        reservation_updated: detail.reservationUpdated,
        reason: RECOVERY_REASON,
      })}`
    );
  }
}
