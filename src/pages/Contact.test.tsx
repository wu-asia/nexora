import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import Contact from "./Contact";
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

async function fillForm(
  user: ReturnType<typeof userEvent.setup>,
  { email = "guest@example.com" }: { email?: string } = {}
) {
  await user.type(await screen.findByLabelText(/^Name/), "Ada Guest");
  await user.type(screen.getByLabelText(/^Email/), email);
  await user.selectOptions(screen.getByLabelText(/^Category/), "question");
  await user.type(screen.getByLabelText(/^Subject/), "Cannot export report");
  await user.type(
    screen.getByLabelText(/^Message/),
    "Clicking export produces no file at all."
  );
}

function renderContact() {
  return render(
    <MemoryRouter>
      <Contact />
    </MemoryRouter>
  );
}

describe("Contact page (guest ticket submission)", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    sessionStorage.clear();
    vi.mocked(getFeedbackToken).mockReset().mockResolvedValue({ ok: true, token: "form-123" });
    vi.mocked(getFeedbackMeta).mockReset().mockResolvedValue({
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

  it("keeps the guest fields and blocks submission until email verification", async () => {
    const user = userEvent.setup();
    renderContact();

    expect(screen.getByLabelText(/^Name/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Email/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Category/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Subject/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Message/)).toBeInTheDocument();

    await fillForm(user);
    await user.click(screen.getByRole("button", { name: /Verify email to submit/ }));

    expect(createTicket).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/Verify your email address before submitting a ticket/)
    ).toBeInTheDocument();
  });

  it("creates a ticket with a reference and access code after verification", async () => {
    vi.mocked(useEmailVerification).mockReturnValue(
      makeVerification({
        phase: "verified",
        isVerified: true,
        proofToken: "proof-123",
        verifiedEmail: "guest@example.com",
      })
    );
    vi.mocked(createTicket).mockResolvedValue({
      ok: true,
      reference: "NX-GUEST123",
      accessToken: "access-token-123456789",
      ticket: { title: "Cannot export report" } as never,
    });

    const user = userEvent.setup();
    renderContact();

    await fillForm(user);
    await user.click(screen.getByRole("button", { name: /Submit ticket/ }));

    expect(await screen.findByText("Ticket created")).toBeInTheDocument();
    expect(screen.getByText("NX-GUEST123")).toBeInTheDocument();
    expect(screen.getByText("access-token-123456789")).toBeInTheDocument();
    expect(createTicket).toHaveBeenCalledTimes(1);
    expect(createTicket).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "question",
        title: "Cannot export report",
        description: "Clicking export produces no file at all.",
        name: "Ada Guest",
        email: "guest@example.com",
        formToken: "form-123",
        emailProofToken: "proof-123",
      })
    );
    expect(sessionStorage.getItem("nexora.ticket.credentials.v1")).toContain(
      "NX-GUEST123"
    );
  });

  it("validates required fields before contacting the API", async () => {
    vi.mocked(useEmailVerification).mockReturnValue(
      makeVerification({
        phase: "verified",
        isVerified: true,
        proofToken: "proof-123",
        verifiedEmail: "guest@example.com",
      })
    );
    const user = userEvent.setup();
    renderContact();

    await user.type(screen.getByLabelText(/^Email/), "guest@example.com");
    await user.click(screen.getByRole("button", { name: /Submit ticket/ }));

    expect(await screen.findByText("Enter your name.")).toBeInTheDocument();
    expect(screen.getByText("Choose a category.")).toBeInTheDocument();
    expect(screen.getByText("Enter a subject.")).toBeInTheDocument();
    expect(screen.getByText("Enter a message.")).toBeInTheDocument();
    expect(createTicket).not.toHaveBeenCalled();
  });

  it("shows a server error without showing a ticket reference", async () => {
    vi.mocked(useEmailVerification).mockReturnValue(
      makeVerification({
        phase: "verified",
        isVerified: true,
        proofToken: "proof-123",
        verifiedEmail: "guest@example.com",
      })
    );
    vi.mocked(createTicket).mockResolvedValue({
      ok: false,
      code: "rate_limited",
      message: "Too many requests. Please wait and try again.",
      status: 429,
    });

    const user = userEvent.setup();
    renderContact();

    await fillForm(user);
    await user.click(screen.getByRole("button", { name: /Submit ticket/ }));

    expect(
      await screen.findByText("Too many requests. Please wait and try again.")
    ).toBeInTheDocument();
    expect(screen.queryByText("Ticket created")).not.toBeInTheDocument();
  });
});
