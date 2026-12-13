import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import AdminLogin from "./AdminLogin";
import { adminSendCode, adminVerifyCode, setCsrfToken } from "../../api/admin";

vi.mock("../../api/admin", () => ({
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
      </Routes>
    </MemoryRouter>
  );
}

describe("admin login", () => {
  beforeEach(() => {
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

    await user.type(screen.getByLabelText("管理员邮箱"), "owner@gmail.com");
    await user.click(screen.getByRole("button", { name: /发送登录验证码/ }));
    expect(await screen.findByText(/验证码已发送至/)).toBeInTheDocument();

    const boxes = screen.getAllByRole("textbox");
    const codeBoxes = boxes.filter((box) => box.getAttribute("maxlength") === "1");
    for (const [index, box] of codeBoxes.entries()) {
      await user.type(box, String(index + 1));
    }
    await user.click(screen.getByRole("button", { name: "登录" }));

    await waitFor(() => expect(screen.getByText("Console home")).toBeInTheDocument());
    expect(adminVerifyCode).toHaveBeenCalledWith("owner@gmail.com", "123456");
    expect(setCsrfToken).toHaveBeenCalledWith("csrf-from-login");
  });

  it("shows server errors on a non-whitelisted address", async () => {
    vi.mocked(adminSendCode).mockResolvedValue({ ok: false, code: "invalid_admin", message: "Not an administrator", status: 404 });
    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByLabelText("管理员邮箱"), "intruder@gmail.com");
    await user.click(screen.getByRole("button", { name: /发送登录验证码/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Not an administrator");
    expect(screen.getByRole("button", { name: /发送登录验证码/ })).toBeInTheDocument();
  });
});
