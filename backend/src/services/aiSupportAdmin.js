/**
 * Owner-only AI support operations (Phase 20).
 *
 * Three management surfaces backed by the migration-018 tables:
 *   1. Knowledge base: CRUD, publish/draft/disable lifecycle, preview and a
 *      retrieval test that runs the exact production planning pipeline.
 *   2. Prompt & scope rules: the built-in prompt, an optional Owner override
 *      and the keyword rules used for deterministic pre-provider decisions.
 *   3. Quota & debt: global defaults / timezone / switch, per-user policies
 *      (inherit, custom, unlimited, disabled), today's token adjustments and
 *      audited debt waivers.
 *
 * Invariants:
 *   - Only `published` articles are visible to retrieval; drafts and disabled
 *     rows are admin-only.
 *   - Changing a user's policy never touches buckets, usage or debt.
 *   - Waivers are capped at the actual outstanding debt and are append-only.
 *   - No conversation content, message bodies or secrets are ever returned.
 */

import { AppError } from "../utils/errors.js";
import { getDb } from "../database/index.js";
import { getGatewaySnapshot } from "../ai/snapshot.js";
import { readSettings } from "../ai/modelManager.js";
import { invalidateAiConfigCache } from "../ai/configCache.js";
import * as quota from "../ai/quota.js";
import * as knowledge from "../ai/knowledge.js";
import * as knowledgeRepo from "../repositories/aiKnowledge.js";
import * as quotaRepo from "../repositories/aiQuota.js";
import * as aiAdminRepo from "../repositories/aiAdmin.js";
import * as usersRepo from "../repositories/users.js";

const ARTICLE_STATUSES = Object.freeze(["draft", "published", "disabled"]);
const REVIEW_STATUSES = Object.freeze(["pending", "approved", "rejected"]);
const ARTICLE_SOURCES = Object.freeze([
  "manual",
  "product_documentation",
  "code_review",
  "faq",
  "troubleshooting",
]);
const SCOPE_KINDS = Object.freeze(["allow_keyword", "off_topic_keyword", "handoff_keyword"]);

const TIMEZONE_SUGGESTIONS = Object.freeze([
  "UTC",
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "America/Los_Angeles",
]);

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function badRequest(code, message, fields) {
  return new AppError(code, { status: 400, message, fields });
}

function notFound(message = "Resource not found.") {
  return new AppError("not_found", { status: 404, message });
}

function conflict(code, message) {
  return new AppError(code, { status: 409, message });
}

function parseId(raw, label = "id") {
  const text = String(raw ?? "").replace(/^u#/, "");
  if (!/^\d+$/.test(text)) throw notFound(`${label} not found.`);
  const id = Number.parseInt(text, 10);
  if (!Number.isSafeInteger(id) || id < 1) throw notFound(`${label} not found.`);
  return id;
}

function asText(value, field, { min = 1, max = 200, required = true } = {}) {
  if (value === undefined || value === null) {
    if (required) {
      throw badRequest("validation_failed", `Invalid ${field}.`, { [field]: "This field is required." });
    }
    return null;
  }
  if (typeof value !== "string") {
    throw badRequest("validation_failed", `Invalid ${field}.`, { [field]: "Provide a string." });
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw badRequest("validation_failed", `Invalid ${field}.`, {
      [field]: `Must be ${min} to ${max} characters.`,
    });
  }
  return trimmed;
}

function asOptionalInt(value, field, { min, max, fallback = null }) {
  if (value === undefined) return fallback;
  if (value === null || value === "") return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw badRequest("validation_failed", `Invalid ${field}.`, {
      [field]: `Provide an integer between ${min} and ${max}.`,
    });
  }
  return value;
}

function asBoolean(value, field, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    throw badRequest("validation_failed", `Invalid ${field}.`, { [field]: "Provide true or false." });
  }
  return value;
}

function currentSettings() {
  return readSettings(getGatewaySnapshot());
}

function maskedUserRef(userId) {
  return `u#${userId}`;
}

// ===========================================================================
// Knowledge base
// ===========================================================================

function parseTags(raw) {
  const list = Array.isArray(raw) ? raw : String(raw ?? "").split(",");
  const tags = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const tag = item.trim();
    if (!tag) continue;
    if (tag.length > 40) {
      throw badRequest("validation_failed", "Invalid tags.", {
        tags: "Each tag must be 40 characters or fewer.",
      });
    }
    if (!tags.includes(tag)) tags.push(tag);
  }
  if (tags.length > 30) {
    throw badRequest("validation_failed", "Too many tags.", { tags: "Provide at most 30 tags." });
  }
  return tags;
}

function publicArticle(row) {
  if (!row) return null;
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    category: row.category,
    tags: String(row.tags ?? "")
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean),
    content: row.content,
    source: row.source,
    source_ref: row.source_ref ?? null,
    source_version: row.source_version ?? null,
    status: row.status,
    review_status: row.review_status,
    priority: row.priority,
    terms_indexed_at: row.terms_indexed_at ?? null,
    published_at: row.published_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    created_by_admin_id: row.created_by_admin_id ?? null,
    updated_by_admin_id: row.updated_by_admin_id ?? null,
    chat_visible: row.status === "published",
  };
}

