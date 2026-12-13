import { beforeEach, describe, expect, it } from "vitest";
import {
  clearTicketCredentials,
  loadTicketCredentials,
  saveTicketCredentials,
} from "./ticketCredentials";

const KEY = "nexora.ticket.credentials.v1";

describe("ticket credentials storage", () => {
  beforeEach(() => sessionStorage.clear());

  it("stores only the credential pair and restores it", () => {
    saveTicketCredentials({ reference: "NX-ABC12345", accessToken: "token-value" });

    expect(sessionStorage.getItem(KEY)).toBe(
      JSON.stringify({ reference: "NX-ABC12345", accessToken: "token-value" })
    );
    expect(loadTicketCredentials()).toEqual({
      reference: "NX-ABC12345",
      accessToken: "token-value",
    });
  });

  it("does not store ticket contents", () => {
    saveTicketCredentials({ reference: "NX-ABC12345", accessToken: "token-value" });
    const raw = sessionStorage.getItem(KEY) ?? "";
    expect(raw).not.toContain("description");
    expect(raw).not.toContain("thread");
  });

  it("ignores malformed or partial entries", () => {
    sessionStorage.setItem(KEY, "{not json");
    expect(loadTicketCredentials()).toBeNull();

    sessionStorage.setItem(KEY, JSON.stringify({ reference: "NX-ABC12345" }));
    expect(loadTicketCredentials()).toBeNull();
  });

  it("clears the saved pair", () => {
    saveTicketCredentials({ reference: "NX-ABC12345", accessToken: "token-value" });
    clearTicketCredentials();
    expect(loadTicketCredentials()).toBeNull();
  });
});
