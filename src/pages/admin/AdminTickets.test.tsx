import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AdminTickets from "./AdminTickets";
import {
  adminTicket,
  adminTicketReply,
  adminTicketStatus,
  adminTickets,
  type TicketDetail,
} from "../../api/admin";

vi.mock("../../api/admin", () => ({
  adminTickets: vi.fn(),
  adminTicket: vi.fn(),
  adminTicketReply: vi.fn(),
  adminTicketStatus: vi.fn(),
  adminTicketReopen: vi.fn(),
}));

const detail: TicketDetail = {
  reference: "NX-ADM0001",
  type: "bug",
  title: "Export is broken",
  description: "Clicking export produces no file at all.",
  status: "open",
  submitterName: "Alex",
  contactEmail: "alex@gmail.com",
  isAnonymous: false,
  createdAt: "2026-12-06 10:00:00",
  updatedAt: "2026-12-06 11:00:00",
  closedAt: null,
  thread: [
    { id: 1, author: "visitor", visibility: "public", authorName: "You", body: "Original report", createdAt: "2026-12-06 10:00:00" },
    { id: 2, author: "admin", visibility: "internal", authorName: "Agent", body: "INTERNAL: do not show", createdAt: "2026-12-06 10:30:00" },
  ],
  history: [],
};

describe("admin ticket console", () => {
  beforeEach(() => {
    vi.mocked(adminTickets).mockReset().mockResolvedValue({
      ok: true,
      total: 1,
      tickets: [{
        reference: detail.reference,
        type: "bug",
        title: detail.title,
        status: "open",
        description_preview: "Clicking export…",
        contact_email: "alex@gmail.com",
        submitter_name: "Alex",
        admin_unread: 1,
        created_at: detail.createdAt,
        updated_at: detail.updatedAt,
        isAnonymous: false,
        adminUnread: true,
      }],
    });
    vi.mocked(adminTicket).mockReset().mockResolvedValue({ ok: true, ticket: detail });
    vi.mocked(adminTicketReply).mockReset().mockResolvedValue({ ok: true });
    vi.mocked(adminTicketStatus).mockReset().mockResolvedValue({ ok: true });
  });

  it("renders internal notes distinctly and submits a note with explicit visibility", async () => {
    const user = userEvent.setup();
    render(<AdminTickets />);

    await user.click(await screen.findByText("Export is broken"));
    expect(await screen.findByText("INTERNAL: do not show")).toBeInTheDocument();
    expect(screen.getByText(/Internal only/)).toBeInTheDocument();

    await user.type(screen.getByLabelText("Reply body"), "Checked with engineering");
    await user.selectOptions(screen.getByLabelText("Reply visibility"), "internal");
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(adminTicketReply).toHaveBeenCalledWith("NX-ADM0001", "Checked with engineering", "internal")
    );
    expect(await screen.findByText(/Internal note saved/)).toBeInTheDocument();
  });

  it("shows a backend error when a status transition is refused", async () => {
    vi.mocked(adminTicketStatus).mockResolvedValue({
      ok: false,
      code: "invalid_transition",
      message: "Cannot move a ticket from open to new.",
      status: 409,
    });
    const user = userEvent.setup();
    render(<AdminTickets />);
    await user.click(await screen.findByText("Export is broken"));
    await user.selectOptions(await screen.findByLabelText("Status"), "new");
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot move a ticket");
  });
});
