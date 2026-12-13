/**
 * Feedback domain rule tests.
 *
 * These are pure functions — no HTTP, no database — so every edge case can be
 * stated directly. Anything that needs persistence is covered later, when the
 * routes exist.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-domain-"));
process.env.DB_PATH = path.join(tmpDir, "domain.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const {
  validateFeedbackSubmission,
  validateVisitorReply,
  validateAdminMessage,
  assertTransition,
  isTicketStatus,
  closedAtFor,
} = await import("../src/services/feedback.js");
const { closeDb } = await import("../src/database/index.js");

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const valid = {
  type: "bug",
  title: "Export button does nothing",
  description: "Clicking the export button on the reports page does nothing at all.",
  name: "Alex",
  email: "alex@example.com",
};

test("a valid submission is normalised", () => {
  const result = validateFeedbackSubmission({ ...valid, email: "  ALEX@Example.COM " });
  assert.equal(result.ok, true);
  assert.equal(result.value.type, "bug");
  assert.equal(result.value.contactEmail, "alex@example.com");
  assert.equal(result.value.submitterName, "Alex");
  assert.equal(result.value.isAnonymous, false);
  assert.equal(result.value.honeypotTriggered, false);
});

test("status cannot be supplied by the client", () => {
  const result = validateFeedbackSubmission({ ...valid, status: "closed" });
  assert.equal(result.ok, true);
  // The validated value has no status field at all — the service decides.
  assert.equal("status" in result.value, false);
});

test("anonymous submission is allowed and flagged", () => {
  const result = validateFeedbackSubmission({
    type: "feature",
    title: "Dark mode please",
    description: "It would be nice to have a dark theme for the whole site.",
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.isAnonymous, true);
  assert.equal(result.value.contactEmail, null);
  assert.equal(result.value.submitterName, null);
});

test("missing required fields are reported together", () => {
  const result = validateFeedbackSubmission({});
  assert.equal(result.ok, false);
  assert.ok(result.fields.type);
  assert.ok(result.fields.title);
  assert.ok(result.fields.description);
});

test("unknown feedback type is rejected", () => {
  const result = validateFeedbackSubmission({ ...valid, type: "exploit" });
  assert.equal(result.ok, false);
  assert.match(result.fields.type, /valid feedback type/);
});

test("short and oversized values are rejected with limits", () => {
  const short = validateFeedbackSubmission({ ...valid, title: "ab" });
  assert.equal(short.ok, false);
  assert.match(short.fields.title, /at least/);

  const long = validateFeedbackSubmission({ ...valid, title: "t".repeat(141) });
  assert.equal(long.ok, false);
  assert.match(long.fields.title, /140/);

  const bigDescription = validateFeedbackSubmission({
    ...valid,
    description: "d".repeat(5001),
  });
  assert.equal(bigDescription.ok, false);
  assert.match(bigDescription.fields.description, /5000/);
});

test("invalid email is rejected, empty email is accepted", () => {
  const bad = validateFeedbackSubmission({ ...valid, email: "not-an-email" });
  assert.equal(bad.ok, false);
  assert.match(bad.fields.email, /valid email/);

  const none = validateFeedbackSubmission({ ...valid, email: "   " });
  assert.equal(none.ok, true);
  assert.equal(none.value.contactEmail, null);
});

test("description with too many links is rejected", () => {
  const result = validateFeedbackSubmission({
    ...valid,
    description:
      "Look https://a.example https://b.example https://c.example " +
      "https://d.example https://e.example https://f.example",
  });
  assert.equal(result.ok, false);
  assert.match(result.fields.description, /too many links/);
});

test("honeypot is detected but not surfaced as a validation error", () => {
  const result = validateFeedbackSubmission({ ...valid, website: "http://spam" });
  assert.equal(result.ok, true);
  assert.equal(result.value.honeypotTriggered, true);
});

test("control characters are stripped rather than failing the submission", () => {
  const result = validateFeedbackSubmission({
    ...valid,
    title: "Bug\u0000 in export\u200B button",
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.title, "Bug in export button");
});

test("non-object payloads are treated as empty", () => {
  for (const payload of [null, undefined, "string", 42, ["a"]]) {
    const result = validateFeedbackSubmission(payload);
    assert.equal(result.ok, false);
    assert.ok(result.fields.type, String(payload));
  }
});

test("visitor reply must be non-empty and within limits", () => {
  assert.equal(validateVisitorReply({ body: "Still broken today." }).ok, true);
  assert.equal(validateVisitorReply({ body: "   " }).ok, false);
  assert.equal(validateVisitorReply({ body: "x".repeat(5001) }).ok, false);
});

test("admin note respects its own length limit", () => {
  assert.equal(validateAdminMessage({ body: "note" }, { maxLength: 3000 }).ok, true);
  assert.equal(
    validateAdminMessage({ body: "x".repeat(3001) }, { maxLength: 3000 }).ok,
    false
  );
});

test("status transitions follow the declared graph", () => {
  assert.equal(assertTransition("new", "open"), true);
  assert.equal(assertTransition("open", "resolved"), true);
  assert.equal(assertTransition("waiting", "open"), true);
  assert.equal(assertTransition("resolved", "closed"), true);
  assert.equal(assertTransition("closed", "open"), true);

  assert.throws(() => assertTransition("closed", "waiting"), /cannot move/);
  assert.throws(() => assertTransition("new", "new"), /already has that status/);
  assert.throws(() => assertTransition("new", "archived"), /Unknown status/);
});

test("closed_at is set only for the closed status", () => {
  assert.equal(closedAtFor("open"), null);
  assert.equal(typeof closedAtFor("closed"), "string");
});

test("isTicketStatus accepts the vocabulary and nothing else", () => {
  for (const status of ["new", "open", "waiting", "resolved", "closed"]) {
    assert.equal(isTicketStatus(status), true);
  }
  for (const status of ["NEW", "pending", "", null, 1]) {
    assert.equal(isTicketStatus(status), false);
  }
});
