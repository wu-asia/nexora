import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import Ticket from "./Ticket";
import { lookupTicket, replyToTicket, type TicketDetail } from "../api/feedback";

vi.mock("../api/feedback", () => ({
  lookupTicket: vi.fn(),
  replyToTicket: vi.fn(),
}));

const PAIR = { reference: "NX-ABC12345", accessToken: "access-token-123456789" };
const STORAGE_KEY = "nexora.ticket.credentials.v1";

function makeTicket(overrides: Partial<TicketDetail> = {}): TicketDetail {
  return {
    reference: PAIR.reference,
    type: "bug",
    title: "Export button broken",
    description: "Clicking export on the reports page produces no file at all.",
    status: "open",
    createdAt: "2026-12-06 10:00:00",
    updatedAt: "2026-12-06 11:00:00",
    closedAt: null,
    isAnonymous: false,
    submitterName: "Me",
    thread: [
      {
        id: 1,
        author: "visitor",
        authorName: "You",
        body: "Clicking export on the reports page produces no file at all.",
        createdAt: "2026-12-06 10:00:00",
      },
      {
        id: 2,
        author: "admin",
        authorName: "Support",
        body: "We are looking into it now.",
        createdAt: "2026-12-06 11:00:00",
      },
    ],
    history: [{ from: null, to: "new", at: "2026-12-06 10:00:00" }],
    ...overrides,
  };
}

function withCredentials(state: typeof PAIR = PAIR) {
  return (
    <MemoryRouter initialEntries={[{ pathname: "/ticket", state }]}>
      <Ticket />
    </MemoryRouter>
  );
}

describe("Ticket page", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test");
    sessionStorage.clear();
    vi.mocked(lookupTicket).mockReset();
    vi.mocked(replyToTicket).mockReset();
  });

  afterEach(() => vi.unstubAllEnvs());

  it("restores saved credentials after a refresh and looks the ticket up once", async () => {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(PAIR));
    vi.mocked(lookupTicket).mockResolvedValue({ ok: true, ticket: makeTicket() });

    render(
      <MemoryRouter initialEntries={["/ticket"]}>
        <Ticket />
      </MemoryRouter>
    );

    expect(await screen.findByText("NX-ABC12345")).toBeInTheDocument();
    expect(lookupTicket).toHaveBeenCalledTimes(1);
    expect(lookupTicket).toHaveBeenCalledWith(PAIR.reference, PAIR.accessToken);
    expect(screen.getByText("We are looking into it now.")).toBeInTheDocument();
    expect(screen.getByText(/Support · Support/)).toBeInTheDocument();
  });

  it("shows an unknown ticket error and clears the stored pair", async () => {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(PAIR));
    vi.mocked(lookupTicket).mockResolvedValue({
      ok: false,
      code: "invalid_credentials",
      message: "We could not find a request with that reference and access code.",
      status: 404,
    });

    render(
      <MemoryRouter initialEntries={["/ticket"]}>
        <Ticket />
      </MemoryRouter>
    );

    expect(
      await screen.findByText(/We could not find a request/)
    ).toBeInTheDocument();
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(screen.getByLabelText("Ticket reference")).toBeInTheDocument();
  });

  it("shows an invalid credential error", async () => {
    vi.mocked(lookupTicket).mockResolvedValue({
      ok: false,
      code: "invalid_credentials",
      message: "The ticket reference or access code is incorrect. Check both and try again.",
      status: 404,
    });

    render(withCredentials());

    expect(
      await screen.findByText("The ticket reference or access code is incorrect. Check both and try again.")
    ).toBeInTheDocument();
  });

  it("posts a visitor reply and appends it to the thread", async () => {
    vi.mocked(lookupTicket).mockResolvedValue({ ok: true, ticket: makeTicket() });
    vi.mocked(replyToTicket).mockResolvedValue({
      ok: true,
      reply: { id: 3, author: "visitor", authorName: "You", body: "Still happening." },
      status: "open",
      updatedAt: "2026-12-06 12:00:00",
    });

    const user = userEvent.setup();
    render(withCredentials());

    const textarea = await screen.findByPlaceholderText("Add detail or reply to the support team...");
    await user.type(textarea, "Still happening.");
    await user.click(screen.getByRole("button", { name: /Send reply/ }));

    expect(replyToTicket).toHaveBeenCalledWith(
      PAIR.reference,
      PAIR.accessToken,
      "Still happening."
    );
    expect(await screen.findByText(/Reply sent/)).toBeInTheDocument();
    expect(await screen.findAllByText("Still happening.")).toHaveLength(1);
  });

  it("prevents duplicate replies while one is in flight", async () => {
    vi.mocked(lookupTicket).mockResolvedValue({ ok: true, ticket: makeTicket() });
    vi.mocked(replyToTicket).mockImplementation(
      () => new Promise(() => {}) as ReturnType<typeof replyToTicket>
    );

    const user = userEvent.setup();
    render(withCredentials());

    const textarea = await screen.findByPlaceholderText("Add detail or reply to the support team...");
    await user.type(textarea, "Duplicate probe");
    const button = screen.getByRole("button", { name: /Send reply/ });
    await user.click(button);
    await user.click(button);

    expect(replyToTicket).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(button).toBeDisabled());
  });

  it("disables replies on a closed ticket", async () => {
    vi.mocked(lookupTicket).mockResolvedValue({
      ok: true,
      ticket: makeTicket({ status: "closed", closedAt: "2026-12-06 12:00:00" }),
    });

    render(withCredentials());

    expect(await screen.findByText("Closed")).toBeInTheDocument();
    expect(
      await screen.findByText(/This ticket is closed and can no longer be replied to/)
    ).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Add detail or reply to the support team...")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Send reply/ })).not.toBeInTheDocument();
  });

  it("clears the saved credential on request", async () => {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(PAIR));
    vi.mocked(lookupTicket).mockResolvedValue({ ok: true, ticket: makeTicket() });

    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/ticket"]}>
        <Ticket />
      </MemoryRouter>
    );

    await screen.findByText("NX-ABC12345");
    await user.click(
      screen.getByRole("button", { name: /Forget the credentials saved in this tab/ })
    );

    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(await screen.findByLabelText("Ticket reference")).toBeInTheDocument();
  });

  it("renders the lookup form on a mobile viewport", async () => {
    window.innerWidth = 375;
    render(
      <MemoryRouter initialEntries={["/ticket"]}>
        <Ticket />
      </MemoryRouter>
    );

    expect(await screen.findByLabelText("Ticket reference")).toBeInTheDocument();
    expect(screen.getByLabelText("Access code")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Track ticket/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Submit a new ticket/ })).toBeInTheDocument();
  });
});
