/**
 * Owner-only AI support operations routes — mounted under
 * /api/admin/console/ai (inherits the full Admin Console auth/CSRF chain from
 * adminConsole.js and adds requireOwner + the matching capability key).
 *
 * Permission map:
 *   ai.knowledge.view    list/read/preview/retrieval-test/overview
 *   ai.knowledge.manage  create/update/delete articles (incl. publish/disable)
 *   ai.prompt.manage     support prompt override + scope rules
 *   ai.quota.view        global quota, user quota list/detail, debt lists
 *   ai.quota.manage      global defaults/timezone/switch, per-user policy, today's adjustment
 *   ai.quota.waive       token debt waiver (separate, higher-risk capability)
 */

import express from "express";
import { requireOwner, requirePermission } from "../middleware/adminRoles.js";
import { audit } from "../services/audit.js";
import { AppError } from "../utils/errors.js";
import * as support from "../services/aiSupportAdmin.js";

const router = express.Router();

const owner = (key) => [requireOwner, requirePermission(key)];
const knowledgeView = owner("ai.knowledge.view");
const knowledgeManage = owner("ai.knowledge.manage");
const promptManage = owner("ai.prompt.manage");
const quotaView = owner("ai.quota.view");
const quotaManage = owner("ai.quota.manage");
const quotaWaive = owner("ai.quota.waive");

function parseId(raw) {
  const text = String(raw ?? "");
  if (!/^\d+$/.test(text) || Number(text) < 1) {
    throw new AppError("not_found", { status: 404, message: "Resource not found." });
  }
  return Number.parseInt(text, 10);
}

// --- Support overview ------------------------------------------------------

router.get("/support/overview", ...knowledgeView, (_req, res, next) => {
  try {
    return res.json(support.getSupportOverview());
  } catch (error) {
    return next(error);
  }
});

// --- Knowledge base --------------------------------------------------------

router.get("/knowledge/articles", ...knowledgeView, (req, res, next) => {
  try {
    return res.json(support.listKnowledgeArticles(req.query));
  } catch (error) {
    return next(error);
  }
});

router.get("/knowledge/articles/:id", ...knowledgeView, (req, res, next) => {
  try {
    return res.json(support.getKnowledgeArticle(req.params.id));
  } catch (error) {
    return next(error);
  }
});

router.post("/knowledge/articles", ...knowledgeManage, (req, res, next) => {
  try {
    const result = support.createKnowledgeArticle(req.body, req.admin?.id);
    audit(req, "ai_knowledge_article_created", {
      targetType: "ai_knowledge_article",
      targetId: result.article.id,
      detail: {
        slug: result.article.slug,
        category: result.article.category,
        status: result.article.status,
        source: result.article.source,
      },
    });
    return res.status(201).json(result);
  } catch (error) {
    return next(error);
  }
});

router.put("/knowledge/articles/:id", ...knowledgeManage, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = support.updateKnowledgeArticle(id, req.body, req.admin?.id);
    const changed = Object.keys(req.body ?? {}).filter(
      (key) =>
        JSON.stringify(result.before?.[key]) !== JSON.stringify(result.article?.[key])
    );
    audit(req, "ai_knowledge_article_updated", {
      targetType: "ai_knowledge_article",
      targetId: id,
      detail: {
        slug: result.article.slug,
        status_before: result.before?.status,
        status_after: result.article.status,
        changed_fields: changed,
      },
    });
    if (result.before?.status !== result.article.status) {
      audit(
        req,
        result.article.status === "published"
          ? "ai_knowledge_article_published"
          : "ai_knowledge_article_unpublished",
        {
          targetType: "ai_knowledge_article",
          targetId: id,
          detail: { slug: result.article.slug, from: result.before?.status, to: result.article.status },
        }
      );
    }
    return res.json({ ok: true, article: result.article });
  } catch (error) {
    return next(error);
  }
});

router.delete("/knowledge/articles/:id", ...knowledgeManage, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = support.deleteKnowledgeArticle(id);
    audit(req, "ai_knowledge_article_deleted", {
      targetType: "ai_knowledge_article",
      targetId: id,
      detail: { slug: result.article.slug, title: result.article.title },
    });
    return res.json({ ok: true, deleted: true });
  } catch (error) {
    return next(error);
  }
});

router.get("/knowledge/articles/:id/preview", ...knowledgeView, (req, res, next) => {
  try {
    return res.json(support.previewKnowledgeArticle(req.params.id));
  } catch (error) {
    return next(error);
  }
});

router.post("/knowledge/retrieval-test", ...knowledgeView, (req, res, next) => {
  try {
    return res.json(support.testKnowledgeRetrieval(req.body));
  } catch (error) {
    return next(error);
  }
});

// --- Scope rules -----------------------------------------------------------

router.get("/scope-rules", ...promptManage, (_req, res, next) => {
  try {
    return res.json(support.listScopeRules());
  } catch (error) {
    return next(error);
  }
});

router.post("/scope-rules", ...promptManage, (req, res, next) => {
  try {
    const result = support.createScopeRule(req.body, req.admin?.id);
    audit(req, "ai_scope_rule_created", {
      targetType: "ai_scope_rule",
      targetId: result.rule.id,
      detail: { kind: result.rule.kind, pattern: result.rule.pattern },
    });
    return res.status(201).json(result);
  } catch (error) {
    return next(error);
  }
});

