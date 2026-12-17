import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import {
  adminAudit,
  adminLoginHistory,
  adminMe,
  adminRevokeSession,
  adminSessions,
  type AdminIdentitySnapshot,
  type AdminSessionEntry,
  type AuditEntry,
  type LoginHistoryEntry,
} from "../../api/admin";
import AdminAudit from "./AdminAudit";
import AdminLoginHistory from "./AdminLoginHistory";
import AdminSessions from "./AdminSessions";

vi.mock("../../api/admin", () => ({
  adminMe: vi.fn(),
  adminLoginHistory: vi.fn(),
  adminSessions: vi.fn(),
  adminRevokeSession: vi.fn(),
  adminAudit: vi.fn(),
}));

const snapshot: AdminIdentitySnapshot = {
  id: 2,
  username: "agent",
  displayName: "Agent",
  email: "agent@example.test",
  role: "admin",
};

const loginEntry: LoginHistoryEntry = {
  id: 1,
  adminId: 2,
  admin: snapshot,
  event: "login_success",
  method: "password",
  result: "success",
  reason: null,
  emailAttempt: null,
  sessionId: "a".repeat(64),
  ipHash: "b".repeat(64),
  userAgent: "Test Browser",
  detail: { role: "admin" },
  at: "2026-12-17 11:00:00",
};

const sessionEntry: AdminSessionEntry = {
  id: "c".repeat(64),
  adminId: 2,
  admin: snapshot,
  status: "active",
  createdAt: "2026-12-17 11:00:00",
  lastSeenAt: "2026-12-17 11:05:00",
  expiresAt: "2026-12-17 12:00:00",
  maxExpiresAt: "2026-12-18 11:00:00",
  revokedAt: null,
  ipHash: "d".repeat(64),
  userAgent: "Test Browser",
};

const auditEntry: AuditEntry = {
  id: 1,
  actor: "Owner",
  actorId: 1,
  actorSnapshot: { ...snapshot, id: 1, displayName: "Owner", role: "owner" },
  targetSnapshot: snapshot,
  action: "admin_suspended",
  targetType: "admin",
  targetId: "2",
  outcome: "success",
  detail: { disabled: true },
  changeSummary: { disabled: true },
  at: "2026-12-17 11:06:00",
};

describe("phase 4 security console pages", () => {
  beforeEach(() => {
    vi.mocked(adminMe).mockReset().mockResolvedValue({
      ok: true,
      admin: snapshot,
    });
    vi.mocked(adminLoginHistory).mockReset().mockResolvedValue({
      ok: true,
      total: 1,
      limit: 20,
      offset: 0,
      scope: "self",
      entries: [loginEntry],
    });
    vi.mocked(adminSessions).mockReset().mockResolvedValue({
      ok: true,
      total: 1,
      limit: 20,
      offset: 0,
      status: "active",
      scope: "self",
      sessions: [sessionEntry],
    });
    vi.mocked(adminRevokeSession).mockReset().mockResolvedValue({
      ok: true,
      revoked: true,
      session: { ...sessionEntry, status: "revoked", revokedAt: "2026-12-17 11:10:00" },
    });
    vi.mocked(adminAudit).mockReset().mockResolvedValue({
      ok: true,
      total: 1,
      limit: 20,
      offset: 0,
      scope: "all",
      entries: [auditEntry],
    });
  });

  it("shows self-scoped login history with distinct results", async () => {
    render(
      <MemoryRouter>
        <AdminLoginHistory />
      </MemoryRouter>
    );

    expect(await screen.findByText("Signed in")).toBeInTheDocument();
    expect(screen.getAllByText("Success").length).toBeGreaterThan(0);
    expect(screen.getByText(/Your own sign-ins/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Administrator ID")).not.toBeInTheDocument();
    expect(adminLoginHistory).toHaveBeenCalledWith("?limit=20&offset=0");
  });

  it("requires confirmation before revoking an ordinary Admin's own session", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AdminSessions />
      </MemoryRouter>
    );

    await user.click(await screen.findByRole("button", { name: "Revoke" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(adminRevokeSession).toHaveBeenCalledWith(sessionEntry.id);
    expect(await screen.findByText("Session revoked. It can no longer authenticate.")).toBeInTheDocument();
    confirm.mockRestore();
  });

  it("shows Owner-only audit filters and target identity snapshots", async () => {
    vi.mocked(adminMe).mockResolvedValue({
      ok: true,
      admin: { ...snapshot, id: 1, email: "owner@example.test", role: "owner" },
    });
    render(
      <MemoryRouter>
        <AdminAudit />
      </MemoryRouter>
    );

    expect(await screen.findByText(/admin_suspended/)).toBeInTheDocument();
    expect(screen.getByLabelText("Actor admin ID")).toBeInTheDocument();
    expect(screen.getByLabelText("Target admin ID")).toBeInTheDocument();
    expect(screen.getByText("target: Agent")).toBeInTheDocument();
    expect(adminAudit).toHaveBeenCalledWith("?limit=20&offset=0");
  });
});