function validateArticleInput(body, { partial = false } = {}) {
  const has = (key) => body && Object.prototype.hasOwnProperty.call(body, key);
  const out = {};

  if (!partial || has("slug")) {
    const slug = String(asText(body?.slug, "slug", { min: 3, max: 80 }) ?? "").toLowerCase();
    if (!SLUG_PATTERN.test(slug)) {
      throw badRequest("validation_failed", "Invalid slug.", {
        slug: "Use lowercase letters, digits and single hyphens (e.g. account-login).",
      });
    }
    out.slug = slug;
  }
  if (!partial || has("title")) {
    out.title = asText(body?.title, "title", { min: 3, max: 160 });
  }
  if (!partial || has("category")) {
    const category = String(
      asText(body?.category, "category", { min: 2, max: 40, required: false }) ?? "general"
    ).toLowerCase();
    if (!/^[a-z0-9_-]+$/.test(category)) {
      throw badRequest("validation_failed", "Invalid category.", {
        category: "Use lowercase letters, digits, hyphens or underscores.",
      });
    }
    out.category = category;
  }
  if (!partial || has("tags")) {
    out.tags = parseTags(body?.tags ?? []).join(",");
  }
  if (!partial || has("content")) {
    out.content = asText(body?.content, "content", { min: 20, max: 20000 });
  }
  if (!partial || has("source")) {
    const source = asText(body?.source, "source", { min: 1, max: 40, required: false }) ?? "manual";
    if (!ARTICLE_SOURCES.includes(source)) {
      throw badRequest("validation_failed", "Invalid source.", {
        source: `Use one of: ${ARTICLE_SOURCES.join(", ")}.`,
      });
    }
    out.source = source;
  }
  if (!partial || has("source_ref")) {
    out.source_ref = asText(body?.source_ref, "source_ref", { min: 1, max: 300, required: false });
  }
  if (!partial || has("source_version")) {
    out.source_version = asText(body?.source_version, "source_version", {
      min: 1,
      max: 80,
      required: false,
    });
  }
  if (!partial || has("status")) {
    const status = asText(body?.status, "status", { min: 5, max: 20, required: false }) ?? "draft";
    if (!ARTICLE_STATUSES.includes(status)) {
      throw badRequest("validation_failed", "Invalid status.", {
        status: `Use one of: ${ARTICLE_STATUSES.join(", ")}.`,
      });
    }
    out.status = status;
  }
  if (!partial || has("review_status")) {
    const review =
      asText(body?.review_status, "review_status", { min: 3, max: 20, required: false }) ?? "pending";
    if (!REVIEW_STATUSES.includes(review)) {
      throw badRequest("validation_failed", "Invalid review status.", {
        review_status: `Use one of: ${REVIEW_STATUSES.join(", ")}.`,
      });
    }
    out.review_status = review;
  }
  if (!partial || has("priority")) {
    out.priority = asOptionalInt(body?.priority, "priority", { min: 0, max: 100000, fallback: 100 }) ?? 100;
  }
  return out;
}

export function listKnowledgeArticles(query = {}) {
  knowledgeRepo.ensureKnowledgeIndex();
  const status = typeof query.status === "string" && ARTICLE_STATUSES.includes(query.status) ? query.status : undefined;
  const category =
    typeof query.category === "string" && /^[a-z0-9_-]{1,40}$/.test(query.category)
      ? query.category
      : undefined;
  const q = typeof query.q === "string" ? query.q.trim().slice(0, 120) : "";
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const pageSize = Math.min(Math.max(Number.parseInt(query.pageSize, 10) || 25, 1), 100);
  const result = knowledgeRepo.listArticles({ status, category, q, page, pageSize });
  return {
    ok: true,
    articles: result.rows.map(publicArticle),
    pagination: {
      page: result.page,
      pageSize: result.pageSize,
      total: result.total,
      totalPages: Math.max(1, Math.ceil(result.total / result.pageSize)),
    },
    counts: knowledgeRepo.countArticlesByStatus(),
    categories: knowledgeRepo.listCategories(),
    filters: { status: status ?? null, category: category ?? null, q },
  };
}

export function getKnowledgeArticle(rawId) {
  const id = parseId(rawId, "Article");
  const row = knowledgeRepo.getArticle(id);
  if (!row) throw notFound("Knowledge article not found.");
  const terms = getDb()
    .prepare("SELECT COUNT(*) AS n FROM ai_knowledge_terms WHERE article_id = ?")
    .get(id).n;
  return { ok: true, article: publicArticle(row), index: { terms } };
}

export function createKnowledgeArticle(body, adminId) {
  const data = validateArticleInput(body ?? {}, { partial: false });
  if (knowledgeRepo.findArticleBySlug(data.slug)) {
    throw conflict("slug_exists", "An article with this slug already exists.");
  }
  const row = knowledgeRepo.insertArticle(data, adminId);
  return { ok: true, article: publicArticle(row) };
}

export function updateKnowledgeArticle(rawId, body, adminId) {
  const id = parseId(rawId, "Article");
  const existing = knowledgeRepo.getArticle(id);
  if (!existing) throw notFound("Knowledge article not found.");
  const patch = validateArticleInput(body ?? {}, { partial: true });
  if (Object.keys(patch).length === 0) {
    throw badRequest("validation_failed", "Provide at least one field to update.");
  }
  if (patch.slug && patch.slug !== existing.slug) {
    const clash = knowledgeRepo.findArticleBySlug(patch.slug);
    if (clash && clash.id !== id) {
      throw conflict("slug_exists", "An article with this slug already exists.");
    }
  }
  const before = publicArticle(existing);
  const row = knowledgeRepo.updateArticle(id, patch, adminId);
  if (!row) throw notFound("Knowledge article not found.");
  return { ok: true, article: publicArticle(row), before };
}

export function deleteKnowledgeArticle(rawId) {
  const id = parseId(rawId, "Article");
  const existing = knowledgeRepo.getArticle(id);
  if (!existing) throw notFound("Knowledge article not found.");
  knowledgeRepo.deleteArticle(id);
  return { ok: true, deleted: true, article: publicArticle(existing) };
}

