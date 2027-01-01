import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AdminAiQuota from "./AdminAiQuota";

function reply(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const GLOBAL = {
  ok: true,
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
    policies: { inherit: 1, custom: 1, unlimited: 0, disabled: 0 },
    outstanding_debt_tokens: 2000,
    debtors_count: 1,
    supported_timezones: ["UTC", "Asia/Shanghai"],
  },
};

const TODAY = {
  quota_day: "2027-01-01",
  requests_used: 2,
  requests_limit: 100,
  requests_remaining: 98,
  requests_unlimited: false,
  tokens_used: 12000,
  tokens_allowance: 10000,
  tokens_balance: -2000,
  tokens_remaining: 0,
  tokens_debt: 2000,
  tokens_debt_opening: 0,
  adjustment_tokens: 0,
  waived_tokens: 0,
  tokens_unlimited: false,
};

const POLICY = {
  mode: "custom" as const,
  request_source: "global",
  token_source: "custom",
  effective_requests_limit: 100,
  effective_tokens_limit: 10000,
  daily_requests_limit: null,
  daily_tokens_limit: 10000,
  updated_by_admin_id: 1,
  updated_at: "2027-01-01 00:00:00",
};

const USER_ROW = {
  user_id: 12,
  user_ref: "u#12",
  account_status: "active",
  policy_mode: "custom" as const,
  policy: POLICY,
  today: TODAY,
  blocked: { reason: "token_debt" },
  recovery: { kind: "debt_repayment", days_until_clear: 1, estimated_at: "2027-01-02T00:00:00.000Z", daily_allowance: 10000 },
  resets_at: "2027-01-02T00:00:00.000Z",
  timezone: "UTC",
};

const DEBTS = {
  ok: true,
  summary: { debtors_count: 1, total_outstanding_debt_tokens: 2000, quota_day: "2027-01-01", timezone: "UTC" },
  debtors: [
    {
      user_id: 12,
      user_ref: "u#12",
      debt_tokens: 2000,
      debt_opening_tokens: 0,
      allowance_tokens: 10000,
      used_tokens_today: 12000,
      latest_day: "2027-01-01",
      policy_mode: "custom",
      blocked_reason: "token_debt",
      days_until_clear: 1,
    },
  ],
  history: [{ quota_day: "2027-01-01", granted_tokens: 10000, repaid_tokens: 0, waived_tokens: 0, adjusted_tokens: 0 }],
  pagination: { total: 1, limit: 100, offset: 0, has_more: false },
};

const USERS = {
  ok: true,
  users: [USER_ROW],
  pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
  filter: "all",
  q: "",
  global: GLOBAL.quota,
};

