import { describe, expect, it } from "vitest";
import {
  PASSWORD_RULE_MESSAGE,
  USERNAME_RULE_MESSAGE,
  usernameKey,
  validatePassword,
  validateUsername,
} from "./credentials";

describe("username rules", () => {
  it("accepts English letters, digits and underscores", () => {
    for (const value of ["Alex_123", "user2026", "___", "a".repeat(3), "x".repeat(40)]) {
      expect(validateUsername(value), value).toBeNull();
    }
  });

  it("rejects CJK, spaces, hyphens, emoji and punctuation", () => {
    for (const value of ["张三", "Alex 123", "alex-123", "alex😀", "alex.123", "alex@example.com", "ë"]) {
      expect(validateUsername(value), value).toBe(USERNAME_RULE_MESSAGE);
    }
  });

  it("reports the character rule before the length rule", () => {
    // Two characters and an illegal one: the character rule is what to fix.
    expect(validateUsername("张三")).toBe(USERNAME_RULE_MESSAGE);
    expect(validateUsername("ab")).toMatch(/at least 3 characters/);
  });

  it("folds case for comparison without changing the value", () => {
    expect(usernameKey("Alex_123")).toBe("alex_123");
    expect(usernameKey("Alex_123")).toBe(usernameKey("alex_123"));
    expect(usernameKey("Alex_123")).not.toBe(usernameKey("Alex_124"));
  });
});

describe("password rules", () => {
  it("accepts printable ASCII, including spaces and common symbols", () => {
    for (const value of [
      "correct horse battery",
      "P@ssw0rd!#$%^&*()",
      "with space 12345",
      "a-b_c.d+e/f=g?h",
    ]) {
      expect(validatePassword(value), value).toBeNull();
    }
  });

  it("rejects CJK, emoji, other non-ASCII and control characters", () => {
    for (const value of ["密码密码密码密码", "pass😀word12", "pässwörd1234", "pass\tword123"]) {
      expect(validatePassword(value), value).toBe(PASSWORD_RULE_MESSAGE);
    }
  });

  it("never trims the value to satisfy the length rule", () => {
    // Ten characters including a leading space: valid exactly as typed.
    expect(validatePassword(" abcdefghi")).toBeNull();
    expect(validatePassword("abcdefghi")).toMatch(/at least 10 characters/);
  });
});
