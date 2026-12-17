import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AdminEmailDomains from "./AdminEmailDomains";
import {
  adminAddEmailDomain,
  adminDeleteEmailDomain,
  adminEmailDomains,
  type EmailDomainEntry,
} from "../../api/admin";

vi.mock("../../api/admin", () => ({
  adminEmailDomains: vi.fn(),
  adminAddEmailDomain: vi.fn(),
  adminDeleteEmailDomain: vi.fn(),
}));

const DOMAINS: EmailDomainEntry[] = [
  { domain: "gmail.com", createdAt: "2026-12-16 10:00:00", updatedAt: "2026-12-16 10:00:00" },
  { domain: "qq.com", createdAt: "2026-12-16 10:00:00", updatedAt: "2026-12-16 10:00:00" },
];

describe("admin email domain allowlist page", () => {
  beforeEach(() => {
    vi.mocked(adminEmailDomains).mockReset().mockResolvedValue({ ok: true, domains: DOMAINS });
    vi.mocked(adminAddEmailDomain).mockReset();
    vi.mocked(adminDeleteEmailDomain).mockReset();
  });

  it("shows a loading state and then renders the real allowlist rows", async () => {
    let resolveList: (value: { ok: true; domains: EmailDomainEntry[] }) => void = () => {};
    vi.mocked(adminEmailDomains).mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      })
    );

    render(<AdminEmailDomains />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading email domains…");

    resolveList({ ok: true, domains: DOMAINS });

    expect(await screen.findByText("gmail.com")).toBeInTheDocument();
    expect(screen.getByText("qq.com")).toBeInTheDocument();
    expect(screen.getByText("2 domains")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete gmail.com" })).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows an empty state when no domains are configured", async () => {
    vi.mocked(adminEmailDomains).mockResolvedValue({ ok: true, domains: [] });
    render(<AdminEmailDomains />);

    expect(
      await screen.findByText(/No email domains are allowed yet/)
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows a load error with a working retry action", async () => {
    vi.mocked(adminEmailDomains)
      .mockResolvedValueOnce({
        ok: false,
        code: "network_error",
        message: "Network connection failed. Check your connection and try again.",
      })
      .mockResolvedValueOnce({ ok: true, domains: DOMAINS });

    const user = userEvent.setup();
    render(<AdminEmailDomains />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Network connection failed. Check your connection and try again."
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("gmail.com")).toBeInTheDocument();
  });

  it("blocks an empty submission before calling the API", async () => {
    const user = userEvent.setup();
    render(<AdminEmailDomains />);
    await screen.findByText("gmail.com");

    await user.click(screen.getByRole("button", { name: "Add domain" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Enter an email domain.");
    expect(adminAddEmailDomain).not.toHaveBeenCalled();
  });

  it("adds a valid domain, clears the input and refreshes the list", async () => {
    const added: EmailDomainEntry = {
      domain: "example.org",
      createdAt: "2026-12-16 11:00:00",
      updatedAt: "2026-12-16 11:00:00",
    };
    vi.mocked(adminAddEmailDomain).mockResolvedValue({ ok: true, domain: added });
    vi.mocked(adminEmailDomains)
      .mockResolvedValueOnce({ ok: true, domains: DOMAINS })
      .mockResolvedValueOnce({ ok: true, domains: [...DOMAINS, added] });

    const user = userEvent.setup();
    render(<AdminEmailDomains />);
    await screen.findByText("gmail.com");

    const input = screen.getByLabelText("Add email domain");
    await user.type(input, "  Example.ORG  ");
    await user.click(screen.getByRole("button", { name: "Add domain" }));

    expect(adminAddEmailDomain).toHaveBeenCalledWith("Example.ORG");
    expect(
      await screen.findByText("example.org is now allowed for registration.")
    ).toBeInTheDocument();
    expect(await screen.findByText("example.org")).toBeInTheDocument();
    expect(input).toHaveValue("");
    expect(adminEmailDomains).toHaveBeenCalledTimes(2);
  });

  it("shows duplicate-domain feedback from the server", async () => {
    vi.mocked(adminAddEmailDomain).mockResolvedValue({
      ok: false,
      code: "domain_exists",
      message: "This email domain is already on the allowlist.",
      fields: { domain: "This email domain is already on the allowlist." },
    });

    const user = userEvent.setup();
    render(<AdminEmailDomains />);
    await screen.findByText("gmail.com");

    await user.type(screen.getByLabelText("Add email domain"), "GMAIL.COM");
    await user.click(screen.getByRole("button", { name: "Add domain" }));

    expect(adminAddEmailDomain).toHaveBeenCalledWith("GMAIL.COM");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This email domain is already on the allowlist."
    );
    // Input keeps the value so the administrator can correct it.
    expect(screen.getByLabelText("Add email domain")).toHaveValue("GMAIL.COM");
  });

  it("shows invalid-domain feedback from the server", async () => {
    vi.mocked(adminAddEmailDomain).mockResolvedValue({
      ok: false,
      code: "validation_failed",
      message: "Enter a valid email domain, for example gmail.com.",
      fields: { domain: "Enter a valid email domain, for example gmail.com." },
    });

    const user = userEvent.setup();
    render(<AdminEmailDomains />);
    await screen.findByText("gmail.com");

    await user.type(screen.getByLabelText("Add email domain"), "https://bad");
    await user.click(screen.getByRole("button", { name: "Add domain" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Enter a valid email domain, for example gmail.com."
    );
  });

  it("requires confirmation before deleting and supports cancelling", async () => {
    vi.mocked(adminDeleteEmailDomain).mockResolvedValue({
      ok: true,
      removed: true,
      domain: "gmail.com",
    });
    vi.mocked(adminEmailDomains)
      .mockResolvedValueOnce({ ok: true, domains: DOMAINS })
      .mockResolvedValueOnce({ ok: true, domains: [DOMAINS[1]] });

    const user = userEvent.setup();
    render(<AdminEmailDomains />);
    await screen.findByText("gmail.com");

    const row = screen.getByText("gmail.com").closest("tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Delete gmail.com" }));

    expect(adminDeleteEmailDomain).not.toHaveBeenCalled();
    expect(within(row).getByText("Remove this domain?")).toBeInTheDocument();

    await user.click(within(row).getByRole("button", { name: "Cancel delete gmail.com" }));
    expect(screen.queryByRole("button", { name: "Confirm delete gmail.com" })).not.toBeInTheDocument();
    expect(adminDeleteEmailDomain).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Delete gmail.com" }));
    await user.click(screen.getByRole("button", { name: "Confirm delete gmail.com" }));

    expect(adminDeleteEmailDomain).toHaveBeenCalledWith("gmail.com");
    expect(
      await screen.findByText("gmail.com was removed from the allowlist. Existing accounts are unaffected.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete gmail.com" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete qq.com" })).toBeInTheDocument();
  });

  it("keeps the domain and surfaces an error when deletion fails", async () => {
    vi.mocked(adminDeleteEmailDomain).mockResolvedValue({
      ok: false,
      code: "network_error",
      message: "Network connection failed. Check your connection and try again.",
    });

    const user = userEvent.setup();
    render(<AdminEmailDomains />);
    await screen.findByText("gmail.com");

    await user.click(screen.getByRole("button", { name: "Delete gmail.com" }));
    await user.click(screen.getByRole("button", { name: "Confirm delete gmail.com" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Network connection failed. Check your connection and try again."
    );
    expect(screen.getByRole("button", { name: "Delete gmail.com" })).toBeInTheDocument();
  });
});
