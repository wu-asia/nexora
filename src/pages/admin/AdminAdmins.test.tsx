import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AdminAdmins from "./AdminAdmins";
import {
  adminAddAdmin,
  adminAdmin,
  adminAdminPermissions,
  adminAdmins,
  adminMe,
  adminDeleteAdmin,
  adminResetAdminPassword,
  adminRevokeAdminSessions,
  adminSetAdminDisabled,
  adminSetAdminPermissions,
  type AdminAccount,
} from "../../api/admin";

vi.mock("../../api/admin", () => ({
  adminAdmins: vi.fn(),
  adminAdmin: vi.fn(),
  adminAdminPermissions: vi.fn(),
  adminMe: vi.fn(),
  adminAddAdmin: vi.fn(),
  adminChangeRole: vi.fn(),
  adminDeleteAdmin: vi.fn(),
  adminResetAdminPassword: vi.fn(),
  adminRevokeAdminSessions: vi.fn(),
  adminSetAdminDisabled: vi.fn(),
  adminSetAdminPermissions: vi.fn(),
}));

function makeAdmin(overrides: Partial<AdminAccount> = {}): AdminAccount {
  return {
    id: 2,
    email: "agent@gmail.com",
    username: "agent",
    displayName: "Agent",
    role: "admin",
    disabled: false,
    mustChangePassword: false,
    deleted: false,
    deletedAt: null,
    createdAt: "2026-12-17 10:00:00",
    lastLoginAt: null,
    ...overrides,
  };
}