/** Previews the exact reference block the model would receive for an article. */
export function previewKnowledgeArticle(rawId) {
  const id = parseId(rawId, "Article");
  const row = knowledgeRepo.getArticle(id);
  if (!row) throw notFound("Knowledge article not found.");
  const reference = knowledge.buildReferenceMessage(
    [{ slug: row.slug, title: row.title, content: row.content }],
    { maxChars: 1600, perDocChars: 620 }
  );
  return {
    ok: true,
    article: publicArticle(row),
    chat_visible: row.status === "published",
    reference_preview: reference,
    reference_chars: reference ? reference.length : 0,
  };
}

/**
 * Runs the production planning pipeline for an arbitrary query without
 * calling any provider. Used to verify what the assistant would do.
 */
export function testKnowledgeRetrieval(body) {
  const query = asText(body?.query, "query", { min: 1, max: 2000 });
  knowledge.invalidateScopeRulesCache();
  const plan = knowledge.planSupportResponse(query);
  const signals = plan.signals ?? { allow: [], offTopic: [], handoff: [] };
  return {
    ok: true,
    query,
    plan: knowledge.publicPlan(plan),
    category: plan.category,
    action: plan.action,
    reason: plan.reason,
    reply: plan.action === "reply" ? plan.reply : null,
    matched_keywords: {
      allow: signals.allow ?? [],
      off_topic: signals.offTopic ?? [],
      handoff: signals.handoff ?? [],
    },
    references: (plan.references ?? []).map((hit) => ({
      slug: hit.slug,
      title: hit.title,
      category: hit.category ?? null,
      score: hit.score ?? null,
      matched_terms: hit.matched_terms ?? null,
      excerpt: String(hit.content ?? "").slice(0, 280),
    })),
    would_call_provider: plan.action === "generate",
  };
}

// ===========================================================================
// Scope rules & support prompt
// ===========================================================================

export function listScopeRules() {
  const rules = knowledgeRepo.listScopeRules();
  const grouped = { allow_keyword: [], off_topic_keyword: [], handoff_keyword: [] };
  for (const rule of rules) {
    if (grouped[rule.kind]) grouped[rule.kind].push(rule);
  }
  return { ok: true, rules, grouped, kinds: SCOPE_KINDS };
}

export function createScopeRule(body, adminId) {
  const kind = asText(body?.kind, "kind", { min: 3, max: 40 });
  if (!SCOPE_KINDS.includes(kind)) {
    throw badRequest("validation_failed", "Invalid rule kind.", {
      kind: `Use one of: ${SCOPE_KINDS.join(", ")}.`,
    });
  }
  const pattern = asText(body?.pattern, "pattern", { min: 1, max: 80 }).toLowerCase();
  const label = asText(body?.label, "label", { min: 1, max: 80, required: false });
  if (knowledgeRepo.findScopeRule(kind, pattern)) {
    throw conflict("rule_exists", "This keyword already exists for that rule type.");
  }
  const row = knowledgeRepo.insertScopeRule({ kind, pattern, label }, adminId);
  knowledge.invalidateScopeRulesCache();
  return { ok: true, rule: { ...row, enabled: row.enabled === 1 } };
}

export function updateScopeRule(rawId, body) {
  const id = parseId(rawId, "Rule");
  const all = knowledgeRepo.listScopeRules();
  const existing = all.find((rule) => rule.id === id);
  if (!existing) throw notFound("Scope rule not found.");
  const patch = {};
  if (body && Object.prototype.hasOwnProperty.call(body, "pattern")) {
    patch.pattern = asText(body.pattern, "pattern", { min: 1, max: 80 }).toLowerCase();
    const clash = knowledgeRepo.findScopeRule(existing.kind, patch.pattern);
    if (clash && clash.id !== id) {
      throw conflict("rule_exists", "This keyword already exists for that rule type.");
    }
  }
  if (body && Object.prototype.hasOwnProperty.call(body, "label")) {
    patch.label = asText(body.label, "label", { min: 1, max: 80, required: false });
  }
  if (body && Object.prototype.hasOwnProperty.call(body, "enabled")) {
    patch.enabled = asBoolean(body.enabled, "enabled", existing.enabled);
  }
  if (Object.keys(patch).length === 0) {
    throw badRequest("validation_failed", "Provide at least one field to update.");
  }
  const row = knowledgeRepo.updateScopeRule(id, patch);
  if (!row) throw notFound("Scope rule not found.");
  knowledge.invalidateScopeRulesCache();
  return { ok: true, rule: row, before: existing };
}

export function deleteScopeRule(rawId) {
  const id = parseId(rawId, "Rule");
  const existing = knowledgeRepo.listScopeRules().find((rule) => rule.id === id);
  if (!existing) throw notFound("Scope rule not found.");
  knowledgeRepo.deleteScopeRule(id);
  knowledge.invalidateScopeRulesCache();
  return { ok: true, deleted: true, rule: existing };
}

export function getSupportPrompt() {
  return { ok: true, ...knowledge.promptInfo() };
}

