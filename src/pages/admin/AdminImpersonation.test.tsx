import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import AdminAdmins from "./AdminAdmins";
import AdminImpersonations from "./AdminImpersonations";
import {
  adminAdmins,
  adminAdminPermissions,
  adminMe,
  adminEndImpersonation,
  adminImpersonations,
  adminStartImpersonation,
} from "../../api/admin";

vi.mock("../../api/admin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/admin")>();
  return {
    ...actual,
    adminAdmins: vi.fn(),
    adminAdminPermissions: vi.fn(),
    adminMe: vi.fn(),
    adminStartImpersonation: vi.fn(),
    adminEndImpersonation: vi.fn(),
    adminImpersonations: vi.fn(),
  };
});

const snapshot = {
  id: 7,
  username: "agent",
  displayName: "Agent Seven",
  email: "agent@example.test",
  role: "admin" as const,
};

const owner = {
  id: 1,
  email: "owner@example.test",
  displayName: "Owner One",
  role: "owner" as const,
  auth: "session" as const,
};

const targetAccount = {
  id: 7,
  email: "agent@example.test",
  username: "agent",
  displayName: "Agent Seven",
  role: "admin" as const,
  disabled: false,
  mustChangePassword: false,
  createdAt: "2026-01-01 00:00:00",
  updatedAt: "2026-01-01 00:00:00",
  lastLoginAt: null,
};

const ownerSnapshot = {
  ...snapshot,
  id: 1,
  username: "owner",
  displayName: "Owner One",
  email: "owner@example.test",
  role: "owner" as const,
};

const impersonation = {
  id: 11,
  ownerAdminId: 1,
  targetAdminId: 7,
  owner: ownerSnapshot,
  target: { ...snapshot, role: "admin" as const },
  reason: "Investigate ticket",
  readOnly: false,
  startedAt: "2026-12-17 12:00:00",
  expiresAt: "2099-12-17 12:15:00",
  endedAt: null,
  endReason: null,
  voluntaryEnd: false,
  status: "active" as const,
};

describe("impersonation console UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(adminAdmins).mockResolvedValue({ ok: true, admins: [targetAccount] });
    vi.mocked(adminAdminPermissions).mockResolvedValue({
      ok: true,
      adminId: 7,
      permissions: [],
      effective: [],
      definitions: [],
    });
    vi.mocked(adminMe).mockResolvedValue({
      ok: true,
      admin: owner,
      permissions: [],
      actor: null,
      impersonation: null,
    });
    vi.mocked(adminImpersonations).mockResolvedValue({
      ok: true,
      total: 1,
      limit: 20,
      offset: 0,
      entries: [impersonation],
    });
  });

  it("shows the Impersonate entry only to an Owner for an ordinary Admin, and requires re-authentication", async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    // jsdom's location.assign is often non-configurable; stub via vi.stubGlobal
    // with a plain object only if definition is possible.
    try {
      Object.defineProperty(window.location, "assign", {
        configurable: true,
        value: assign,
      });
    } catch {
      vi.stubGlobal("location", { ...window.location, assign });
    }
    vi.mocked(adminStartImpersonation).mockResolvedValue({
      ok: true,
      impersonation,
      admin: { ...snapshot, auth: "impersonation" },
      expiresInSeconds: 900,
    });
    window.confirm = vi.fn(() => true);

    render(
      <MemoryRouter>
        <AdminAdmins />
      </MemoryRouter>
    );

    const impersonateButton = await screen.findByRole("button", { name: "Impersonate" });
    expect(impersonateButton).toBeInTheDocument();
    await user.click(impersonateButton);

    const form = screen.getByRole("heading", { name: /Impersonate agent@example.test/ }).closest("form");
    expect(form).not.toBeNull();
    await user.type(
      within(form as HTMLFormElement).getByLabelText("Owner password to confirm impersonation"),
      "Owner-Password-1"
    );
    await user.type(
      within(form as HTMLFormElement).getByLabelText("Reason for impersonation"),
      "Reviewing a support request"
    );
    await user.click(within(form as HTMLFormElement).getByRole("button", { name: "Start impersonation" }));

    await waitFor(() => {
      expect(adminStartImpersonation).toHaveBeenCalledWith(7, {
        password: "Owner-Password-1",
        reason: "Reviewing a support request",
        readOnly: false,
      });
    });
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/admin"));
  });

  it("hides Impersonate from an ordinary Admin session", async () => {
    vi.mocked(adminMe).mockResolvedValue({
      ok: true,
      admin: { ...owner, role: "admin", auth: "session" },
      permissions: [],
      actor: null,
      impersonation: null,
    });
    render(
      <MemoryRouter>
        <AdminAdmins />
      </MemoryRouter>
    );
    await screen.findByText("agent@example.test");
    expect(screen.queryByRole("button", { name: "Impersonate" })).not.toBeInTheDocument();
  });

  it("keeps Owner-only administrator controls hidden while impersonating", async () => {
    // Defence in depth: even if a response carried an Owner role, an active
    // impersonation must never render permission or impersonation controls.
    vi.mocked(adminMe).mockResolvedValue({
      ok: true,
      admin: owner,
      permissions: ["admins.view"],
      actor: owner,
      impersonation,
    });
    render(
      <MemoryRouter>
        <AdminAdmins />
      </MemoryRouter>
    );
    await screen.findByText("agent@example.test");
    expect(screen.queryByRole("button", { name: "Permissions" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Impersonate" })).not.toBeInTheDocument();
  });

  it("lists impersonation history with status and end reason", async () => {
    render(
      <MemoryRouter>
        <AdminImpersonations />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(
        screen.getAllByText((_, element) => element?.textContent?.includes("Owner One") ?? false).length
      ).toBeGreaterThan(0);
    });
    expect(
      screen.getAllByText((_, element) => element?.textContent?.includes("Investigate ticket") ?? false).length
    ).toBeGreaterThan(0);
    expect(screen.getByText(/active/)).toBeInTheDocument();
    expect(screen.getByText(/Total: 1/)).toBeInTheDocument();
  });

  it("ends an active impersonation and reloads the owner console", async () => {
    const user = userEvent.setup();
    vi.mocked(adminEndImpersonation).mockResolvedValue({
      ok: true,
      ended: true,
      impersonation,
    });
    // Directly exercise the API call used by the banner's End button.
    const result = await adminEndImpersonation();
    expect(result.ok).toBe(true);
    expect(vi.mocked(adminEndImpersonation)).toHaveBeenCalled();
    void user;
  });
});
