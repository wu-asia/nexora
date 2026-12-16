import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import Support from "./Support";
import {
  createTicket,
  getFeedbackMeta,
  getFeedbackToken,
} from "../api/feedback";
import { useEmailVerification } from "../hooks/useEmailVerification";
import type { VerificationState } from "../hooks/useEmailVerification";

vi.mock("../api/feedback", () => ({
  createTicket: vi.fn(),
  getFeedbackMeta: vi.fn(),
  getFeedbackToken: vi.fn(),
}));

vi.mock("../hooks/useEmailVerification", () => ({
  useEmailVerification: vi.fn(),
}));

const noop = vi.fn(async () => {});

function makeVerification(overrides: Partial<VerificationState> = {}): VerificationState {
  return {
    phase: "idle",
    code: "",
    cooldown: 0,
    error: "",
    isVerified: false,
    proofToken: "",
    verifiedEmail: "",
    quotaRemaining: null,
    requestCode: noop,
    setCode: vi.fn(),
    submitCode: noop,
    reset: vi.fn(),
    ...overrides,
  };
}

async function fillForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText(/^Email address/), "me@example.com");
  await user.selectOptions(await screen.findByLabelText(/^Category/), "bug");
  await user.type(await screen.findByLabelText(/^Subject/), "Export button broken");
  await user.type(
    await screen.findByLabelText(/^Description/),
    "Clicking export on the reports page produces no file at all."
  );
}

describe("Support page", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    sessionStorage.clear();
    vi.mocked(getFeedbackToken).mockResolvedValue({ ok: true, token: "form-123" });
    vi.mocked(getFeedbackMeta).mockResolvedValue({
      ok: true,
      types: [
        { value: "bug", label: "Bug report", description: "Something is broken." },
        { value: "feature", label: "Feature request", description: "An idea." },
        { value: "question", label: "Question", description: "A question." },
        { value: "other", label: "Other", description: "Anything else." },
      ],
      limits: {
        title: { min: 4, max: 140 },
        description: { min: 20, max: 5000 },
        reply: { min: 1, max: 5000 },
        name: { min: 2, max: 80 },
      },
      site: { publicOrigin: "https://site.test" },
    });
    vi.mocked(createTicket).mockReset();
    vi.mocked(useEmailVerification).mockReturnValue(makeVerification());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("blocks submission until the email proof is ready", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Support />
      </MemoryRouter>
    );

    await fillForm(user);
    await user.click(
      screen.getByRole("button", { name: /Verify email to submit/ })
    );

    expect(createTicket).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/Verify your email address before submitting a ticket/)
    ).toBeInTheDocument();
  });

  it("creates a ticket with the proof token and shows the credentials once", async () => {
    vi.mocked(useEmailVerification).mockReturnValue(
      makeVerification({
        phase: "verified",
        isVerified: true,
        proofToken: "proof-123",
        verifiedEmail: "me@example.com",
      })
    );
    vi.mocked(createTicket).mockResolvedValue({
      ok: true,
      reference: "NX-ABC12345",
      accessToken: "access-token-123456789",
      ticket: { title: "Export button broken" } as never,
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Support />
      </MemoryRouter>
    );

    await fillForm(user);
    await user.click(screen.getByRole("button", { name: /Submit ticket/ }));

    expect(await screen.findByText("Ticket created")).toBeInTheDocument();
    expect(screen.getByText("NX-ABC12345")).toBeInTheDocument();
    expect(screen.getByText("access-token-123456789")).toBeInTheDocument();
    expect(createTicket).toHaveBeenCalledTimes(1);
    expect(createTicket).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "me@example.com",
        formToken: "form-123",
        emailProofToken: "proof-123",
      })
    );
    expect(sessionStorage.getItem("nexora.ticket.credentials.v1")).toContain(
      "NX-ABC12345"
    );
  });

  it("shows a server error and no success panel when creation fails", async () => {
    vi.mocked(useEmailVerification).mockReturnValue(
      makeVerification({
        phase: "verified",
        isVerified: true,
        proofToken: "proof-123",
        verifiedEmail: "me@example.com",
      })
    );
    vi.mocked(createTicket).mockResolvedValue({
      ok: false,
      code: "rate_limited",
      message: "Too many requests. Please wait and try again.",
      status: 429,
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Support />
      </MemoryRouter>
    );

    await fillForm(user);
    await user.click(screen.getByRole("button", { name: /Submit ticket/ }));

    expect(
      await screen.findByText("Too many requests. Please wait and try again.")
    ).toBeInTheDocument();
    expect(screen.queryByText("Ticket created")).not.toBeInTheDocument();
  });

  it("prevents duplicate submissions while a request is in flight", async () => {
    vi.mocked(useEmailVerification).mockReturnValue(
      makeVerification({
        phase: "verified",
        isVerified: true,
        proofToken: "proof-123",
        verifiedEmail: "me@example.com",
      })
    );
    vi.mocked(createTicket).mockImplementation(
      () => new Promise(() => {}) as ReturnType<typeof createTicket>
    );

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Support />
      </MemoryRouter>
    );

    await fillForm(user);
    const button = screen.getByRole("button", { name: /Submit ticket/ });
    await user.click(button);
    await user.click(button);

    expect(createTicket).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(button).toBeDisabled());
  });

  it("renders all controls on a mobile viewport", async () => {
    window.innerWidth = 375;
    render(
      <MemoryRouter>
        <Support />
      </MemoryRouter>
    );

    expect(await screen.findByLabelText(/^Email address/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Category/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Subject/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Description/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Verify email to submit/ })).toBeInTheDocument();
    expect(screen.getByText("Create a ticket")).toBeInTheDocument();
  });
});
