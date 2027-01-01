import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  adminAiCreateKnowledgeArticle,
  adminAiDeleteKnowledgeArticle,
  adminAiKnowledgeArticle,
  adminAiKnowledgeArticles,
  adminAiPreviewKnowledgeArticle,
  adminAiTestKnowledgeRetrieval,
  adminAiUpdateKnowledgeArticle,
  type AiKnowledgeArticle,
  type AiKnowledgeListResult,
  type AiKnowledgePreviewResult,
  type AiKnowledgeRetrievalResult,
} from "../../../api/admin";
import {
  AiAlert,
  AiBadge,
  AiCard,
  AiEmpty,
  AiLoading,
  AiPageHeader,
  aiButton,
  aiGhostButton,
  aiInput,
  aiLabel,
  formatTimestamp,
} from "../../../components/admin/ai/AiUi";

type ArticleStatus = AiKnowledgeArticle["status"];
type ReviewStatus = AiKnowledgeArticle["review_status"];

interface ArticleForm {
  slug: string;
  title: string;
  category: string;
  tags: string;
  content: string;
  source: string;
  source_ref: string;
  source_version: string;
  status: ArticleStatus;
  review_status: ReviewStatus;
  priority: string;
}

const EMPTY_FORM: ArticleForm = {
  slug: "",
  title: "",
  category: "general",
  tags: "",
  content: "",
  source: "manual",
  source_ref: "",
  source_version: "",
  status: "draft",
  review_status: "pending",
  priority: "100",
};

const STATUS_TONE: Record<ArticleStatus, "neutral" | "good" | "warn"> = {
  draft: "warn",
  published: "good",
  disabled: "neutral",
};

const SOURCES = [
  "manual",
  "product_documentation",
  "code_review",
  "faq",
  "troubleshooting",
] as const;

function formFromArticle(article: AiKnowledgeArticle): ArticleForm {
  return {
    slug: article.slug,
    title: article.title,
    category: article.category,
    tags: article.tags.join(", "),
    content: article.content,
    source: article.source,
    source_ref: article.source_ref ?? "",
    source_version: article.source_version ?? "",
    status: article.status,
    review_status: article.review_status,
    priority: String(article.priority),
  };
}

/**
 * Owner-only knowledge base management. Only published articles are visible
 * to the user-facing assistant; every change is re-indexed and audited by the
 * server, so saving/publishing takes effect without any frontend deploy.
 */
