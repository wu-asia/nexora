import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendVerificationCode, verifyEmailCode } from "./auth";

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe("email verification API client", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test/");
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("posts to the route the backend actually mounts", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { ok: true, expiresInSeconds: 600, resendAfterSeconds: 300, quotaRemaining: 2 })
    );

    const result = await sendVerificationCode("me@example.com");
    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.test/api/auth/email/send-code",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("verifies against /api/auth/email/verify-code", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { ok: true, email: "me@example.com", emailProofToken: "proof", expiresInSeconds: 900 })
    );

    await verifyEmailCode("me@example.com", "123456");
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.test/api/auth/email/verify-code");
  });

  it("explains an unstructured 404 instead of showing a bare Not found", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
    } as unknown as Response);

    const result = await sendVerificationCode("me@example.com");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("not_found");
    expect(result.message).toContain("HTTP 404");
  });

  it("keeps a structured API error code intact", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(404, {
        ok: false,
        error: "invalid_credentials",
        message: "We could not find a request with that reference and access code.",
      })
    );

    const result = await verifyEmailCode("me@example.com", "123456");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("invalid_credentials");
  });
});
