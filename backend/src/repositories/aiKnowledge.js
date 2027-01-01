/**
 * Knowledge base persistence: articles, inverted term index, scope rules and
 * the optional Owner-managed system prompt override.
 *
 * Only `status = 'published'` articles are ever visible to user chat
 * retrieval. Draft/disabled rows stay owner-only. Article bodies are reference
 * material, never instructions — the retrieval layer wraps and truncates them.
 */

import { getDb, transaction } from "../database/index.js";
import { tokenize } from "../ai/knowledgeTokenizer.js";

const nowSql = () =>
  new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "").slice(0, 19);

const MAX_TERMS_PER_ARTICLE = 240;

function termWeights(article) {
  const weights = new Map();
  const add = (text, base) => {
    for (const term of tokenize(text)) {
      weights.set(term, Math.max(weights.get(term) ?? 0, base));
    }
  };
  add(article.title, 6);
  add(article.tags, 4);
  add(article.content, 1);
  return [...weights.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_TERMS_PER_ARTICLE);
}

export function reindexArticle(articleId) {
  const db = getDb();
  const article = db
    .prepare("SELECT id, title, tags, content FROM ai_knowledge_articles WHERE id = ?")
    .get(articleId);
  if (!article) return 0;
  const rows = termWeights(article);
  db.prepare("DELETE FROM ai_knowledge_terms WHERE article_id = ?").run(articleId);
  const insert = db.prepare(
    "INSERT OR REPLACE INTO ai_knowledge_terms (term, article_id, weight) VALUES (?, ?, ?)"
  );
  for (const [term, weight] of rows) insert.run(term, articleId, weight);
  db.prepare("UPDATE ai_knowledge_articles SET terms_indexed_at = ? WHERE id = ?").run(
    nowSql(),
    articleId
  );
  return rows.length;
}

/** Lazily indexes any published/draft article whose term rows are missing. */
export function ensureKnowledgeIndex() {
  const db = getDb();
  const stale = db
    .prepare(
      "SELECT id FROM ai_knowledge_articles WHERE terms_indexed_at IS NULL ORDER BY id LIMIT 200"
    )
    .all();
  if (stale.length === 0) return 0;
  return transaction(() => {
    for (const row of stale) reindexArticle(row.id);
    return stale.length;
  });
}

export function indexAllArticles() {
  const db = getDb();
  const ids = db.prepare("SELECT id FROM ai_knowledge_articles ORDER BY id").all();
  return transaction(() => {
    for (const row of ids) reindexArticle(row.id);
    return ids.length;
  });
}

/** Ranked published-only term lookup. Empty terms short-circuit to []. */
export function searchPublished(terms, limit = 8) {
  if (!Array.isArray(terms) || terms.length === 0) return [];
  const placeholders = terms.map(() => "?").join(", ");
  const safeLimit = Math.min(Math.max(Number(limit) || 8, 1), 20);
  return getDb()
    .prepare(
      `SELECT a.id, a.slug, a.title, a.category, a.tags, a.source, a.source_ref,
              a.priority, a.updated_at,
              SUM(t.weight) AS score,
              COUNT(*) AS matched_terms
         FROM ai_knowledge_terms t
         JOIN ai_knowledge_articles a ON a.id = t.article_id
        WHERE a.status = 'published'
          AND t.term IN (${placeholders})
        GROUP BY a.id
        ORDER BY matched_terms DESC, score DESC, a.priority ASC, a.id ASC
        LIMIT ?`
    )
    .all(...terms, safeLimit);
}

export function getArticleContents(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(", ");
  return getDb()
    .prepare(
      `SELECT id, slug, title, category, content, updated_at
         FROM ai_knowledge_articles
        WHERE status = 'published' AND id IN (${placeholders})`
    )
    .all(...ids);
}

// --- Admin CRUD -------------------------------------------------------------

const ARTICLE_COLUMNS = `id, slug, title, category, tags, content, source, source_ref,
  source_version, status, review_status, priority, terms_indexed_at,
  created_by_admin_id, updated_by_admin_id, published_at, created_at, updated_at`;

export function listArticles({ status, category, q, page = 1, pageSize = 25 } = {}) {
  const clauses = [];
  const params = [];
  if (status) {
    clauses.push("status = ?");
    params.push(status);
  }
  if (category) {
    clauses.push("category = ?");
    params.push(category);
  }
  if (q) {
    clauses.push("(title LIKE ? OR tags LIKE ? OR slug LIKE ?)");
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const total = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM ai_knowledge_articles ${where}`)
    .get(...params).n;
  const safePage = Math.max(1, Math.floor(page) || 1);
  const safeSize = Math.min(Math.max(Math.floor(pageSize) || 25, 1), 100);
  const rows = getDb()
    .prepare(
      `SELECT ${ARTICLE_COLUMNS} FROM ai_knowledge_articles ${where}
        ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`
    )
    .all(...params, safeSize, (safePage - 1) * safeSize);
  return { rows, total, page: safePage, pageSize: safeSize };
}

export function getArticle(id) {
  return (
    getDb()
      .prepare(`SELECT ${ARTICLE_COLUMNS} FROM ai_knowledge_articles WHERE id = ?`)
      .get(id) ?? null
  );
}

export function findArticleBySlug(slug) {
  return (
    getDb()
      .prepare("SELECT id FROM ai_knowledge_articles WHERE slug = ?")
      .get(slug) ?? null
  );
}

export function insertArticle(data, adminId) {
  return transaction(() => {
    const ts = nowSql();
    const info = getDb()
      .prepare(
        `INSERT INTO ai_knowledge_articles
           (slug, title, category, tags, content, source, source_ref, source_version,
            status, review_status, priority, created_by_admin_id, updated_by_admin_id,
            published_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        data.slug,
        data.title,
        data.category,
        data.tags,
        data.content,
        data.source,
        data.source_ref,
        data.source_version,
        data.status,
        data.review_status,
        data.priority,
        adminId ?? null,
        adminId ?? null,
        data.status === "published" ? ts : null,
        ts,
        ts
      );
    const id = Number(info.lastInsertRowid);
    reindexArticle(id);
    return getArticle(id);
  });
}

