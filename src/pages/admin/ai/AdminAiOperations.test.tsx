import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import AdminAiDashboard from "./AdminAiDashboard";
import AdminAiStatistics from "./AdminAiStatistics";
import AdminAiLogs from "./AdminAiLogs";

function reply(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const STATS = {
  ok: true,
  period: { from: "2026-01-01 00:00:00", to: "2026-01-07 23:59:59", preset: "7d", timezone: "UTC" },
  summary: {
    total_requests: 10,
    success_count: 8,
    failed_count: 2,
    timeout_count: 1,
    cancelled_count: 1,
    fallback_count: 0,
    success_rate: 80,
    avg_latency_ms: 450,
    p50_latency_ms: 300,
    p95_latency_ms: 1200,
    prompt_tokens: 500,
    completion_tokens: 250,
    total_tokens: 750,
    usage_event_tokens: 750,
    token_basis_consistent: true,
    active_users: 2,
    estimated_cost_micros: 0,
  },
  inventory: { providers_total: 1, providers_enabled: 1, models_total: 1, models_enabled: 1, scheduling_enabled: true },
  trend: [
    { day: "2026-01-01", requests: 4, successes: 3, failures: 1, timeouts: 0, cancelled: 0, streaming_requests: 1, success_rate: 75, avg_latency_ms: 200, prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
    { day: "2026-01-02", requests: 6, successes: 5, failures: 1, timeouts: 1, cancelled: 1, streaming_requests: 6, success_rate: 83.33, avg_latency_ms: 600, prompt_tokens: 400, completion_tokens: 200, total_tokens: 600 },
  ],
  anomalies: [
    { key: "provider_timeout", label: "Provider timeout", recoverable: true, provider_fault: true, count: 1 },
    { key: "user_cancelled", label: "User cancelled", recoverable: false, provider_fault: false, count: 1 },
  ],
  by_model: [{ model_name: "deepseek-flash", requests: 10 }],
  by_error_category: [{ error_category: "timeout", requests: 1 }],
  by_day: [{ day: "2026-01-01", events: 4, total_tokens: 150 }],
};

const HEALTH = {
  ok: true,
  status: "ready",
  chat_enabled: true,
  scheduling_enabled: true,
  providers_enabled: 1,
  providers_total: 1,
  models_enabled: 1,
  models_total: 1,
  secrets_configured: 1,
  providers: [
    {
      id: 1, name: "njfu", display_name: "NJFU", enabled: true, secret_configured: true,
      key_hint: "***7890", enabled_models: 1, config_complete: true, state: "healthy",
      insufficient_data: false, requests: 10, successes: 8, failures: 2,
      success_rate: 80, avg_latency_ms: 450, last_success_at: "2026-01-02 10:00:00",
      last_failure_at: null, last_error_category: null, persistent_issue: false,
    },
  ],
};

let calls: string[] = [];

function stub() {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const path = url.pathname + url.search;
      calls.push(path);
      if (path.includes("/statistics")) return reply(200, STATS);
      if (path.includes("/settings")) return reply(200, { ok: true, settings: {}, resolved: {} });
      if (path.includes("/providers")) return reply(200, { ok: true, providers: [{ id: 1, name: "njfu", display_name: "NJFU", base_url: "https://acm.njfu.edu.cn/aihub/api/v1", enabled: true, secret: { key_hint: "***7890" } }] });
      if (path.includes("/health")) return reply(200, HEALTH);
      if (path.includes("/logs")) return reply(200, { ok: true, logs: [], pagination: { page: 1, pageSize: 25, total: 0, totalPages: 1 } });
      return reply(200, { ok: true });
    })
  );
}

describe("AI admin operations dashboard, statistics and logs", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    stub();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("Dashboard shows P50/P95, timeouts, cancellations, trend, provider health and UTC range", async () => {
    render(
      <MemoryRouter>
        <AdminAiDashboard />
      </MemoryRouter>
    );
    expect(await screen.findByText("300 ms / 1,200 ms")).toBeInTheDocument();
    expect(screen.getByText(/Timezone: UTC/)).toBeInTheDocument();
    expect(screen.getByText("Provider timeout")).toBeInTheDocument();
    expect(screen.getByText("User cancelled")).toBeInTheDocument();
    expect(screen.getByText(/7d success: 80%/)).toBeInTheDocument();
    expect(calls.some((c) => c.includes("/statistics?range=7d"))).toBe(true);

    await userEvent.selectOptions(screen.getByLabelText("Range"), "24h");
    await waitFor(() => {
      expect(calls.some((c) => c.includes("/statistics?range=24h"))).toBe(true);
    });
  });

  it("Statistics page shows ledger consistency and switches trend metrics", async () => {
    render(<AdminAiStatistics />);
    expect(await screen.findByText("Consistent")).toBeInTheDocument();
    expect(screen.getByText("Usage-event tokens")).toBeInTheDocument();
    expect(screen.getByText("Daily trend")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Failures" }));
    expect(screen.getByRole("button", { name: "Failures" })).toHaveAttribute("aria-pressed", "true");
  });

  it("Logs page sends all operator filters to the backend", async () => {
    render(<AdminAiLogs />);
    await screen.findByText("Request logs");
    await userEvent.selectOptions(screen.getByLabelText("Status"), "timeout");
    await userEvent.selectOptions(screen.getByLabelText("Request type"), "true");
    await userEvent.type(screen.getByLabelText("User ID"), "12");
    await userEvent.type(screen.getByLabelText("Request ID (exact)"), "req-abc-123");
    await userEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    await waitFor(() => {
      expect(calls.some((c) =>
        c.includes("/logs?") &&
        c.includes("status=timeout") &&
        c.includes("streaming=true") &&
        c.includes("user_id=12") &&
        c.includes("request_id=req-abc-123")
      )).toBe(true);
    });
  });
});
