import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AdminAiUsers from "./AdminAiUsers";

function reply(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const OVERVIEW = {
  ok: true,
  period: { from: "2026-01-01", to: "2026-01-30", timezone: "UTC" },
  global_defaults: { daily_tokens_per_user: 200000, daily_requests_per_user: 20 },
  users: [
    {
      user_id: 12,
      user_ref: "u#12",
      period_events: 3,
      period_total_tokens: 300,
      period_prompt_tokens: 180,
      period_completion_tokens: 120,
      period_estimated_cost_micros: 0,
      cumulative_requests: 5,
      cumulative_successes: 4,
      cumulative_failures: 1,
      last_usage_at: "2026-01-02 10:00:00",
      daily_quota_day_utc: "2026-01-02",
      daily_tokens_used: 100,
      daily_tokens_allowance: 200000,
      daily_tokens_remaining: 199900,
      daily_requests_used: 1,
      daily_requests_allowance: 20,
      daily_requests_remaining: 19,
      override_active: false,
      updated_at: null,
    },
  ],
};

const DETAIL = {
  ok: true,
  user_id: 12,
  user_ref: "u#12",
  period: { from: "2026-01-01", to: "2026-01-30", timezone: "UTC" },
  daily_quota_day_utc: "2026-01-02",
  allowance: {
    daily_tokens_per_user: 200000,
    daily_requests_per_user: 20,
    is_overridden: false,
    override: null,
  },
  daily_usage: { tokens: 100, requests: 1, tokens_remaining: 199900, requests_remaining: 19 },
  cumulative_usage: { prompt_tokens: 180, completion_tokens: 120, total_tokens: 300, estimated_cost_micros: 0, events: 3 },
  usage_events: [{ id: 1, quota_day: "2026-01-02", event_type: "completion", total_tokens: 100 }],
  recent_requests: [{ id: 10, status: "success", model_name: "deepseek-flash", total_tokens: 100, latency_ms: 1200, created_at: "2026-01-02 10:00:00" }],
  adjustments: [],
};

const ADJUST = {
  ok: true,
  idempotent_replay: false,
  adjustment: {
    id: 1,
    user_id: 12,
    field: "daily_tokens_per_user",
    before_value: 200000,
    after_value: 50000,
    reason: "Owner approved reduced research allowance",
    idempotency_key: "quota-test-key-0001",
  },
  allowance: { daily_tokens_per_user: 50000, daily_requests_per_user: 20 },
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
      if (path.includes("/quota-adjustments")) return reply(201, ADJUST);
      if (path.includes("/quota")) return reply(200, DETAIL);
      if (path.includes("/users")) return reply(200, OVERVIEW);
      return reply(404, { ok: false, error: "not_found" });
    })
  );
}

describe("AdminAiUsers quota management", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    stubApi();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("shows real usage, UTC daily quota day and no conversation content", async () => {
    render(<AdminAiUsers />);
    await waitFor(() => expect(screen.getAllByText("u#12").length).toBeGreaterThan(0));
    expect(await screen.findByText(/UTC quota day 2026-01-02/)).toBeInTheDocument();
    expect(screen.getAllByText(/200,000/).length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Adjustment audit trail" })).toBeInTheDocument();
    expect(screen.queryByText(/conversation/i)).not.toBeInTheDocument();
  });

  it("submits an Owner quota adjustment with reason and idempotency key", async () => {
    render(<AdminAiUsers />);
    await screen.findByText("u#12");
    await userEvent.type(screen.getByLabelText(/New allowance/), "50000");
    await userEvent.type(screen.getByLabelText(/Reason/), "Owner approved reduced research allowance");
    await userEvent.click(screen.getByRole("button", { name: "Apply allowance change" }));

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(/usage events untouched/i);
    });
    const adjustment = calls.find((c) => c.method === "POST" && c.path.includes("/quota-adjustments"));
    expect(adjustment).toBeDefined();
    expect(adjustment?.body).toMatchObject({
      field: "daily_tokens_per_user",
      value: 50000,
      reason: "Owner approved reduced research allowance",
    });
    expect(String((adjustment?.body as Record<string, unknown>).idempotency_key).length).toBeGreaterThanOrEqual(8);
  });
});