describe("administrator console", () => {
  beforeEach(() => {
    // Phase 4 adds confirmation prompts to high-risk lifecycle actions.
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(adminAdmins).mockReset().mockResolvedValue({ ok: true, admins: [] });
    vi.mocked(adminMe).mockReset().mockResolvedValue({
      ok: true,
      admin: {
        id: 1,
        email: "owner@gmail.com",
        displayName: "Owner",
        role: "owner",
      },
      permissions: [],
      actor: null,
      impersonation: null,
    });
    vi.mocked(adminAdmin).mockReset();
    vi.mocked(adminAdminPermissions).mockReset();
    vi.mocked(adminSetAdminPermissions).mockReset();
    vi.mocked(adminAddAdmin).mockReset();
    vi.mocked(adminDeleteAdmin).mockReset();
    vi.mocked(adminResetAdminPassword).mockReset();
    vi.mocked(adminRevokeAdminSessions).mockReset();
    vi.mocked(adminSetAdminDisabled).mockReset();
  });

  it("blocks a username with illegal characters before calling the API", async () => {
    const user = userEvent.setup();
    render(<AdminAdmins />);

    await user.type(screen.getByLabelText("New administrator email"), "new@gmail.com");
    await user.type(screen.getByLabelText("Username"), "Alex-123");
    await user.type(screen.getByLabelText("Initial password"), "Temp-Password-1");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(
      screen.getByText("Username can only contain English letters, numbers, and underscores.")
    ).toBeInTheDocument();
    expect(adminAddAdmin).not.toHaveBeenCalled();
  });

  it("sends a valid username, initial password and admin role, and surfaces the duplicate message", async () => {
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
    await user.type(screen.getByLabelText("Initial password"), "Temp-Password-1");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(adminAddAdmin).toHaveBeenCalledWith({
      email: "new@gmail.com",
      username: "Alex_123",
      displayName: "",
      password: "Temp-Password-1",
      role: "admin",
    });
    expect(
      await screen.findByText("This username is already taken. Please choose another one.")
    ).toBeInTheDocument();
  });

  it("leaves the username optional and shows the initial password exactly once", async () => {
    const user = userEvent.setup();
    vi.mocked(adminAddAdmin).mockResolvedValue({
      ok: true,
      admin: makeAdmin({ mustChangePassword: true }),
      initialPassword: "Temp-Password-1",
    });
    render(<AdminAdmins />);

    await user.type(screen.getByLabelText("New administrator email"), "new@gmail.com");
    await user.type(screen.getByLabelText("Initial password"), "Temp-Password-1");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(adminAddAdmin).toHaveBeenCalledWith({
      email: "new@gmail.com",
      username: undefined,
      displayName: "",
      password: "Temp-Password-1",
      role: "admin",
    });
    expect(await screen.findByText(/Administrator added/)).toBeInTheDocument();
    expect(screen.getByText("Temp-Password-1")).toBeInTheDocument();
    // The form clears the password so it is not retained in the page.
    expect(screen.getByLabelText("Initial password")).toHaveValue("");
  });

  it("resets an ordinary Admin password and shows the temporary password once", async () => {
    const user = userEvent.setup();
    vi.mocked(adminAdmins).mockResolvedValue({ ok: true, admins: [makeAdmin()] });
    vi.mocked(adminResetAdminPassword).mockResolvedValue({
      ok: true,
      admin: makeAdmin({ mustChangePassword: true }),
      temporaryPassword: "Reset-Temp-9",
      sessionsRevoked: 2,
    });
    render(<AdminAdmins />);

    await user.click(await screen.findByRole("button", { name: "Reset password" }));
    await user.type(screen.getByLabelText("New temporary password for agent@gmail.com"), "Reset-Temp-9");
    await user.click(screen.getByRole("button", { name: "Confirm reset" }));

    expect(adminResetAdminPassword).toHaveBeenCalledWith(2, "Reset-Temp-9");
    expect(await screen.findByText(/Password reset/)).toBeInTheDocument();
    expect(screen.getByText("Reset-Temp-9")).toBeInTheDocument();
  });

  it("suspends, restores, revokes sessions and deletes an ordinary Admin", async () => {
    const user = userEvent.setup();
    const admin = makeAdmin();
    vi.mocked(adminAdmins)
      .mockReset()
      .mockResolvedValueOnce({ ok: true, admins: [admin] })
      .mockResolvedValue({ ok: true, admins: [makeAdmin({ disabled: true })] });
    vi.mocked(adminSetAdminDisabled)
      .mockResolvedValueOnce({ ok: true, admin: makeAdmin({ disabled: true }) })
      .mockResolvedValueOnce({ ok: true, admin: makeAdmin({ disabled: false }) });
    vi.mocked(adminRevokeAdminSessions).mockResolvedValue({ ok: true, sessionsRevoked: 3 });
    vi.mocked(adminDeleteAdmin).mockResolvedValue({ ok: true, removed: true, softDeleted: true });
    render(<AdminAdmins />);

    await user.click(await screen.findByRole("button", { name: "Suspend" }));
    expect(adminSetAdminDisabled).toHaveBeenCalledWith(2, true);
    expect(await screen.findByText(/Administrator suspended/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Restore" }));
    expect(adminSetAdminDisabled).toHaveBeenCalledWith(2, false);

    await user.click(screen.getByRole("button", { name: "Revoke sessions" }));
    expect(adminRevokeAdminSessions).toHaveBeenCalledWith(2);
    expect(await screen.findByText("Revoked 3 active session(s).")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(adminDeleteAdmin).toHaveBeenCalledWith(2);
    expect(
      await screen.findByText(/Administrator deleted\. Audit log and ticket history are preserved/)
    ).toBeInTheDocument();
  });

  it("loads and displays an account detail without password material", async () => {
    const user = userEvent.setup();
    vi.mocked(adminAdmins).mockResolvedValue({ ok: true, admins: [makeAdmin()] });
    vi.mocked(adminAdmin).mockResolvedValue({
      ok: true,
      admin: makeAdmin({
        activeSessions: 2,
        passwordUpdatedAt: "2026-12-17 10:05:00",
        mustChangePassword: true,
      }),
    });
    render(<AdminAdmins />);

    await user.click(await screen.findByRole("button", { name: "Details" }));
    expect(adminAdmin).toHaveBeenCalledWith(2);
    expect(
      await screen.findByText(/active sessions 2/)
    ).toBeInTheDocument();
    expect(screen.getByText(/Password change required/)).toBeInTheDocument();
  });

  const definitions = [
    {
      key: "tickets.view",
      group: "tickets",
      description: "View customer ticket lists, threads and history.",
      ownerOnly: false,
    },
    {
      key: "audit.view",
      group: "audit",
      description: "Read the administrator audit log.",
      ownerOnly: false,
    },
    {
      key: "admins.manage",
      group: "admins",
      description: "Manage administrator accounts.",
      ownerOnly: true,
    },
  ];

  it("lets an Owner grant a permission and shows immediate success", async () => {
    const user = userEvent.setup();
    vi.mocked(adminAdmins).mockResolvedValue({ ok: true, admins: [makeAdmin()] });
    vi.mocked(adminAdminPermissions).mockResolvedValue({
      ok: true,
      adminId: 2,
      permissions: ["tickets.view"],
      effective: ["tickets.view"],
      definitions,
    });
    vi.mocked(adminSetAdminPermissions).mockResolvedValue({
      ok: true,
      adminId: 2,
      permissions: ["audit.view", "tickets.view"],
      before: ["tickets.view"],
      after: ["audit.view", "tickets.view"],
      granted: ["audit.view"],
      revoked: [],
      effective: ["audit.view", "tickets.view"],
      definitions,
    });
    render(<AdminAdmins />);

    await user.click(await screen.findByRole("button", { name: "Permissions" }));
    expect(screen.getByText(/Read the administrator audit log\./)).toBeInTheDocument();
    expect(screen.getByText(/Owner only/)).toBeInTheDocument();
    expect(screen.getByLabelText("Permission admins.manage")).toBeDisabled();

    await user.click(screen.getByLabelText("Permission audit.view"));
    await user.click(screen.getByRole("button", { name: "Save permissions" }));

    expect(adminSetAdminPermissions).toHaveBeenCalledWith(2, ["audit.view", "tickets.view"]);
    expect(await screen.findByText(/Granted: 1; revoked: 0/)).toBeInTheDocument();
  });

  it("lets an Owner revoke a permission", async () => {
    const user = userEvent.setup();
    vi.mocked(adminAdmins).mockResolvedValue({ ok: true, admins: [makeAdmin()] });
    vi.mocked(adminAdminPermissions).mockResolvedValue({
      ok: true,
      adminId: 2,
      permissions: ["audit.view", "tickets.view"],
      effective: ["audit.view", "tickets.view"],
      definitions,
    });
    vi.mocked(adminSetAdminPermissions).mockResolvedValue({
      ok: true,
      adminId: 2,
      permissions: ["audit.view"],
      before: ["audit.view", "tickets.view"],
      after: ["audit.view"],
      granted: [],
      revoked: ["tickets.view"],
      effective: ["audit.view"],
      definitions,
    });
    render(<AdminAdmins />);

    await user.click(await screen.findByRole("button", { name: "Permissions" }));
    await user.click(screen.getByLabelText("Permission tickets.view"));
    await user.click(screen.getByRole("button", { name: "Save permissions" }));

    expect(adminSetAdminPermissions).toHaveBeenCalledWith(2, ["audit.view"]);
    expect(await screen.findByText(/Granted: 0; revoked: 1/)).toBeInTheDocument();
  });

  it("hides permission management from an ordinary Admin viewer", async () => {
    vi.mocked(adminMe).mockResolvedValue({
      ok: true,
      admin: { id: 2, email: "agent@gmail.com", displayName: "Agent", role: "admin" },
      permissions: [],
      actor: null,
      impersonation: null,
    });
    vi.mocked(adminAdmins).mockResolvedValue({ ok: true, admins: [makeAdmin()] });
    render(<AdminAdmins />);

    expect(await screen.findByText("agent@gmail.com")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Permissions" })).not.toBeInTheDocument();
    expect(adminAdminPermissions).not.toHaveBeenCalled();
  });

  it("does not offer destructive lifecycle actions for an Owner row", async () => {
    vi.mocked(adminAdmins).mockResolvedValue({
      ok: true,
      admins: [makeAdmin({ id: 1, email: "owner@gmail.com", displayName: "Owner", role: "owner" })],
    });
    render(<AdminAdmins />);

    expect(await screen.findByText("Owner protected")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reset password" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Suspend" })).not.toBeInTheDocument();
  });
});
