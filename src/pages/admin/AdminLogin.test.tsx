import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import AdminLogin from "./AdminLogin";
import { adminPasswordLogin, adminSendCode, adminVerifyCode, setCsrfToken } from "../../api/admin";

vi.mock("../../api/admin", () => ({
  adminPasswordLogin: vi.fn(),
  adminSendCode: vi.fn(),
  adminVerifyCode: vi.fn(),
  setCsrfToken: vi.fn(),
}));

function renderLogin() {
  return render(
    <MemoryRouter initialEntries={["/admin/login"]}>
      <Routes>
        <Route path="/admin/login" element={<AdminLogin />} />
        <Route path="/admin" element={<p>Console home</p>} />
        <Route path="/admin/change-password" element={<p>Change password screen</p>} />
      </Routes>
    </MemoryRouter>
  );
}

describe("admin login", () => {
  beforeEach(() => {
    vi.mocked(adminPasswordLogin).mockReset();
    vi.mocked(adminSendCode).mockReset();
    vi.mocked(adminVerifyCode).mockReset();
    vi.mocked(setCsrfToken).mockReset();
  });

  it("requests a code, verifies it and stores the CSRF token before navigating", async () => {
    vi.mocked(adminSendCode).mockResolvedValue({ ok: true, expiresInSeconds: 600, resendAfterSeconds: 60, quotaRemaining: null });
    vi.mocked(adminVerifyCode).mockResolvedValue({
      ok: true,
      admin: { id: 1, email: "owner@gmail.com", displayName: "Owner", role: "owner" },
      csrfToken: "csrf-from-login",
    });
    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByLabelText("Administrator email"), "owner@gmail.com");
    await user.click(screen.getByRole("button", { name: /Send sign-in code/ }));
    expect(await screen.findByText(/Code sent to/)).toBeInTheDocument();

    const boxes = screen.getAllByRole("textbox");
    const codeBoxes = boxes.filter((box) => box.getAttribute("maxlength") === "1");
    for (const [index, box] of codeBoxes.entries()) {
      await user.type(box, String(index + 1));
    }
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(screen.getByText("Console home")).toBeInTheDocument());
    expect(adminVerifyCode).toHaveBeenCalledWith("owner@gmail.com", "123456");
    expect(setCsrfToken).toHaveBeenCalledWith("csrf-from-login");
  });

  it("shows server errors on a non-whitelisted address", async () => {
    vi.mocked(adminSendCode).mockResolvedValue({ ok: false, code: "invalid_admin", message: "Not an administrator", status: 404 });
    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByLabelText("Administrator email"), "intruder@gmail.com");
    await user.click(screen.getByRole("button", { name: /Send sign-in code/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Not an administrator");
    expect(screen.getByRole("button", { name: /Send sign-in code/ })).toBeInTheDocument();
  });

  it("signs in with a password and hides the typed value by default", async () => {
    vi.mocked(adminPasswordLogin).mockResolvedValue({
      ok: true,
      admin: { id: 1, email: "owner@gmail.com", displayName: "Owner", role: "owner" },
      csrfToken: "csrf-from-password",
    });
    const user = userEvent.setup();
    renderLogin();

    await user.click(screen.getByRole("tab", { name: "Password" }));

    const passwordInput = screen.getByLabelText("Password");
    expect(passwordInput).toHaveAttribute("type", "password");

    await user.type(screen.getByLabelText("Administrator email"), "owner@gmail.com");
    await user.type(passwordInput, "correct horse battery staple");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(screen.getByText("Console home")).toBeInTheDocument());
    expect(adminPasswordLogin).toHaveBeenCalledWith("owner@gmail.com", "correct horse battery staple");
    expect(setCsrfToken).toHaveBeenCalledWith("csrf-from-password");
  });

  it("reveals the password only when the operator asks for it", async () => {
    const user = userEvent.setup();
    renderLogin();

    await user.click(screen.getByRole("tab", { name: "Password" }));
    const input = screen.getByLabelText("Password");
    expect(input).toHaveAttribute("type", "password");

    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "text");

    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "password");
  });

  it("routes a password-login account that must change its password to the change screen", async () => {
    vi.mocked(adminPasswordLogin).mockResolvedValue({
      ok: true,
      admin: {
        id: 2,
        email: "newadmin@gmail.com",
        displayName: "New Admin",
        role: "admin",
        mustChangePassword: true,
      },
      csrfToken: "csrf-forced-change",
    });
    const user = userEvent.setup();
    renderLogin();

    await user.click(screen.getByRole("tab", { name: "Password" }));
    await user.type(screen.getByLabelText("Administrator email"), "newadmin@gmail.com");
    await user.type(screen.getByLabelText("Password"), "Temp-Password-1");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(screen.getByText("Change password screen")).toBeInTheDocument());
    expect(setCsrfToken).toHaveBeenCalledWith("csrf-forced-change");
  });

  it("shows the generic failure message and clears the password field", async () => {
    vi.mocked(adminPasswordLogin).mockResolvedValue({
      ok: false,
      code: "invalid_credentials",
      message: "That email address and password do not match an administrator account.",
      status: 401,
    });
    const user = userEvent.setup();
    renderLogin();

    await user.click(screen.getByRole("tab", { name: "Password" }));
    await user.type(screen.getByLabelText("Administrator email"), "owner@gmail.com");
    await user.type(screen.getByLabelText("Password"), "wrong-password-value");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That email address and password do not match an administrator account."
    );
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expect(screen.queryByText("Console home")).not.toBeInTheDocument();
  });

  it("switches back to the emailed code without keeping the typed password", async () => {
    const user = userEvent.setup();
    renderLogin();

    await user.click(screen.getByRole("tab", { name: "Password" }));
    await user.type(screen.getByLabelText("Password"), "typed-then-abandoned");
    await user.click(screen.getByRole("tab", { name: "Email code" }));
    await user.click(screen.getByRole("tab", { name: "Password" }));

    expect(screen.getByLabelText("Password")).toHaveValue("");
  });
});
