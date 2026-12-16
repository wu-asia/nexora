import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTicket,
  lookupTicket,
  replyToTicket,
} from "./feedback";

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe("feedback API client", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.test/");
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("creates a ticket with proof in the body, never in the URL", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(201, {
        ok: true,
        reference: "NX-ABC12345",
        accessToken: "token-value",
        ticket: { reference: "NX-ABC12345", status: "new" },
      })
    );

    const result = await createTicket({
      type: "bug",
      title: "Broken export",
      description: "The export button does nothing at all.",
      email: "me@example.com",
      formToken: "form-token",
      emailProofToken: "proof-token",
    });

    expect(result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.test/api/feedback");
    expect(url).not.toContain("proof-token");
    expect(url).not.toContain("token-value");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      type: "bug",
      email: "me@example.com",
      formToken: "form-token",
      emailProofToken: "proof-token",
    });
  });

  it("maps validation failures with field messages", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(400, {
        ok: false,
        error: "validation_failed",
        message: "Please correct the highlighted fields.",
        fields: { title: "Title is too short." },
      })
    );

    const result = await createTicket({
      type: "bug",
      title: "x",
      description: "short",
      email: "me@example.com",
      formToken: "form-token",
      emailProofToken: "proof",
    });

    expect(result).toMatchObject({
      ok: false,
      code: "validation_failed",
      fields: { title: "Title is too short." },
    });
  });

  it("sends lookup credentials in a POST body", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { ok: true, ticket: { reference: "NX-ABC12345" } })
    );

    await lookupTicket("NX-ABC12345", "access-token-value");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.test/api/feedback/lookup");
    expect(url).not.toContain("access-token-value");
    expect(JSON.parse(String(init.body))).toEqual({
      reference: "NX-ABC12345",
      accessToken: "access-token-value",
    });
  });

  it("maps invalid credentials to a safe message", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(404, {
        ok: false,
        error: "invalid_credentials",
        message: "We could not find a request with that reference and access code.",
      })
    );

    const result = await lookupTicket("NX-NOTFOUND", "wrong-token-value");
    expect(result).toMatchObject({ ok: false, code: "invalid_credentials", status: 404 });
    expect(JSON.stringify(result)).not.toContain("wrong-token-value");
  });

  it("explains an unstructured 404 instead of echoing a bare Not found", async () => {
    // A stale build or a wrong base URL answers with HTML, not our JSON shape.
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
    } as unknown as Response);

    const result = await lookupTicket("NX-NOTFOUND", "wrong-token-value");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("not_found");
    expect(result.message).toContain("HTTP 404");
    expect(JSON.stringify(result)).not.toContain("wrong-token-value");
  });

  it("sends only reference, token and body when replying", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(201, { ok: true, reply: { id: 1 }, status: "open", updatedAt: "now" })
    );

    await replyToTicket("NX-ABC12345", "access-token-value", "More details");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.test/api/feedback/reply");
    expect(JSON.parse(String(init.body))).toEqual({
      reference: "NX-ABC12345",
      accessToken: "access-token-value",
      body: "More details",
    });
  });

  it("reports network failures without throwing", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));

    const result = await lookupTicket("NX-ABC12345", "access-token-value");
    expect(result).toMatchObject({ ok: false, code: "network_error" });
  });

  it("does not call fetch when no API base is configured", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "");

    const result = await lookupTicket("NX-ABC12345", "access-token-value");
    expect(result).toMatchObject({ ok: false, code: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
