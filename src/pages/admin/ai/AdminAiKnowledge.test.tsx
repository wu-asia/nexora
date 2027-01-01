import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AdminAiKnowledge from "./AdminAiKnowledge";

function reply(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const ARTICLE = {
  id: 1,
  slug: "account-login",
  title: "Account sign-in",
  category: "account",
  tags: ["login", "account"],
  content: "Sign in with your verified email address and password from the login page.",
  source: "manual",
  source_ref: "docs/SUPPORT.md",
  source_version: "v18",
  status: "published",
  review_status: "approved",
  priority: 10,
  terms_indexed_at: "2027-01-01 00:00:00",
  published_at: "2027-01-01 00:00:00",
  created_at: "2027-01-01 00:00:00",
  updated_at: "2027-01-01 00:00:00",
  created_by_admin_id: 1,
  updated_by_admin_id: 1,
  chat_visible: true,
};

const LIST = {
  ok: true,
  articles: [ARTICLE],
  pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
  counts: { draft: 0, published: 1, disabled: 0, total: 1 },
  categories: [{ category: "account", count: 1 }],
  filters: { status: null, category: null, q: "" },
};

const RETRIEVAL = {
  ok: true,
  query: "How do I sign in?",
  plan: { category: "nexora_support", action: "generate", cited: [{ slug: "account-login", title: "Account sign-in" }] },
  category: "nexora_support",
  action: "generate",
  reason: "knowledge_hit",
  reply: null,
  matched_keywords: { allow: ["sign in"], off_topic: [], handoff: [] },
  references: [
    { slug: "account-login", title: "Account sign-in", category: "account", score: 7, matched_terms: 2, excerpt: "Sign in with your verified email address." },
  ],
  would_call_provider: true,
};

const PREVIEW = {
  ok: true,
  article: ARTICLE,
  chat_visible: true,
  reference_preview: "Nexora knowledge base reference material.\n[1] Account sign-in",
  reference_chars: 56,
};

let calls: Array<{ method: string; path: string; body?: unknown }> = [];

function stubApi() {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const path = url.pathname + url.search;
      const method = (init.method ?? "GET").toUpperCase();
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path, body });
      if (path.includes("/knowledge/retrieval-test")) return reply(200, RETRIEVAL);
      if (path.includes("/preview")) return reply(200, PREVIEW);
      if (method === "POST" && url.pathname.endsWith("/knowledge/articles")) {
        return reply(201, { ok: true, article: { ...ARTICLE, id: 2, slug: body.slug, status: body.status } });
      }
      if (method === "PUT" && /\/knowledge\/articles\/\d+$/.test(url.pathname)) {
        return reply(200, { ok: true, article: { ...ARTICLE, status: body?.status ?? ARTICLE.status } });
      }
      if (method === "GET" && url.pathname.endsWith("/knowledge/articles")) return reply(200, LIST);
      return reply(404, { ok: false, error: "not_found", message: "not found" });
    })
  );
}

describe("AdminAiKnowledge", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    stubApi();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("lists articles with status counts and previews the exact reference block", async () => {
    render(<AdminAiKnowledge />);
    expect(await screen.findByText("Account sign-in")).toBeInTheDocument();
    expect(screen.getByText("Published (chat visible)")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() =>
      expect(screen.getByText(/^Nexora knowledge base reference material/)).toBeInTheDocument()
    );
    expect(screen.getByText(/56 characters/)).toBeInTheDocument();
  });

  it("runs a retrieval test and renders the deterministic plan without calling a provider", async () => {
    render(<AdminAiKnowledge />);
    await screen.findByText("Account sign-in");
    await userEvent.type(screen.getByLabelText("User message"), "How do I sign in?");
    await userEvent.click(screen.getByRole("button", { name: "Run retrieval test" }));
    expect(await screen.findByText("would call provider")).toBeInTheDocument();
    expect(screen.getByText(/knowledge_hit/)).toBeInTheDocument();
    expect(screen.getByText(/Allow: sign in|allow: sign in/i)).toBeInTheDocument();
    expect(calls.some((c) => c.method === "POST" && c.path.includes("/knowledge/retrieval-test"))).toBe(true);
  });

  it("publishes/disables via PUT and creates an article with source metadata", async () => {
    render(<AdminAiKnowledge />);
    await screen.findByText("Account sign-in");

    // Quick publish/disable action on the existing row.
    await userEvent.click(screen.getByRole("button", { name: "Disable" }));
    await waitFor(() => {
      const put = calls.find((c) => c.method === "PUT" && /\/knowledge\/articles\/1$/.test(c.path));
      expect(put?.body).toMatchObject({ status: "disabled" });
    });

    // Create a new draft article.
    await userEvent.click(screen.getByRole("button", { name: "New article" }));
    await userEvent.type(screen.getByLabelText("Slug"), "refund-policy");
    await userEvent.type(screen.getByLabelText("Title"), "Refund policy");
    await userEvent.type(screen.getByLabelText("Tags (comma separated)"), "refund, billing");
    await userEvent.type(
      screen.getByLabelText("Content (verified facts only)"),
      "Refund requests are handled by the support team through the Tickets page."
    );
    await userEvent.click(screen.getByRole("button", { name: "Create article" }));
    await waitFor(() => {
      const post = calls.find((c) => c.method === "POST" && c.path.endsWith("/knowledge/articles"));
      expect(post?.body).toMatchObject({
        slug: "refund-policy",
        title: "Refund policy",
        tags: ["refund", "billing"],
        status: "draft",
        source: "manual",
      });
    });
  });
});