const DETAIL = {
  ok: true,
  user_id: 12,
  user_ref: "u#12",
  account_status: "active",
  account_created_at: "2026-12-01 00:00:00",
  timezone: "UTC",
  quota_day: "2027-01-01",
  resets_at: "2027-01-02T00:00:00.000Z",
  policy: POLICY,
  today: TODAY,
  blocked: { reason: "token_debt" },
  recovery: { kind: "debt_repayment", days_until_clear: 1, estimated_at: "2027-01-02T00:00:00.000Z", daily_allowance: 10000 },
  debt: {
    outstanding_tokens: 2000,
    opening_tokens: 0,
    formed_day: "2027-01-01",
    repaid_total_tokens: 0,
    repaid_entries: 0,
    waived_total_tokens: 0,
    waived_entries: 0,
    adjusted_total_tokens: 0,
    adjusted_entries: 0,
    granted_total_tokens: 10000,
    used_total_tokens: 12000,
    usage_entries: 1,
  },
  buckets: [
    {
      quota_day: "2027-01-01",
      allowance_tokens: 10000,
      debt_opening: 0,
      adjustment_tokens: 0,
      waived_tokens: 0,
      used_tokens: 12000,
      balance_tokens: -2000,
      debt_tokens: 2000,
      policy_mode: "custom",
    },
  ],
  ledger: [
    {
      id: 1,
      quota_day: "2027-01-01",
      entry_type: "grant",
      amount: 10000,
      request_id: null,
      admin_id: null,
      admin_username: null,
      reason: "daily_allowance",
      idempotency_key: "grant:12:2027-01-01",
      created_at: "2027-01-01 00:00:00",
    },
    {
      id: 2,
      quota_day: "2027-01-01",
      entry_type: "usage",
      amount: -12000,
      request_id: "req-debt-1",
      admin_id: null,
      admin_username: null,
      reason: "settlement:provider",
      idempotency_key: null,
      created_at: "2027-01-01 00:01:00",
    },
  ],
  reservations: [
    {
      request_id: "req-debt-1",
      conversation_id: 3,
      quota_day: "2027-01-01",
      status: "committed",
      policy_mode: "custom",
      daily_requests_limit: null,
      daily_tokens_limit: 10000,
      charged_tokens: 12000,
      usage_source: "provider",
      release_reason: null,
      settled_at: "2027-01-01 00:01:00",
      created_at: "2027-01-01 00:00:50",
      updated_at: "2027-01-01 00:01:00",
    },
  ],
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
      if (path.includes("/quota/global") && method === "PUT") {
        return reply(200, {
          ok: true,
          quota: { ...GLOBAL.quota, daily_tokens_per_user: body?.daily_tokens_per_user ?? 10000, quota_timezone: body?.quota_timezone ?? "UTC" },
          changes: { daily_tokens_per_user: { before: 10000, after: 12000 } },
        });
      }
      if (path.includes("/quota/global")) return reply(200, GLOBAL);
      if (path.includes("/quota/debts")) return reply(200, DEBTS);
      if (path.includes("/quota/users/12") && method === "PUT") {
        return reply(200, {
          ok: true,
          user_id: 12,
          user_ref: "u#12",
          before: POLICY,
          after: { ...POLICY, mode: body?.mode, daily_requests_limit: body?.daily_requests_limit ?? null, daily_tokens_limit: body?.daily_tokens_limit ?? null },
          unchanged: false,
          today: { quota_day: "2027-01-01", tokens_debt: 2000, tokens_balance: -2000, requests_remaining: 98, blocked: { reason: "token_debt" } },
        });
      }
      if (path.includes("/quota/users/12/token-adjustments")) {
        return reply(201, {
          ok: true,
          user_id: 12,
          user_ref: "u#12",
          idempotent_replay: false,
          adjustment: { quota_day: "2027-01-01", amount: 500, reason: "goodwill", idempotency_key: "adjust-key-0001", entry: null },
          today: { quota_day: "2027-01-01", tokens_used: 12000, tokens_allowance: 10000, tokens_balance: -1500, tokens_debt: 1500, adjustment_tokens: 500 },
        });
      }
      if (path.includes("/quota/users/12/waive-debt")) {
        return reply(201, {
          ok: true,
          user_id: 12,
          user_ref: "u#12",
          idempotent_replay: false,
          waiver: { quota_day: "2027-01-01", waived_tokens: 1500, debt_before_tokens: 1500, debt_after_tokens: 0, balance_after_tokens: 0, reason: "billing incident", idempotency_key: "waive-key-0001" },
          today: { quota_day: "2027-01-01", tokens_balance: 0, tokens_debt: 0, waived_tokens: 1500, blocked: { reason: "token_quota" } },
        });
      }
      if (path.includes("/quota/users/12")) return reply(200, DETAIL);
      if (path.includes("/quota/users")) return reply(200, USERS);
      return reply(404, { ok: false, error: "not_found", message: "not found" });
    })
  );
}