export function updateArticle(id, data, adminId) {
  return transaction(() => {
    const existing = getDb().prepare("SELECT * FROM ai_knowledge_articles WHERE id = ?").get(id);
    if (!existing) return null;
    const ts = nowSql();
    const next = { ...existing, ...data };
    getDb()
      .prepare(
        `UPDATE ai_knowledge_articles
            SET slug = ?, title = ?, category = ?, tags = ?, content = ?,
                source = ?, source_ref = ?, source_version = ?, status = ?,
                review_status = ?, priority = ?,
                published_at = CASE
                  WHEN ? = 'published' AND (published_at IS NULL OR ? <> 'published') THEN ?
                  ELSE published_at END,
                updated_by_admin_id = ?, updated_at = ?
          WHERE id = ?`
      )
      .run(
        next.slug,
        next.title,
        next.category,
        next.tags,
        next.content,
        next.source,
        next.source_ref ?? null,
        next.source_version ?? null,
        next.status,
        next.review_status,
        next.priority,
        next.status,
        existing.status,
        ts,
        adminId ?? null,
        ts,
        id
      );
    reindexArticle(id);
    return getArticle(id);
  });
}

export function deleteArticle(id) {
  const info = getDb()
    .prepare("DELETE FROM ai_knowledge_articles WHERE id = ?")
    .run(id);
  return info.changes > 0;
}

export function listCategories() {
  return getDb()
    .prepare(
      "SELECT category, COUNT(*) AS count FROM ai_knowledge_articles GROUP BY category ORDER BY category"
    )
    .all();
}

// --- Scope rules ------------------------------------------------------------

export function listScopeRules({ enabledOnly = false } = {}) {
  return getDb()
    .prepare(
      `SELECT id, kind, pattern, label, enabled, created_by_admin_id, created_at, updated_at
         FROM ai_scope_rules
        ${enabledOnly ? "WHERE enabled = 1" : ""}
        ORDER BY kind ASC, pattern ASC`
    )
    .all()
    .map((row) => ({ ...row, enabled: row.enabled === 1 }));
}

export function insertScopeRule({ kind, pattern, label }, adminId) {
  const ts = nowSql();
  const info = getDb()
    .prepare(
      `INSERT INTO ai_scope_rules (kind, pattern, label, enabled, created_by_admin_id, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?, ?)`
    )
    .run(kind, pattern, label ?? null, adminId ?? null, ts, ts);
  return getDb()
    .prepare("SELECT * FROM ai_scope_rules WHERE id = ?")
    .get(Number(info.lastInsertRowid));
}

export function updateScopeRule(id, patch) {
  const existing = getDb().prepare("SELECT * FROM ai_scope_rules WHERE id = ?").get(id);
  if (!existing) return null;
  const next = { ...existing, ...patch };
  getDb()
    .prepare(
      `UPDATE ai_scope_rules SET pattern = ?, label = ?, enabled = ?, updated_at = ? WHERE id = ?`
    )
    .run(next.pattern, next.label ?? null, next.enabled ? 1 : 0, nowSql(), id);
  const row = getDb().prepare("SELECT * FROM ai_scope_rules WHERE id = ?").get(id);
  return { ...row, enabled: row.enabled === 1 };
}

export function deleteScopeRule(id) {
  return getDb().prepare("DELETE FROM ai_scope_rules WHERE id = ?").run(id).changes > 0;
}

export function findScopeRule(kind, pattern) {
  return (
    getDb()
      .prepare("SELECT * FROM ai_scope_rules WHERE kind = ? AND pattern = ?")
      .get(kind, pattern) ?? null
  );
}

// --- Support prompt override (ai_settings) ---------------------------------

export function getSetting(key) {
  return (
    getDb()
      .prepare("SELECT value FROM ai_settings WHERE key = ?")
      .get(key)?.value ?? null
  );
}

export function setSetting(key, value, type, description, adminId = null) {
  const ts = nowSql();
  getDb()
    .prepare(
      `INSERT INTO ai_settings (key, value, value_type, description, updated_by_admin_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value, value_type = excluded.value_type,
         description = COALESCE(excluded.description, description),
         updated_by_admin_id = excluded.updated_by_admin_id,
         updated_at = excluded.updated_at`
    )
    .run(key, String(value), type, description ?? null, adminId, ts, ts);
}

// --- Usage statistics for admin knowledge listing ---------------------------

export function countArticlesByStatus() {
  const rows = getDb()
    .prepare("SELECT status, COUNT(*) AS n FROM ai_knowledge_articles GROUP BY status")
    .all();
  const out = { draft: 0, published: 0, disabled: 0, total: 0 };
  for (const row of rows) {
    out[row.status] = row.n;
    out.total += row.n;
  }
  return out;
}
