import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import AdminAiDashboard from "./AdminAiDashboard";
import { AI_CHAT_TIMEOUT_MS } from "../../../api/account";

/**
 * Phase 11 — Dashboard failure telemetry must never render a missing value
 * as a number. The 2026-12-31 production incident produced a timeout log row
 * with http_status = NULL and latency_ms = NULL; the old Dashboard showed
 * "0 ms", which looked like an instant failure instead of a 32s upstream wait.
 */

interface Call {
  method: string;
  path: string;
}

function reply(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const TIMEOUT_LOG = {
  ok: true,
  logs: [
    {
      id: 1,
      status: "timeout",
      error_code: "AI_REQUEST_TIMEOUT",
      error_category: "timeout",
      http_status: null,
      latency_ms: null,
      created_at: "2026-12-31 07:50:45",
    },
  ],
  total: 1,
  limit: 5,
  offset: 0,
};

function stubApi(logsBody: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const path = url.pathname + url.search;
      if (path.includes("/statistics")) {
        return reply(200, {
          ok: true,
          summary: {
            total_requests: 1,
            success_count: 0,
            success_rate: 0,
            failed_count: 0,
            timeout_count: 1,
            avg_latency_ms: null,
            prompt_tokens: 0,
            completion_tokens: 0,
            total_tokens: 0,
          },
          by_model: [],
          by_error_category: [{ error_category: "timeout", count: 1 }],
          by_day: [],
        });
      }
      if (path.includes("/settings")) {
        return reply(200, { ok: true, settings: {}, resolved: {} });
      }
      if (path.includes("/providers")) return reply(200, { ok: true, providers: [] });
      if (path.includes("/health")) {
        return reply(200, {
          ok: true,
          status: "ready",
          chat_enabled: true,
          scheduling_enabled: true,
          providers_enabled: 1,
          providers_total: 1,
          models_enabled: 1,
          models_total: 1,
          secrets_configured: 1,
        });
      }
      if (path.includes("/logs")) return reply(200, logsBody);
      return reply(200, { ok: true });
    })
  );
}

function renderDashboard() {
  return render(
    <MemoryRouter initialEntries={["/admin/ai"]}>
      <AdminAiDashboard />
    </MemoryRouter>
  );
}

describe("AdminAiDashboard failure telemetry rendering", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("renders NULL http status and NULL latency as an em dash, never as 0", async () => {
    stubApi(TIMEOUT_LOG);
    renderDashboard();

    await waitFor(() => {
      expect(screen.getByText(/AI_REQUEST_TIMEOUT/)).toBeInTheDocument();
    });
    const line = screen.getByText(/HTTP —/);
    expect(line.textContent).toContain("—");
    expect(line.textContent).not.toContain("0 ms");
  });

  it("still renders a real latency value as a number", async () => {
    stubApi({
      ok: true,
      logs: [
        {
          id: 2,
          status: "timeout",
          error_code: "AI_REQUEST_TIMEOUT",
          error_category: "timeout",
          http_status: null,
          latency_ms: 31842,
          created_at: "2026-12-31 07:50:45",
        },
      ],
      total: 1,
      limit: 5,
      offset: 0,
    });
    renderDashboard();

    await waitFor(() => {
      expect(screen.getByText(/AI_REQUEST_TIMEOUT/)).toBeInTheDocument();
    });
    expect(screen.getByText(/31842 ms/)).toBeInTheDocument();
  });

  it("the AI chat client uses a 120s budget that outlives the 90s gateway deadline", () => {
    expect(AI_CHAT_TIMEOUT_MS).toBe(120_000);
    expect(AI_CHAT_TIMEOUT_MS).toBeGreaterThan(90_000);
  });
});
