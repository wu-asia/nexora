import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AdminAdmins from "./AdminAdmins";
import { adminAddAdmin, adminAdmins } from "../../api/admin";

vi.mock("../../api/admin", () => ({
  adminAdmins: vi.fn(),
  adminAddAdmin: vi.fn(),
  adminChangeRole: vi.fn(),
  adminDeleteAdmin: vi.fn(),
}));

describe("administrator console", () => {
  beforeEach(() => {
    vi.mocked(adminAdmins).mockReset().mockResolvedValue({ ok: true, admins: [] });
    vi.mocked(adminAddAdmin).mockReset();
  });

  it("blocks a username with illegal characters before calling the API", async () => {
    const user = userEvent.setup();
    render(<AdminAdmins />);

    await user.type(screen.getByLabelText("New administrator email"), "new@gmail.com");
    await user.type(screen.getByLabelText("Username"), "Alex-123");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(
      screen.getByText("Username can only contain English letters, numbers, and underscores.")
    ).toBeInTheDocument();
    expect(adminAddAdmin).not.toHaveBeenCalled();
  });

  it("sends a valid username and surfaces the server's duplicate message", async () => {
    const user = userEvent.setup();
    vi.mocked(adminAddAdmin).mockResolvedValue({
      ok: false,
      code: "username_taken",
      message: "This username is already taken. Please choose another one.",
      fields: { username: "This username is already taken. Please choose another one." },
    });
    render(<AdminAdmins />);

    await user.type(screen.getByLabelText("New administrator email"), "new@gmail.com");
    await user.type(screen.getByLabelText("Username"), "Alex_123");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(adminAddAdmin).toHaveBeenCalledWith({
      email: "new@gmail.com",
      username: "Alex_123",
      displayName: "",
      role: "admin",
    });
    expect(
      await screen.findByText("This username is already taken. Please choose another one.")
    ).toBeInTheDocument();
  });

  it("leaves the username optional for address-derived accounts", async () => {
    const user = userEvent.setup();
    vi.mocked(adminAddAdmin).mockResolvedValue({
      ok: true,
      admin: { id: 1, email: "new@gmail.com", role: "admin" },
    } as never);
    render(<AdminAdmins />);

    await user.type(screen.getByLabelText("New administrator email"), "new@gmail.com");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(adminAddAdmin).toHaveBeenCalledWith({
      email: "new@gmail.com",
      username: undefined,
      displayName: "",
      role: "admin",
    });
    expect(
      await screen.findByText(/Administrator added/)
    ).toBeInTheDocument();
  });
});