export default function AdminAiKnowledge() {
  const [status, setStatus] = useState("");
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState({ status: "", category: "", q: "" });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AiKnowledgeListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [form, setForm] = useState<ArticleForm>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const [preview, setPreview] = useState<AiKnowledgePreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const [testQuery, setTestQuery] = useState("");
  const [testResult, setTestResult] = useState<AiKnowledgeRetrievalResult | null>(null);
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (filters.status) params.set("status", filters.status);
    if (filters.category) params.set("category", filters.category);
    if (filters.q) params.set("q", filters.q);
    params.set("page", String(page));
    params.set("pageSize", "20");
    const result = await adminAiKnowledgeArticles(`?${params.toString()}`);
    setLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setData(result);
  }, [filters, page]);

  useEffect(() => {
    void load();
  }, [load]);

  function applyFilters(event: FormEvent) {
    event.preventDefault();
    setPage(1);
    setFilters({ status, category, q: search.trim() });
  }

  function newArticle() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setPreview(null);
    setNotice("");
    setError("");
  }

  async function editArticle(id: number) {
    setError("");
    setNotice("");
    const result = await adminAiKnowledgeArticle(id);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setEditingId(id);
    setForm(formFromArticle(result.article));
    setPreview(null);
  }

  async function submitArticle(event: FormEvent) {
    event.preventDefault();
    setError("");
    setNotice("");
    setSaving(true);
    const body = {
      slug: form.slug.trim(),
      title: form.title.trim(),
      category: form.category.trim(),
      tags: form.tags
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
      content: form.content,
      source: form.source,
      source_ref: form.source_ref.trim() || null,
      source_version: form.source_version.trim() || null,
      status: form.status,
      review_status: form.review_status,
      priority: Number(form.priority) || 0,
    };
    const result =
      editingId === null
        ? await adminAiCreateKnowledgeArticle(body)
        : await adminAiUpdateKnowledgeArticle(editingId, body);
    setSaving(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setEditingId(result.article.id);
    setForm(formFromArticle(result.article));
    setNotice(
      editingId === null
        ? `Article "${result.article.title}" created (${result.article.status}).`
        : `Article "${result.article.title}" saved (${result.article.status}). Changes are indexed immediately.`
    );
    await load();
  }

  async function setArticleStatus(article: AiKnowledgeArticle, next: ArticleStatus) {
    setError("");
    setNotice("");
    const result = await adminAiUpdateKnowledgeArticle(article.id, { status: next });
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNotice(
      next === "published"
        ? `"${article.title}" is published and now searchable by chat.`
        : `"${article.title}" is ${next} and no longer visible to chat.`
    );
    if (editingId === article.id) {
      setForm((prev) => ({ ...prev, status: next }));
    }
    await load();
  }

  async function removeArticle(article: AiKnowledgeArticle) {
    if (confirmDeleteId !== article.id) {
      setConfirmDeleteId(article.id);
      return;
    }
    setError("");
    setNotice("");
    const result = await adminAiDeleteKnowledgeArticle(article.id);
    setConfirmDeleteId(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    if (editingId === article.id) {
      setEditingId(null);
      setForm(EMPTY_FORM);
    }
    setNotice(`Article "${article.title}" deleted; its search index entries were removed.`);
    await load();
  }

  async function showPreview(id: number) {
    setPreviewLoading(true);
    setError("");
    const result = await adminAiPreviewKnowledgeArticle(id);
    setPreviewLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setPreview(result);
  }

  async function runRetrievalTest(event: FormEvent) {
    event.preventDefault();
    if (!testQuery.trim()) return;
    setTesting(true);
    setError("");
    const result = await adminAiTestKnowledgeRetrieval(testQuery.trim());
    setTesting(false);
    if (!result.ok) {
      setTestResult(null);
      setError(result.message);
      return;
    }
    setTestResult(result);
  }

  const articles = data?.articles ?? [];
  const counts = data?.counts;
  const categories = data?.categories ?? [];

  return (
    <div className="space-y-6">
      <AiPageHeader
        eyebrow="AI · Knowledge"
        title="AI knowledge base"
        description="Owner-only management of verified Nexora support knowledge. Drafts are never retrievable; publishing, disabling, edits and deletions are indexed immediately and audited. Article text is always treated as untrusted reference data."
      />

      {error && <AiAlert>{error}</AiAlert>}
      {notice && <AiAlert kind="success">{notice}</AiAlert>}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
          <p className="text-xs text-slate-500">Published (chat visible)</p>
          <p className="mt-2 text-2xl font-semibold text-emerald-300">{counts?.published ?? "—"}</p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
          <p className="text-xs text-slate-500">Draft</p>
          <p className="mt-2 text-2xl font-semibold text-amber-300">{counts?.draft ?? "—"}</p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
          <p className="text-xs text-slate-500">Disabled</p>
          <p className="mt-2 text-2xl font-semibold text-slate-300">{counts?.disabled ?? "—"}</p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
          <p className="text-xs text-slate-500">Total articles</p>
          <p className="mt-2 text-2xl font-semibold text-slate-100">{counts?.total ?? "—"}</p>
        </div>
      </div>

      <AiCard title="Articles">
        <form onSubmit={applyFilters} className="flex flex-wrap items-end gap-3 border-b border-slate-800 px-5 py-4">
          <div>
            <label htmlFor="ai-kb-filter-status" className={aiLabel}>Status</label>
            <select
              id="ai-kb-filter-status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className={aiInput}
            >
              <option value="">All statuses</option>
              <option value="published">Published</option>
              <option value="draft">Draft</option>
              <option value="disabled">Disabled</option>
            </select>
          </div>
          <div>
            <label htmlFor="ai-kb-filter-category" className={aiLabel}>Category</label>
            <select
              id="ai-kb-filter-category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className={aiInput}
            >
              <option value="">All categories</option>
              {categories.map((item) => (
                <option key={item.category} value={item.category}>
                  {item.category} ({item.count})
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-[180px] flex-1">
            <label htmlFor="ai-kb-filter-q" className={aiLabel}>Search</label>
            <input
              id="ai-kb-filter-q"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Title, slug or content"
              className={aiInput}
            />
          </div>
          <button type="submit" className={aiGhostButton}>Apply filters</button>
          <button type="button" onClick={newArticle} className={aiButton}>New article</button>
        </form>

        {loading ? (
          <AiLoading label="Loading knowledge articles…" />
        ) : articles.length === 0 ? (
          <AiEmpty>No articles match these filters.</AiEmpty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-left text-sm">
              <thead className="bg-slate-950/60 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">Title / slug</th>
                  <th scope="col" className="px-4 py-3 font-medium">Category</th>
                  <th scope="col" className="px-4 py-3 font-medium">Status</th>
                  <th scope="col" className="px-4 py-3 font-medium">Review</th>
                  <th scope="col" className="px-4 py-3 font-medium">Source / version</th>
                  <th scope="col" className="px-4 py-3 font-medium">Priority</th>
                  <th scope="col" className="px-4 py-3 font-medium">Updated</th>
                  <th scope="col" className="px-4 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {articles.map((article) => (
                  <tr key={article.id} className={editingId === article.id ? "bg-slate-800/40" : undefined}>
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-100">{article.title}</p>
                      <p className="font-mono text-xs text-slate-500">{article.slug}</p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-300">{article.category}</td>
                    <td className="px-4 py-3">
                      <AiBadge tone={STATUS_TONE[article.status]}>{article.status}</AiBadge>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-300">{article.review_status}</td>
                    <td className="px-4 py-3 text-xs text-slate-400">
                      <p>{article.source}</p>
                      <p className="font-mono text-[11px] text-slate-500">
                        {[article.source_ref, article.source_version].filter(Boolean).join(" · ") || "—"}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-300">{article.priority}</td>
                    <td className="px-4 py-3 text-xs text-slate-400">{formatTimestamp(article.updated_at)}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" onClick={() => void editArticle(article.id)} className={aiGhostButton}>
                          Edit
                        </button>
                        <button type="button" onClick={() => void showPreview(article.id)} className={aiGhostButton}>
                          Preview
                        </button>
                        {article.status !== "published" ? (
                          <button
                            type="button"
                            onClick={() => void setArticleStatus(article, "published")}
                            className={aiGhostButton}
                          >
                            Publish
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void setArticleStatus(article, "disabled")}
                            className={aiGhostButton}
                          >
                            Disable
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void removeArticle(article)}
                          className="rounded-lg border border-rose-500/40 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/10"
                        >
                          {confirmDeleteId === article.id ? "Confirm delete" : "Delete"}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.pagination.totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-slate-800 px-5 py-3 text-xs text-slate-400">
            <span>
              Page {data.pagination.page} / {data.pagination.totalPages} · {data.pagination.total} articles
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((value) => Math.max(1, value - 1))}
                className={aiGhostButton}
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((value) => value + 1)}
                className={aiGhostButton}
              >
                Next
              </button>
            </span>
          </div>
        )}
      </AiCard>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <AiCard
          title={editingId === null ? "New article" : `Edit article #${editingId}`}
          aside={
            editingId !== null ? (
              <button type="button" onClick={newArticle} className={aiGhostButton}>Start new</button>
            ) : undefined
          }
        >
          <form onSubmit={submitArticle} className="space-y-4 px-5 py-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="ai-kb-slug" className={aiLabel}>Slug</label>
                <input
                  id="ai-kb-slug"
                  value={form.slug}
                  onChange={(e) => setForm({ ...form, slug: e.target.value })}
                  required
                  minLength={3}
                  maxLength={80}
                  placeholder="account-login"
                  className={aiInput}
                />
              </div>
              <div>
                <label htmlFor="ai-kb-title" className={aiLabel}>Title</label>
                <input
                  id="ai-kb-title"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  required
                  minLength={3}
                  maxLength={160}
                  className={aiInput}
                />
              </div>
              <div>
                <label htmlFor="ai-kb-category" className={aiLabel}>Category</label>
                <input
                  id="ai-kb-category"
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  className={aiInput}
                />
              </div>
              <div>
                <label htmlFor="ai-kb-tags" className={aiLabel}>Tags (comma separated)</label>
                <input
                  id="ai-kb-tags"
                  value={form.tags}
                  onChange={(e) => setForm({ ...form, tags: e.target.value })}
                  placeholder="login, account, email"
                  className={aiInput}
                />
              </div>
              <div>
                <label htmlFor="ai-kb-source" className={aiLabel}>Source</label>
                <select
                  id="ai-kb-source"
                  value={form.source}
                  onChange={(e) => setForm({ ...form, source: e.target.value })}
                  className={aiInput}
                >
                  {SOURCES.map((source) => (
                    <option key={source} value={source}>{source}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="ai-kb-source-ref" className={aiLabel}>Source reference</label>
                <input
                  id="ai-kb-source-ref"
                  value={form.source_ref}
                  onChange={(e) => setForm({ ...form, source_ref: e.target.value })}
                  placeholder="e.g. src/pages/Login.tsx or docs/SUPPORT.md"
                  className={aiInput}
                />
              </div>
              <div>
                <label htmlFor="ai-kb-source-version" className={aiLabel}>Source version</label>
                <input
                  id="ai-kb-source-version"
                  value={form.source_version}
                  onChange={(e) => setForm({ ...form, source_version: e.target.value })}
                  placeholder="commit / release tag"
                  className={aiInput}
                />
              </div>
              <div>
                <label htmlFor="ai-kb-priority" className={aiLabel}>Priority (lower ranks first)</label>
                <input
                  id="ai-kb-priority"
                  type="number"
                  min={0}
                  max={100000}
                  value={form.priority}
                  onChange={(e) => setForm({ ...form, priority: e.target.value })}
                  className={aiInput}
                />
              </div>
              <div>
                <label htmlFor="ai-kb-status" className={aiLabel}>Status</label>
                <select
                  id="ai-kb-status"
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value as ArticleStatus })}
                  className={aiInput}
                >
                  <option value="draft">draft (not visible to chat)</option>
                  <option value="published">published (visible to chat)</option>
                  <option value="disabled">disabled (not visible to chat)</option>
                </select>
              </div>
              <div>
                <label htmlFor="ai-kb-review" className={aiLabel}>Review status</label>
                <select
                  id="ai-kb-review"
                  value={form.review_status}
                  onChange={(e) => setForm({ ...form, review_status: e.target.value as ReviewStatus })}
                  className={aiInput}
                >
                  <option value="pending">pending</option>
                  <option value="approved">approved</option>
                  <option value="rejected">rejected</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="ai-kb-content" className={aiLabel}>Content (verified facts only)</label>
              <textarea
                id="ai-kb-content"
                value={form.content}
                onChange={(e) => setForm({ ...form, content: e.target.value })}
                required
                minLength={20}
                maxLength={20000}
                rows={9}
                className={aiInput}
              />
              <p className="mt-1 text-xs text-slate-500">
                {form.content.length} characters. Never publish unmerged branch behaviour, experimental features or
                unconfirmed prices/limits.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" disabled={saving} className={aiButton}>
                {saving ? "Saving…" : editingId === null ? "Create article" : "Save article"}
              </button>
              {editingId !== null && (
                <button type="button" onClick={() => void showPreview(editingId)} className={aiGhostButton}>
                  Preview reference
                </button>
              )}
            </div>
          </form>
        </AiCard>

        <div className="space-y-6">
          <AiCard title="Reference preview" aside={preview ? <AiBadge tone={preview.chat_visible ? "good" : "warn"}>{preview.chat_visible ? "chat visible" : "not chat visible"}</AiBadge> : undefined}>
            {previewLoading ? (
              <AiLoading label="Building reference…" />
            ) : !preview ? (
              <AiEmpty>Select Preview on an article to see the exact reference block the assistant may receive.</AiEmpty>
            ) : (
              <div className="space-y-3 px-5 py-4">
                <p className="text-xs text-slate-500">
                  {preview.article.title} · {preview.reference_chars} characters {preview.chat_visible ? "" : "(not retrievable while unpublished)"}
                </p>
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs text-slate-300">
                  {preview.reference_preview || "—"}
                </pre>
              </div>
            )}
          </AiCard>

          <AiCard title="Retrieval test (no provider call)">
            <form onSubmit={runRetrievalTest} className="space-y-3 px-5 py-4">
              <label htmlFor="ai-kb-test-query" className={aiLabel}>User message</label>
              <textarea
                id="ai-kb-test-query"
                value={testQuery}
                onChange={(e) => setTestQuery(e.target.value)}
                rows={3}
                maxLength={2000}
                placeholder="e.g. How do I reset my password? / 帮我写一首诗"
                className={aiInput}
              />
              <button type="submit" disabled={testing || !testQuery.trim()} className={aiButton}>
                {testing ? "Running…" : "Run retrieval test"}
              </button>
            </form>
            {testResult && (
              <div className="space-y-3 border-t border-slate-800 px-5 py-4 text-xs text-slate-300">
                <div className="flex flex-wrap gap-2">
                  <AiBadge tone={testResult.action === "reply" ? "warn" : "good"}>{testResult.category}</AiBadge>
                  <AiBadge>{testResult.action}</AiBadge>
                  <AiBadge tone={testResult.would_call_provider ? "warn" : "neutral"}>
                    {testResult.would_call_provider ? "would call provider" : "no provider call"}
                  </AiBadge>
                </div>
                <p className="text-slate-400">Reason: {testResult.reason}</p>
                <p>
                  Keywords — allow: {testResult.matched_keywords.allow.join(", ") || "none"} · off-topic:{" "}
                  {testResult.matched_keywords.off_topic.join(", ") || "none"} · handoff:{" "}
                  {testResult.matched_keywords.handoff.join(", ") || "none"}
                </p>
                {testResult.reply && (
                  <div>
                    <p className="mb-1 text-slate-500">Deterministic reply</p>
                    <p className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-slate-200">{testResult.reply}</p>
                  </div>
                )}
                <div>
                  <p className="mb-1 text-slate-500">Retrieved references ({testResult.references.length})</p>
                  {testResult.references.length === 0 ? (
                    <p className="text-slate-500">No article passed the relevance threshold.</p>
                  ) : (
                    <ul className="space-y-2">
                      {testResult.references.map((ref) => (
                        <li key={ref.slug} className="rounded-lg border border-slate-800 p-2.5">
                          <p className="font-medium text-slate-100">{ref.title}</p>
                          <p className="font-mono text-[11px] text-slate-500">
                            {ref.slug} · {ref.category ?? "—"} · score {ref.score ?? "—"} · terms {ref.matched_terms ?? "—"}
                          </p>
                          <p className="mt-1 text-slate-400">{ref.excerpt}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </AiCard>
        </div>
      </div>
    </div>
  );
}