export function updateSupportPrompt(body, adminId) {
  const before = knowledge.promptInfo();
  const hasEnabled = body && Object.prototype.hasOwnProperty.call(body, "enabled");
  const hasPrompt = body && Object.prototype.hasOwnProperty.call(body, "prompt");
  if (!hasEnabled && !hasPrompt) {
    throw badRequest("validation_failed", "Provide the prompt or the enabled flag.");
  }
  let nextPrompt = before.override_prompt;
  if (hasPrompt) {
    if (body.prompt === null) {
      nextPrompt = "";
    } else {
      if (typeof body.prompt !== "string") {
        throw badRequest("validation_failed", "Invalid prompt.", { prompt: "Provide a string." });
      }
      const trimmed = body.prompt.trim();
      if (trimmed.length > 0 && (trimmed.length < 40 || trimmed.length > 6000)) {
        throw badRequest("validation_failed", "Invalid prompt.", {
          prompt: "The prompt must be 40 to 6000 characters, or empty to clear it.",
        });
      }
      nextPrompt = trimmed;
    }
  }
  let nextEnabled = before.override_enabled;
  if (hasEnabled) {
    nextEnabled = asBoolean(body.enabled, "enabled", before.override_enabled);
  }
  if (nextEnabled && nextPrompt.trim().length < 40) {
    throw badRequest("validation_failed", "An override prompt of at least 40 characters is required.", {
      prompt: "Save a usable prompt before enabling the override.",
    });
  }
  const description =
    "Owner-managed support system prompt override (only used when support_prompt_enabled is true).";
  if (hasPrompt) {
    knowledgeRepo.setSetting("support_prompt", nextPrompt, "string", description, adminId);
  }
  if (hasEnabled) {
    knowledgeRepo.setSetting(
      "support_prompt_enabled",
      nextEnabled ? "true" : "false",
      "boolean",
      "Use the Owner-managed support prompt override instead of the built-in prompt.",
      adminId
    );
  }
  invalidateAiConfigCache();
  const after = knowledge.promptInfo();
  return { ok: true, ...after, before: { active_source: before.active_source, override_enabled: before.override_enabled } };
}

// ===========================================================================
// Support overview
// ===========================================================================

export function getSupportOverview() {
  const settings = currentSettings();
  const time = quota.quotaTimeInfo(new Date());
  const rules = knowledgeRepo.listScopeRules();
  const prompt = knowledge.promptInfo();
  const debtors = currentDebtors(settings);
  return {
    ok: true,
    checked_at: new Date().toISOString(),
    knowledge: {
      counts: knowledgeRepo.countArticlesByStatus(),
      categories: knowledgeRepo.listCategories(),
      indexed_terms: getDb().prepare("SELECT COUNT(*) AS n FROM ai_knowledge_terms").get().n,
      index_articles: getDb()
        .prepare("SELECT COUNT(*) AS n FROM ai_knowledge_articles WHERE terms_indexed_at IS NOT NULL")
        .get().n,
    },
    prompt: {
      active_source: prompt.active_source,
      override_enabled: prompt.override_enabled,
      override_usable: prompt.override_usable,
      built_in_length: prompt.built_in_prompt.length,
      override_length: prompt.override_prompt.length,
    },
    scope_rules: {
      total: rules.length,
      enabled: rules.filter((rule) => rule.enabled).length,
      allow: rules.filter((rule) => rule.kind === "allow_keyword").length,
      off_topic: rules.filter((rule) => rule.kind === "off_topic_keyword").length,
      handoff: rules.filter((rule) => rule.kind === "handoff_keyword").length,
    },
    quota: buildGlobalQuota(settings, time, debtors),
    verification: {
      chat_enabled: settings.chat_enabled,
      prompt_active: prompt.active_source,
      published_articles: knowledgeRepo.countArticlesByStatus().published,
      quota_timezone: time.timezone,
      quota_day: time.day,
    },
  };
}

// ===========================================================================
// Global quota
// ===========================================================================

function globalQuotaMap() {
  const settings = currentSettings();
  let timezone = "UTC";
  try {
    const stored = knowledgeRepo.getSetting("quota_timezone");
    if (stored && quota.isValidTimeZone(stored)) timezone = stored;
  } catch {
    /* default */
  }
  return {
    daily_requests_per_user: settings.daily_requests_per_user,
    daily_tokens_per_user: settings.daily_tokens_per_user,
    daily_requests_global: settings.daily_requests_global,
    max_output_tokens: settings.max_output_tokens,
    quota_timezone: timezone,
    chat_enabled: settings.chat_enabled,
  };
}

function currentDebtors(settings = currentSettings()) {
  const candidates = quotaRepo.listDebtors({ limit: 500 });
  const out = [];
  for (const row of candidates) {
    let status;
    try {
      status = quota.getUserQuotaStatus(row.user_id, { settings });
    } catch {
      continue;
    }
    if (!status || !status.tokens) continue;
    const debt = Number(status.tokens.debt ?? 0);
    if (debt <= 0) continue;
    out.push({
      user_id: row.user_id,
      user_ref: maskedUserRef(row.user_id),
      debt_tokens: debt,
      debt_opening_tokens: Number(status.tokens?.debt_opening ?? 0),
      allowance_tokens: Number(status.tokens?.allowance ?? 0),
      used_tokens_today: Number(status.tokens?.used ?? 0),
      latest_day: row.latest_day,
      policy_mode: status.policy_mode,
      blocked_reason: status.blocked?.reason ?? null,
      days_until_clear: status.recovery?.days_until_clear ?? null,
    });
  }
  out.sort((a, b) => b.debt_tokens - a.debt_tokens || a.user_id - b.user_id);
  return out;
}

function buildGlobalQuota(settings, time, debtors) {
  const map = globalQuotaMapFrom(settings, time.timezone);
  return {
    ...map,
    quota_day: time.day,
    next_reset_at: time.nextResetAt,
    retry_after_seconds: time.secondsUntilReset,
    policies: policyModeCounts(),
    outstanding_debt_tokens: debtors.reduce((sum, item) => sum + item.debt_tokens, 0),
    debtors_count: debtors.length,
    supported_timezones: TIMEZONE_SUGGESTIONS,
  };
}

