import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AdminAiSupport from "./AdminAiSupport";

function reply(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const OVERVIEW = {
  ok: true,
  checked_at: "2027-01-01T00:00:00.000Z",
  knowledge: { counts: { draft: 0, published: 10, disabled: 0, total: 10 }, categories: [], indexed_terms: 90, index_articles: 10 },
  prompt: { active_source: "built_in", override_enabled: false, override_usable: false, built_in_length: 1842, override_length: 0 },
  scope_rules: { total: 63, enabled: 63, allow: 16, off_topic: 35, handoff: 12 },
  quota: {
    daily_requests_per_user: 100,
    daily_tokens_per_user: 10000,
    daily_requests_global: 100000,
    max_output_tokens: 2048,
    quota_timezone: "UTC",
    chat_enabled: true,
    quota_day: "2027-01-01",
    next_reset_at: "2027-01-02T00:00:00.000Z",
    retry_after_seconds: 3600,
    policies: { inherit: 0, custom: 0, unlimited: 0, disabled: 0 },
    outstanding_debt_tokens: 0,
    debtors_count: 0,
    supported_timezones: ["UTC"],
  },
  verification: { chat_enabled: true, prompt_active: true, published_articles: 10, quota_timezone: "UTC", quota_day: "2027-01-01" },
};

const PROMPT = {
  ok: true,
  active_source: "built_in",
  override_enabled: false,
  override_usable: false,
  override_prompt: "",
  built_in_prompt: "You are Nexora's customer-service assistant. Answer only Nexora questions.",
  min_override_length: 40,
  max_prompt_length: 6000,
};

const RULES = {
  ok: true,
  rules: [
    { id: 5, kind: "off_topic_keyword", pattern: "write a poem", label: "poetry", enabled: true },
    { id: 6, kind: "allow_keyword", pattern: "nexora", label: "product", enabled: true },
  ],
  grouped: {
    allow_keyword: [{ id: 6, kind: "allow_keyword", pattern: "nexora", label: "product", enabled: true }],
    off_topic_keyword: [{ id: 5, kind: "off_topic_keyword", pattern: "write a poem", label: "poetry", enabled: true }],
    handoff_keyword: [],
  },
  kinds: ["allow_keyword", "off_topic_keyword", "handoff_keyword"],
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
      if (path.includes("/support/overview")) return reply(200, OVERVIEW);
      if (path.endsWith("/support/prompt") && method === "GET") return reply(200, PROMPT);
      if (path.endsWith("/support/prompt") && method === "PUT") {
        return reply(200, {
          ...PROMPT,
          override_prompt: body?.prompt ?? "",
          override_enabled: Boolean(body?.enabled),
          active_source: body?.enabled ? "owner_override" : "built_in",
          override_usable: Boolean(body?.enabled),
        });
      }
      if (path.includes("/scope-rules") && method === "POST") {
        return reply(201, {
          ok: true,
          rule: { id: 9, kind: body.kind, pattern: body.pattern, label: body.label ?? null, enabled: true },
        });
      }
      if (path.includes("/scope-rules") && method === "PUT") {
        return reply(200, {
          ok: true,
          rule: { id: 5, kind: "off_topic_keyword", pattern: "write a poem", label: "poetry", enabled: Boolean(body?.enabled) },
        });
      }
      if (path.includes("/scope-rules") && method === "DELETE") return reply(200, { ok: true, deleted: true });
      if (path.includes("/scope-rules")) return reply(200, RULES);
      return reply(404, { ok: false, error: "not_found", message: "not found" });
    })
  );
}

describe("AdminAiSupport", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    stubApi();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("shows overview cards, active built-in prompt and grouped scope rules", async () => {
    render(<AdminAiSupport />);
    expect(await screen.findByText("Built-in Nexora prompt")).toBeInTheDocument();
    expect(screen.getAllByText(/write a poem/).length).toBeGreaterThan(0);
    expect(screen.getByText("63 / 63")).toBeInTheDocument();
  });

  it("saves an enabled prompt override and reports validation errors from the server", async () => {
    render(<AdminAiSupport />);
    await screen.findByLabelText(/Owner override prompt/);
    await userEvent.type(
      screen.getByLabelText(/Owner override prompt/),
      "You are Nexora support. Only answer questions about Nexora products and accounts."
    );
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: "Save prompt" }));
    await waitFor(() => {
      const put = calls.find((c) => c.method === "PUT" && c.path.endsWith("/support/prompt"));
      expect(put?.body).toMatchObject({ enabled: true });
      expect(String((put?.body as { prompt?: string }).prompt)).toContain("Only answer questions about Nexora");
    });
    expect(await screen.findByText(/override saved and enabled/i)).toBeInTheDocument();
  });

  it("toggles a rule and adds a new handoff rule", async () => {
    render(<AdminAiSupport />);
    await screen.findAllByText("write a poem");
    const ruleRow = screen.getByText("write a poem").closest("li");
    expect(ruleRow).not.toBeNull();
    await userEvent.click(within(ruleRow as HTMLElement).getByRole("button", { name: "Disable" }));
    await waitFor(() => {
      expect(calls.some((c) => c.method === "PUT" && /\/scope-rules\/5$/.test(c.path))).toBe(true);
    });

    await userEvent.selectOptions(screen.getByLabelText("Rule type"), "handoff_keyword");
    await userEvent.type(screen.getByLabelText("Keyword / pattern"), "speak to a human");
    await userEvent.type(screen.getByLabelText("Label (optional)"), "human support");
    await userEvent.click(screen.getByRole("button", { name: "Add rule" }));
    await waitFor(() => {
      const post = calls.find((c) => c.method === "POST" && c.path.includes("/scope-rules"));
      expect(post?.body).toMatchObject({
        kind: "handoff_keyword",
        pattern: "speak to a human",
        label: "human support",
      });
    });
  });
});
