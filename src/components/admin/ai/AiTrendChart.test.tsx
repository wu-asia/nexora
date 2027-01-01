import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AiTrendChart from "./AiTrendChart";
import type { AiTrendPoint } from "../../../api/admin";

const POINTS: AiTrendPoint[] = [
  {
    day: "2026-01-01", requests: 4, successes: 3, failures: 1, timeouts: 0, cancelled: 0,
    streaming_requests: 2, success_rate: 75, avg_latency_ms: 200,
    prompt_tokens: 40, completion_tokens: 20, total_tokens: 60,
  },
  {
    day: "2026-01-02", requests: 8, successes: 8, failures: 0, timeouts: 0, cancelled: 0,
    streaming_requests: 8, success_rate: 100, avg_latency_ms: null,
    prompt_tokens: 80, completion_tokens: 40, total_tokens: 120,
  },
];

describe("AiTrendChart", () => {
  it("renders an explicit empty state for empty or all-zero series", () => {
    const { rerender } = render(<AiTrendChart points={[]} metric="requests" />);
    expect(screen.getByText(/No requests data for this period/)).toBeInTheDocument();

    rerender(
      <AiTrendChart
        points={[{ ...POINTS[0], requests: 0, total_tokens: 0, success_rate: 0, failures: 0 }]}
        metric="requests"
      />
    );
    expect(screen.getByText(/No requests data for this period/)).toBeInTheDocument();
  });

  it("renders real bars and switches metrics without crashing on null latency", async () => {
    const onMetricChange = vi.fn();
    render(<AiTrendChart points={POINTS} metric="requests" onMetricChange={onMetricChange} />);
    expect(screen.getByRole("img", { name: /Daily Requests trend/i })).toBeInTheDocument();
    expect(screen.getByText("4")).toBeInTheDocument();
    expect(screen.getByText("8")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Tokens" }));
    expect(onMetricChange).toHaveBeenCalledWith("total_tokens");
    const { rerender } = render(<AiTrendChart points={POINTS} metric="total_tokens" />);
    expect(screen.getByText("60")).toBeInTheDocument();
    expect(screen.getByText("120")).toBeInTheDocument();

    // Null avg latency on one day must not produce NaN or a crash.
    rerender(<AiTrendChart points={POINTS} metric="avg_latency_ms" />);
    expect(screen.getByRole("img", { name: /Daily Avg latency trend/i })).toBeInTheDocument();
    rerender(<AiTrendChart points={POINTS} metric="failures" />);
    expect(screen.getByRole("img", { name: /Daily Failures trend/i })).toBeInTheDocument();
  });

  it("ignores malformed numeric values", () => {
    const bad = [{ ...POINTS[0], requests: Number.NaN }];
    expect(() => render(<AiTrendChart points={bad} metric="requests" />)).not.toThrow();
    expect(screen.getByText(/No requests data for this period/)).toBeInTheDocument();
  });
});