router.put("/scope-rules/:id", ...promptManage, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = support.updateScopeRule(id, req.body);
    audit(req, "ai_scope_rule_updated", {
      targetType: "ai_scope_rule",
      targetId: id,
      detail: {
        kind: result.rule.kind,
        pattern_before: result.before?.pattern,
        pattern_after: result.rule.pattern,
        enabled: result.rule.enabled,
      },
    });
    return res.json({ ok: true, rule: result.rule });
  } catch (error) {
    return next(error);
  }
});

router.delete("/scope-rules/:id", ...promptManage, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = support.deleteScopeRule(id);
    audit(req, "ai_scope_rule_deleted", {
      targetType: "ai_scope_rule",
      targetId: id,
      detail: { kind: result.rule.kind, pattern: result.rule.pattern },
    });
    return res.json({ ok: true, deleted: true });
  } catch (error) {
    return next(error);
  }
});

// --- Support prompt --------------------------------------------------------

router.get("/support/prompt", ...promptManage, (_req, res, next) => {
  try {
    return res.json(support.getSupportPrompt());
  } catch (error) {
    return next(error);
  }
});

router.put("/support/prompt", ...promptManage, (req, res, next) => {
  try {
    const result = support.updateSupportPrompt(req.body, req.admin?.id);
    audit(req, "ai_support_prompt_updated", {
      targetType: "ai_support_prompt",
      targetId: "support_prompt",
      detail: {
        active_source_before: result.before?.active_source,
        active_source_after: result.active_source,
        override_enabled: result.override_enabled,
        override_length: result.override_prompt.length,
      },
    });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

// --- Global quota settings -------------------------------------------------

router.get("/quota/global", ...quotaView, (_req, res, next) => {
  try {
    return res.json(support.getGlobalQuota());
  } catch (error) {
    return next(error);
  }
});

router.put("/quota/global", ...quotaManage, (req, res, next) => {
  try {
    const result = support.updateGlobalQuota(req.body, req.admin?.id);
    audit(req, "ai_global_quota_updated", {
      targetType: "ai_quota_settings",
      targetId: "default",
      detail: { changes: result.changes },
    });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

// --- Debt overview ---------------------------------------------------------

router.get("/quota/debts", ...quotaView, (req, res, next) => {
  try {
    return res.json(support.listQuotaDebts(req.query));
  } catch (error) {
    return next(error);
  }
});

// --- Per-user quota policies & ledger --------------------------------------

router.get("/quota/users", ...quotaView, (req, res, next) => {
  try {
    return res.json(support.listQuotaUsers(req.query));
  } catch (error) {
    return next(error);
  }
});

router.get("/quota/users/:id", ...quotaView, (req, res, next) => {
  try {
    return res.json(support.getQuotaUserDetail(req.params.id));
  } catch (error) {
    return next(error);
  }
});

router.put("/quota/users/:id/policy", ...quotaManage, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = support.setQuotaUserPolicy(id, req.body, req.admin?.id);
    audit(req, "ai_user_quota_policy_updated", {
      targetType: "ai_user_quota",
      targetId: id,
      detail: {
        mode_before: result.before?.mode,
        mode_after: result.after?.mode,
        daily_requests_limit: result.after?.daily_requests_limit,
        daily_tokens_limit: result.after?.daily_tokens_limit,
        request_source: result.after?.request_source,
        token_source: result.after?.token_source,
        reason: typeof req.body?.reason === "string" ? req.body.reason.slice(0, 300) : null,
      },
    });
    res.set("Cache-Control", "no-store");
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

router.post("/quota/users/:id/token-adjustments", ...quotaManage, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = support.adjustUserTodayTokens(id, req.body, req.admin?.id);
    if (!result.idempotent_replay) {
      audit(req, "ai_user_tokens_adjusted", {
        targetType: "ai_user_quota",
        targetId: id,
        detail: {
          quota_day: result.adjustment.quota_day,
          amount: result.adjustment.amount,
          reason: result.adjustment.reason,
          idempotency_key: result.adjustment.idempotency_key,
          balance_after: result.today.tokens_balance,
        },
      });
    }
    res.set("Cache-Control", "no-store");
    return res.status(result.idempotent_replay ? 200 : 201).json(result);
  } catch (error) {
    return next(error);
  }
});

router.post("/quota/users/:id/waive-debt", ...quotaWaive, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const result = support.waiveUserTokenDebt(id, req.body, req.admin?.id);
    if (!result.idempotent_replay) {
      audit(req, "ai_token_debt_waived", {
        targetType: "ai_token_debt",
        targetId: id,
        detail: {
          quota_day: result.waiver.quota_day,
          waived_tokens: result.waiver.waived_tokens,
          debt_before_tokens: result.waiver.debt_before_tokens,
          debt_after_tokens: result.waiver.debt_after_tokens,
          reason: result.waiver.reason,
          idempotency_key: result.waiver.idempotency_key,
        },
      });
    }
    res.set("Cache-Control", "no-store");
    return res.status(result.idempotent_replay ? 200 : 201).json(result);
  } catch (error) {
    return next(error);
  }
});

export default router;