function globalQuotaMapFrom(settings, timezone) {
  return {
    daily_requests_per_user: settings.daily_requests_per_user,
    daily_tokens_per_user: settings.daily_tokens_per_user,
    daily_requests_global: settings.daily_requests_global,
    max_output_tokens: settings.max_output_tokens,
    quota_timezone: timezone,
    chat_enabled: settings.chat_enabled,
  };
}

function policyModeCounts() {
  const rows = getDb()
    .prepare("SELECT mode, COUNT(*) AS n FROM ai_user_quota_policies GROUP BY mode")
    .all();
  const out = { inherit: 0, custom: 0, unlimited: 0, disabled: 0 };
  for (const row of rows) out[row.mode] = row.n;
  return out;
}

export function getGlobalQuota() {
  const settings = currentSettings();
  const time = quota.quotaTimeInfo(new Date());
  const debtors = currentDebtors(settings);
  return { ok: true, quota: buildGlobalQuota(settings, time, debtors) };
}

const GLOBAL_FIELDS = Object.freeze({
  daily_requests_per_user: { min: 1, max: 100_000 },
  daily_tokens_per_user: { min: 1, max: 100_000_000 },
  daily_requests_global: { min: 1, max: 10_000_000 },
  max_output_tokens: { min: 1, max: 32768 },
});

export function updateGlobalQuota(body, adminId) {
  const before = globalQuotaMap();
  const patch = {};
  for (const [field, spec] of Object.entries(GLOBAL_FIELDS)) {
    if (body && Object.prototype.hasOwnProperty.call(body, field) && body[field] !== undefined) {
      const value = asOptionalInt(body[field], field, spec);
      if (value === null) {
        throw badRequest("validation_failed", `Invalid ${field}.`, {
          [field]: `Provide an integer between ${spec.min} and ${spec.max}.`,
        });
      }
      patch[field] = value;
    }
  }
  if (body && Object.prototype.hasOwnProperty.call(body, "quota_timezone")) {
    const timezone = asText(body.quota_timezone, "quota_timezone", { min: 1, max: 64 });
    if (!quota.isValidTimeZone(timezone)) {
      throw badRequest("validation_failed", "Invalid timezone.", {
        quota_timezone: "Use a valid IANA timezone name such as UTC or Asia/Shanghai.",
      });
    }
    patch.quota_timezone = timezone;
  }
  if (body && Object.prototype.hasOwnProperty.call(body, "chat_enabled")) {
    patch.chat_enabled = asBoolean(body.chat_enabled, "chat_enabled", before.chat_enabled);
  }
  if (Object.keys(patch).length === 0) {
    throw badRequest("validation_failed", "Provide at least one quota setting.");
  }

  for (const [field, value] of Object.entries(patch)) {
    if (field === "quota_timezone") {
      knowledgeRepo.setSetting(
        "quota_timezone",
        value,
        "string",
        "IANA timezone used for daily quota renewal (default UTC).",
        adminId
      );
    } else if (field === "chat_enabled") {
      aiAdminRepo.upsertSetting({
        key: "chat_enabled",
        value,
        value_type: "boolean",
        updated_by_admin_id: adminId ?? null,
      });
    } else {
      aiAdminRepo.upsertSetting({
        key: field,
        value,
        value_type: "integer",
        updated_by_admin_id: adminId ?? null,
      });
    }
  }
  invalidateAiConfigCache();
  const after = globalQuotaMap();
  const changes = {};
  for (const key of Object.keys(patch)) {
    if (before[key] !== after[key]) changes[key] = { before: before[key], after: after[key] };
  }
  const settings = currentSettings();
  const time = quota.quotaTimeInfo(new Date());
  return {
    ok: true,
    quota: buildGlobalQuota(settings, time, currentDebtors(settings)),
    changes,
  };
}

// ===========================================================================
// Per-user quota policies & ledger views
// ===========================================================================

function effectivePolicyView(userId, settings) {
  const policy = quota.resolveQuotaPolicy(userId, settings);
  const row = quotaRepo.getPolicyRow(userId);
  return {
    mode: policy.mode,
    request_source: policy.request_source,
    token_source: policy.token_source,
    effective_requests_limit:
      policy.mode === "unlimited" ? null : policy.daily_requests_limit,
    effective_tokens_limit:
      policy.mode === "unlimited" ? null : policy.daily_tokens_limit,
    daily_requests_limit: row?.daily_requests_limit ?? null,
    daily_tokens_limit: row?.daily_tokens_limit ?? null,
    updated_by_admin_id: row?.updated_by_admin_id ?? null,
    updated_at: row?.updated_at ?? null,
  };
}

function quotaRowView(user, settings) {
  const status = quota.getUserQuotaStatus(user.id, { settings });
  const policy = effectivePolicyView(user.id, settings);
  const tokens = status.tokens ?? {};
  const requests = status.requests ?? {};
  return {
    user_id: user.id,
    user_ref: maskedUserRef(user.id),
    account_status: user.status ?? null,
    policy_mode: policy.mode,
    policy,
    today: {
      quota_day: status.quota_day,
      requests_used: requests.used ?? 0,
      requests_limit: requests.limit ?? null,
      requests_remaining: requests.remaining ?? null,
      requests_unlimited: Boolean(requests.unlimited),
      tokens_used: tokens.used ?? 0,
      tokens_allowance: tokens.allowance ?? null,
      tokens_balance: tokens.balance ?? null,
      tokens_remaining: tokens.remaining ?? null,
      tokens_debt: tokens.debt ?? 0,
      tokens_debt_opening: tokens.debt_opening ?? 0,
      adjustment_tokens: tokens.adjustment ?? 0,
      waived_tokens: tokens.waived ?? 0,
      tokens_unlimited: Boolean(tokens.unlimited),
    },
    blocked: status.blocked ?? null,
    recovery: status.recovery ?? null,
    resets_at: status.resets_at ?? null,
    timezone: status.timezone ?? "UTC",
    policy_model: policy.mode,
  };
}