describe("AdminAiQuota", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    stubApi();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("shows global quota, debt list and user list with policy/effective/used/debt fields", async () => {
    render(<AdminAiQuota />);
    expect(await screen.findByText("Outstanding token debt")).toBeInTheDocument();
    expect(screen.getAllByText("Outstanding debt").length).toBeGreaterThan(0);
    expect(screen.getAllByText("u#12").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Token debt outstanding").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/2,000/).length).toBeGreaterThan(0);
    expect(screen.getByText(/1 debtor\(s\).*2,000 tokens.*2027-01-01 \(UTC\)/)).toBeInTheDocument();

    await userEvent.click(screen.getAllByRole("button", { name: "Inspect" })[0]);
    expect(await screen.findByText("Daily buckets (allowance / debt / usage)")).toBeInTheDocument();
    expect(screen.getByText("Token ledger (append-only)")).toBeInTheDocument();
    expect(screen.getAllByText("req-debt-1").length).toBeGreaterThan(0);
    expect(screen.getByText("settlement:provider")).toBeInTheDocument();
    expect(screen.getByText(/formed 2027-01-01/)).toBeInTheDocument();
  });

  it("saves global quota changes with timezone and switch", async () => {
    render(<AdminAiQuota />);
    const tokensInput = await screen.findByLabelText("Daily tokens per user");
    await userEvent.clear(tokensInput);
    await userEvent.type(tokensInput, "12000");
    await userEvent.clear(screen.getByLabelText("Quota timezone (IANA)"));
    await userEvent.type(screen.getByLabelText("Quota timezone (IANA)"), "Asia/Shanghai");
    await userEvent.click(screen.getByRole("button", { name: "Save global quota" }));
    await waitFor(() => {
      const put = calls.find((c) => c.method === "PUT" && c.path.includes("/quota/global"));
      expect(put?.body).toMatchObject({
        daily_tokens_per_user: 12000,
        quota_timezone: "Asia/Shanghai",
        chat_enabled: true,
      });
    });
    expect(await screen.findByText(/global quota updated/i)).toBeInTheDocument();
  });

  it("applies a custom policy, manual token adjustment and audited debt waiver", async () => {
    render(<AdminAiQuota />);
    await screen.findAllByText("u#12");
    await userEvent.click(screen.getAllByRole("button", { name: "Inspect" })[0]);
    await screen.findByText("Daily buckets (allowance / debt / usage)");

    await userEvent.selectOptions(screen.getByLabelText("Policy mode"), "custom");
    await userEvent.type(screen.getByLabelText("Daily request limit (blank = inherit)"), "50");
    await userEvent.clear(screen.getByLabelText("Daily token limit (blank = inherit)"));
    await userEvent.type(screen.getByLabelText("Daily token limit (blank = inherit)"), "8000");
    await userEvent.type(screen.getByLabelText(/Reason \(optional/), "pilot customer");
    await userEvent.click(screen.getByRole("button", { name: "Apply policy" }));
    await waitFor(() => {
      const put = calls.find((c) => c.method === "PUT" && /\/quota\/users\/12\/policy$/.test(c.path));
      expect(put?.body).toMatchObject({
        mode: "custom",
        daily_requests_limit: 50,
        daily_tokens_limit: 8000,
        reason: "pilot customer",
      });
    });

    await userEvent.type(screen.getByLabelText("Amount (signed integer, non-zero)"), "500");
    await userEvent.type(screen.getByLabelText(/Reason \(3–300 chars\)/), "goodwill credit");
    await userEvent.click(screen.getByRole("button", { name: "Apply token adjustment" }));
    await waitFor(() => {
      const post = calls.find((c) => c.method === "POST" && c.path.includes("/token-adjustments"));
      expect(post?.body).toMatchObject({ amount: 500, reason: "goodwill credit" });
      expect(String((post?.body as { idempotency_key?: string }).idempotency_key).length).toBeGreaterThanOrEqual(8);
    });

    await userEvent.type(screen.getByLabelText("Amount (optional positive integer)"), "1500");
    await userEvent.type(screen.getByLabelText(/Reason \(required/), "billing incident");
    await userEvent.click(screen.getByRole("button", { name: "Waive debt" }));
    await waitFor(() => {
      const post = calls.find((c) => c.method === "POST" && c.path.includes("/waive-debt"));
      expect(post?.body).toMatchObject({ amount: 1500, reason: "billing incident" });
    });
    expect(await screen.findByText(/Outstanding debt is now 0/)).toBeInTheDocument();
  });
});
