import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import App from "../../App";
import { clearAccountCsrfToken, setAccountCsrfToken } from "../../api/account";

describe("legacy /ai-chat route", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    sessionStorage.clear();
    localStorage.clear();
    clearAccountCsrfToken();
    setAccountCsrfToken("csrf-user-1");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ({ ok: false, status: 401, json: async () => ({ ok: false, error: "unauthorized" }) } as unknown as Response)
      )
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("redirects to home and exposes only the single floating AI chat launcher", async () => {
    render(
      <MemoryRouter initialEntries={["/ai-chat"]}>
        <App />
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument());
    expect(screen.getAllByRole("button", { name: "Open Nexora AI chat" })).toHaveLength(1);
    expect(screen.getAllByRole("link").some((l) => l.getAttribute("href") === "/ai-chat")).toBe(false);
    expect(screen.queryByText("Nexora AI customer service")).not.toBeInTheDocument();
  });
});