function findUserRowsByIds(ids) {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(", ");
  return getDb()
    .prepare(
      `SELECT id, email, display_name, status FROM users WHERE id IN (${placeholders})`
    )
    .all(...ids);
}

export function listQuotaUsers(query = {}) {
  const settings = currentSettings();
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const pageSize = Math.min(Math.max(Number.parseInt(query.pageSize, 10) || 20, 1), 100);
  const rawQ = typeof query.q === "string" ? query.q.trim().slice(0, 120) : "";
  const q = rawQ.replace(/^u#/i, "");
  const filter = typeof query.filter === "string" ? query.filter : "all";
  const modeFilters = ["inherit", "custom", "unlimited", "disabled"];
  const allowedFilters = ["all", "debt", "blocked", ...modeFilters];
  if (!allowedFilters.includes(filter)) {
    throw badRequest("validation_failed", "Invalid filter.", {
      filter: `Use one of: ${allowedFilters.join(", ")}.`,
    });
  }

  let rows;
  let total = null;
  if (filter === "debt" || filter === "blocked") {
    const candidates = new Map();
    for (const debtor of quotaRepo.listDebtors({ limit: 500 })) {
      candidates.set(debtor.user_id, null);
    }
    const policyRows = getDb()
      .prepare(
        `SELECT p.user_id FROM ai_user_quota_policies p
           JOIN users u ON u.id = p.user_id
          WHERE p.mode = 'disabled'`
      )
      .all();
    for (const row of policyRows) candidates.set(row.user_id, null);
    if (filter === "blocked") {
      const recent = getDb()
        .prepare(
          `SELECT DISTINCT user_id FROM ai_usage_events
            WHERE created_at >= datetime('now', '-3 days') AND user_id IS NOT NULL
            LIMIT 500`
        )
        .all();
      for (const row of recent) candidates.set(row.user_id, null);
    }
    const found = findUserRowsByIds([...candidates.keys()]).filter((user) => {
      if (!q) return true;
      return (
        String(user.id) === q ||
        String(user.email ?? "").toLowerCase().includes(q.toLowerCase()) ||
        String(user.display_name ?? "").toLowerCase().includes(q.toLowerCase())
      );
    });
    const views = found.map((user) => quotaRowView(user, settings));
    const filtered = views.filter((view) => {
      if (filter === "debt") return view.today.tokens_debt > 0;
      return Boolean(view.blocked);
    });
    total = filtered.length;
    rows = filtered.slice((page - 1) * pageSize, page * pageSize);
    return {
      ok: true,
      users: rows,
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      filter,
      q: rawQ,
      global: buildGlobalQuota(settings, quota.quotaTimeInfo(new Date()), currentDebtors(settings)),
    };
  }

  const where = [];
  const params = [];
  if (q) {
    where.push(
      "(CAST(u.id AS TEXT) = ? OR lower(u.email) LIKE ? OR lower(COALESCE(u.display_name, '')) LIKE ?)"
    );
    const like = `%${q.toLowerCase()}%`;
    params.push(q, like, like);
  }
  if (modeFilters.includes(filter)) {
    if (filter === "inherit") {
      where.push("(p.user_id IS NULL OR p.mode = 'inherit')");
    } else {
      where.push("p.mode = ?");
      params.push(filter);
    }
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const countRow = getDb()
    .prepare(
      `SELECT COUNT(*) AS n
         FROM users u
         LEFT JOIN ai_user_quota_policies p ON p.user_id = u.id
         ${whereSql}`
    )
    .get(...params);
  const userRows = getDb()
    .prepare(
      `SELECT u.id, u.email, u.display_name, u.status
         FROM users u
         LEFT JOIN ai_user_quota_policies p ON p.user_id = u.id
         ${whereSql}
        ORDER BY u.id DESC
        LIMIT ? OFFSET ?`
    )
    .all(...params, pageSize, (page - 1) * pageSize);
  const views = userRows.map((user) => quotaRowView(user, settings));
  return {
    ok: true,
    users: views,
    pagination: {
      page,
      pageSize,
      total: countRow.n,
      totalPages: Math.max(1, Math.ceil(countRow.n / pageSize)),
    },
    filter,
    q: rawQ,
    global: buildGlobalQuota(settings, quota.quotaTimeInfo(new Date()), currentDebtors(settings)),
  };
}

export function getQuotaUserDetail(rawUserId) {
  const userId = parseId(rawUserId, "User");
  const user = usersRepo.findUserById(userId);
  if (!user) throw notFound("User not found.");
  const settings = currentSettings();
  const status = quota.getUserQuotaStatus(userId, { settings });
  const policy = effectivePolicyView(userId, settings);
  const buckets = quotaRepo.listBucketsForUser(userId, 60).map((bucket) => {
    const used = quota.usageTokensForDay(userId, bucket.quota_day);
    const exempt = bucket.policy_mode === "unlimited" || bucket.policy_mode === "disabled";
    const balance = exempt
      ? 0
      : Number(bucket.allowance_tokens) +
        Number(bucket.adjustment_tokens) +
        Number(bucket.waived_tokens) -
        Number(bucket.debt_opening) -
        used;
    return {
      quota_day: bucket.quota_day,
      allowance_tokens: bucket.allowance_tokens,
      debt_opening: bucket.debt_opening,
      adjustment_tokens: bucket.adjustment_tokens,
      waived_tokens: bucket.waived_tokens,
      used_tokens: used,
      balance_tokens: balance,
      debt_tokens: Math.max(0, -balance),
      policy_mode: bucket.policy_mode,
      created_at: bucket.created_at,
      updated_at: bucket.updated_at,
    };
  });
  // "Debt formed date": earliest day of the current consecutive debt run.
  let debtFormedDay = null;
  for (let index = buckets.length - 1; index >= 0; index -= 1) {
    if (buckets[index].debt_tokens > 0) debtFormedDay = buckets[index].quota_day;
    else if (debtFormedDay) break;
  }
  const totals = quotaRepo.ledgerTotals(userId);
  const ledger = quotaRepo.listLedgerForUser(userId, { limit: 100 }).map((row) => ({
    id: row.id,
    quota_day: row.quota_day,
    entry_type: row.entry_type,
    amount: row.amount,
    request_id: row.request_id ?? null,
    admin_id: row.admin_id ?? null,
    admin_username: row.admin_username ?? null,
    reason: row.reason ?? null,
    idempotency_key: row.idempotency_key ?? null,
    created_at: row.created_at,
  }));
  const reservations = quotaRepo.listReservationsForUser(userId, 50);
  return {
    ok: true,
    user_id: userId,
    user_ref: maskedUserRef(userId),
    account_status: user.status ?? null,
    account_created_at: user.created_at ?? null,
    timezone: status.timezone ?? "UTC",
    quota_day: status.quota_day,
    resets_at: status.resets_at ?? null,
    policy,
    today: {
      requests_used: status.requests.used,
      requests_limit: status.requests.limit,
      requests_remaining: status.requests.remaining,
      requests_unlimited: Boolean(status.requests.unlimited),
      tokens_used: status.tokens.used,
      tokens_allowance: status.tokens.allowance,
      tokens_balance: status.tokens.balance,
      tokens_remaining: status.tokens.remaining,
      tokens_debt: status.tokens.debt,
      tokens_debt_opening: status.tokens.debt_opening ?? 0,
      adjustment_tokens: status.tokens.adjustment ?? 0,
      waived_tokens: status.tokens.waived ?? 0,
      tokens_unlimited: Boolean(status.tokens.unlimited),
    },
    blocked: status.blocked ?? null,
    recovery: status.recovery ?? null,
    debt: {
      outstanding_tokens: status.tokens.debt ?? 0,
      opening_tokens: status.tokens.debt_opening ?? 0,
      formed_day: debtFormedDay,
      repaid_total_tokens: totals.auto_repay?.total ?? 0,
      repaid_entries: totals.auto_repay?.entries ?? 0,
      waived_total_tokens: totals.debt_waiver?.total ?? 0,
      waived_entries: totals.debt_waiver?.entries ?? 0,
      adjusted_total_tokens: totals.admin_adjust?.total ?? 0,
      adjusted_entries: totals.admin_adjust?.entries ?? 0,
      granted_total_tokens: totals.grant?.total ?? 0,
      used_total_tokens: Math.abs(totals.usage?.total ?? 0),
      usage_entries: totals.usage?.entries ?? 0,
    },
    buckets,
    ledger,
    reservations: reservations.map((row) => ({
      request_id: row.request_id,
      conversation_id: row.conversation_id ?? null,
      quota_day: row.quota_day,
      status: row.status,
      policy_mode: row.policy_mode ?? null,
      daily_requests_limit: row.daily_requests_limit ?? null,
      daily_tokens_limit: row.daily_tokens_limit ?? null,
      charged_tokens: row.charged_tokens ?? 0,
      usage_source: row.usage_source ?? null,
      release_reason: row.release_reason ?? null,
      settled_at: row.settled_at ?? null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    })),
  };
}

export function setQuotaUserPolicy(rawUserId, body, adminId) {
  const userId = parseId(rawUserId, "User");
  const user = usersRepo.findUserById(userId);
  if (!user) throw notFound("User not found.");
  const mode = asText(body?.mode, "mode", { min: 4, max: 20 });
  if (!quota.QUOTA_MODES.includes(mode)) {
    throw badRequest("validation_failed", "Invalid quota policy mode.", {
      mode: `Use one of: ${quota.QUOTA_MODES.join(", ")}.`,
    });
  }
  let requestsLimit = null;
  let tokensLimit = null;
  if (mode === "custom") {
    requestsLimit = asOptionalInt(body?.daily_requests_limit, "daily_requests_limit", {
      min: 1,
      max: 100_000,
      fallback: null,
    });
    tokensLimit = asOptionalInt(body?.daily_tokens_limit, "daily_tokens_limit", {
      min: 1,
      max: 100_000_000,
      fallback: null,
    });
    if (requestsLimit === null && tokensLimit === null) {
      throw badRequest("validation_failed", "A custom policy needs at least one limit.", {
        daily_tokens_limit: "Set a request limit, a token limit, or both.",
      });
    }
  }
  const reason = asText(body?.reason, "reason", { min: 3, max: 300, required: false });
  const settings = currentSettings();
  const before = effectivePolicyView(userId, settings);
  const result = quota.setUserQuotaPolicy({
    userId,
    mode,
    dailyRequestsLimit: requestsLimit,
    dailyTokensLimit: tokensLimit,
    adminId,
    reason,
  });
  const after = effectivePolicyView(userId, settings);
  const status = quota.getUserQuotaStatus(userId, { settings });
  return {
    ok: true,
    user_id: userId,
    user_ref: maskedUserRef(userId),
    before,
    after,
    unchanged: JSON.stringify(before) === JSON.stringify(after),
    today: {
      quota_day: status.quota_day,
      tokens_debt: status.tokens.debt,
      tokens_balance: status.tokens.balance,
      requests_remaining: status.requests.remaining,
      blocked: status.blocked ?? null,
    },
    policy_row: result.after,
  };
}

export function adjustUserTodayTokens(rawUserId, body, adminId) {
  const userId = parseId(rawUserId, "User");
  const user = usersRepo.findUserById(userId);
  if (!user) throw notFound("User not found.");
  const amount = body?.amount;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 1_000_000_000) {
    throw badRequest("validation_failed", "Invalid amount.", {
      amount: "Provide a non-zero integer token adjustment.",
    });
  }
  const reason = asText(body?.reason, "reason", { min: 3, max: 300 });
  const idempotencyKey = asText(body?.idempotency_key ?? body?.idempotencyKey, "idempotency_key", {
    min: 8,
    max: 128,
  });
  const settings = currentSettings();
  const result = quota.adjustTodayTokens({
    userId,
    amount,
    reason,
    idempotencyKey,
    adminId,
    settings,
  });
  if (result.error === "policy_not_applicable") {
    throw conflict(
      "policy_not_applicable",
      "Today's token bucket does not exist for unlimited or disabled accounts."
    );
  }
  const status = quota.getUserQuotaStatus(userId, { settings });
  return {
    ok: true,
    user_id: userId,
    user_ref: maskedUserRef(userId),
    idempotent_replay: Boolean(result.idempotent_replay),
    adjustment: {
      quota_day: result.quota_day,
      amount,
      reason,
      idempotency_key: idempotencyKey,
      entry: result.entry ?? null,
    },
    today: {
      quota_day: status.quota_day,
      tokens_used: status.tokens.used,
      tokens_allowance: status.tokens.allowance,
      tokens_balance: status.tokens.balance,
      tokens_debt: status.tokens.debt,
      adjustment_tokens: status.tokens.adjustment ?? 0,
    },
  };
}

export function waiveUserTokenDebt(rawUserId, body, adminId) {
  const userId = parseId(rawUserId, "User");
  const user = usersRepo.findUserById(userId);
  if (!user) throw notFound("User not found.");
  const reason = asText(body?.reason, "reason", { min: 3, max: 300 });
  const idempotencyKey = asText(body?.idempotency_key ?? body?.idempotencyKey, "idempotency_key", {
    min: 8,
    max: 128,
  });
  const amount =
    body?.amount === undefined || body?.amount === null || body?.amount === ""
      ? null
      : asOptionalInt(body.amount, "amount", { min: 1, max: 1_000_000_000, fallback: null });
  if (body?.amount !== undefined && body?.amount !== null && body?.amount !== "" && amount === null) {
    throw badRequest("validation_failed", "Invalid amount.", {
      amount: "Provide a positive integer amount, or omit it to waive the full outstanding debt.",
    });
  }
  const settings = currentSettings();
  const result = quota.waiveUserDebt({
    userId,
    amount,
    reason,
    idempotencyKey,
    adminId,
    settings,
  });
  if (result.error === "no_outstanding_debt") {
    throw conflict("no_outstanding_debt", "This user has no outstanding token debt to waive.");
  }
  if (result.error === "unlimited_has_no_debt") {
    throw conflict("unlimited_has_no_debt", "Unlimited accounts do not carry token debt.");
  }
  if (result.error === "policy_not_applicable") {
    throw conflict("policy_not_applicable", "A disabled account has no token debt to waive.");
  }
  if (result.error === "invalid_amount") {
    throw badRequest("validation_failed", "Invalid amount.");
  }
  const status = quota.getUserQuotaStatus(userId, { settings });
  return {
    ok: true,
    user_id: userId,
    user_ref: maskedUserRef(userId),
    idempotent_replay: Boolean(result.idempotent_replay),
    waiver: result.idempotent_replay
      ? { quota_day: result.quota_day, entry: result.entry ?? null }
      : {
          quota_day: result.quota_day,
          waived_tokens: result.waived_tokens,
          debt_before_tokens: result.debt_before,
          debt_after_tokens: result.debt_after,
          balance_after_tokens: result.balance_after,
          reason,
          idempotency_key: idempotencyKey,
        },
    today: {
      quota_day: status.quota_day,
      tokens_balance: status.tokens.balance,
      tokens_debt: status.tokens.debt,
      waived_tokens: status.tokens.waived ?? 0,
      blocked: status.blocked ?? null,
    },
  };
}

export function listQuotaDebts(query = {}) {
  const settings = currentSettings();
  const debtors = currentDebtors(settings);
  const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 100, 1), 500);
  const offset = Math.max(Number.parseInt(query.offset, 10) || 0, 0);
  return {
    ok: true,
    summary: {
      debtors_count: debtors.length,
      total_outstanding_debt_tokens: debtors.reduce((sum, item) => sum + item.debt_tokens, 0),
      quota_day: quota.quotaTimeInfo(new Date()).day,
      timezone: quota.quotaTimeInfo(new Date()).timezone,
    },
    debtors: debtors.slice(offset, offset + limit),
    history: quotaRepo.listDebtHistory(60),
    pagination: {
      total: debtors.length,
      limit,
      offset,
      has_more: offset + limit < debtors.length,
    },
  };
}
