import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import AdminChangePassword from "./AdminChangePassword";
import { adminAuthMe, adminChangePassword } from "../../api/admin";

vi.mock("../../api/admin", () => ({
  adminAuthMe: vi.fn(),
  adminChangePassword: vi.fn(),
}));

function renderChangePassword() {
  return render(
    <MemoryRouter initialEntries={["/admin/change-password"]}>
      <Routes>
        <Route path="/admin/change-password" element={<AdminChangePassword />} />
        <Route path="/admin" element={<p>Console home</p>} />
        <Route path="/admin/login" element={<p>Login screen</p>} />
      </Routes>
    </MemoryRouter>
  );
}

describe("admin change password", () => {
  beforeEach(() => {
    vi.mocked(adminAuthMe).mockReset().mockResolvedValue({
      ok: true,
      admin: {
        id: 2,
        email: "newadmin@gmail.com",
        displayName: "New Admin",
        role: "admin",
        mustChangePassword: true,
      },
    });
    vi.mocked(adminChangePassword).mockReset();
  });

  it("requires the two new passwords to match before calling the API", async () => {
    const user = userEvent.setup();
    renderChangePassword();

    await user.type(await screen.findByLabelText("Current password"), "Temp-Password-1");
    await user.type(screen.getByLabelText("New password"), "Changed-Pass-2");
    await user.type(screen.getByLabelText("Confirm new password"), "Different-Pass-3");
    await user.click(screen.getByRole("button", { name: "Update password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The new passwords do not match.");
    expect(adminChangePassword).not.toHaveBeenCalled();
  });

  it("submits the current and new password and navigates to the console", async () => {
    const user = userEvent.setup();
    vi.mocked(adminChangePassword).mockResolvedValue({
      ok: true,
      admin: {
        id: 2,
        email: "newadmin@gmail.com",
        displayName: "New Admin",
        role: "admin",
        mustChangePassword: false,
      },
      sessionsRevoked: 0,
    });
    renderChangePassword();

    expect(await screen.findByText(/This account was created or reset/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Current password"), "Temp-Password-1");
    await user.type(screen.getByLabelText("New password"), "Changed-Pass-2");
    await user.type(screen.getByLabelText("Confirm new password"), "Changed-Pass-2");
    await user.click(screen.getByRole("button", { name: "Update password" }));

    await waitFor(() => expect(screen.getByText("Console home")).toBeInTheDocument());
    expect(adminChangePassword).toHaveBeenCalledWith("Temp-Password-1", "Changed-Pass-2");
  });

  it("shows the server message when the current password is wrong", async () => {
    const user = userEvent.setup();
    vi.mocked(adminChangePassword).mockResolvedValue({
      ok: false,
      code: "invalid_current_password",
      message: "The current password is not correct.",
      status: 400,
    });
    renderChangePassword();

    await user.type(await screen.findByLabelText("Current password"), "Wrong-Pass-1");
    await user.type(screen.getByLabelText("New password"), "Changed-Pass-2");
    await user.type(screen.getByLabelText("Confirm new password"), "Changed-Pass-2");
    await user.click(screen.getByRole("button", { name: "Update password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The current password is not correct.");
  });

  it("redirects to sign-in when the session is missing", async () => {
    vi.mocked(adminAuthMe).mockResolvedValue({
      ok: false,
      code: "unauthorized",
      message: "Your session has expired. Sign in again.",
      status: 401,
    });
    renderChangePassword();
    expect(await screen.findByText("Login screen")).toBeInTheDocument();
  });
});
