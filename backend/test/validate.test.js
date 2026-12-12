/**
 * Validation unit tests — run with: npm test (inside backend/)
 */

import test from "node:test";
import assert from "node:assert/strict";
import { validateContact, LIMITS } from "../src/utils/validate.js";

const validPayload = {
  name: "Jane Doe",
  email: "jane@example.com",
  service: "IT Consulting",
  subject: "Website rebuild",
  message: "We need help rebuilding our corporate website this quarter.",
};

test("accepts a well-formed submission", () => {
  const result = validateContact(validPayload);
  assert.equal(result.ok, true);
  assert.equal(result.value.email, "jane@example.com");
});

test("normalizes email to lowercase and trims fields", () => {
  const result = validateContact({
    ...validPayload,
    name: "  Jane Doe  ",
    email: "  JANE@Example.COM  ",
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.name, "Jane Doe");
  assert.equal(result.value.email, "jane@example.com");
});

test("rejects empty name", () => {
  const result = validateContact({ ...validPayload, name: "" });
  assert.equal(result.ok, false);
  assert.ok(result.fields.name);
});

test("rejects name longer than the limit", () => {
  const result = validateContact({
    ...validPayload,
    name: "a".repeat(LIMITS.name.max + 1),
  });
  assert.equal(result.ok, false);
  assert.ok(result.fields.name);
});

test("rejects an invalid email", () => {
  for (const email of ["nope", "a@b", "@example.com", "a b@example.com"]) {
    const result = validateContact({ ...validPayload, email });
    assert.equal(result.ok, false, `expected ${email} to be rejected`);
    assert.ok(result.fields.email);
  }
});

test("rejects an email longer than the limit", () => {
  const email = `${"a".repeat(250)}@example.com`;
  const result = validateContact({ ...validPayload, email });
  assert.equal(result.ok, false);
  assert.ok(result.fields.email);
});

test("rejects a service outside the allow-list", () => {
  const result = validateContact({
    ...validPayload,
    service: "Free stuff <script>",
  });
  assert.equal(result.ok, false);
  assert.ok(result.fields.service);
});

test("rejects a message below the minimum length", () => {
  const result = validateContact({ ...validPayload, message: "too short" });
  assert.equal(result.ok, false);
  assert.ok(result.fields.message);
});

test("rejects a message above the maximum length", () => {
  const result = validateContact({
    ...validPayload,
    message: "a".repeat(LIMITS.message.max + 1),
  });
  assert.equal(result.ok, false);
  assert.ok(result.fields.message);
});

test("rejects a message with too many links", () => {
  const result = validateContact({
    ...validPayload,
    message:
      "Buy now http://a.com http://b.com http://c.com http://d.com cheaplinks",
  });
  assert.equal(result.ok, false);
  assert.ok(result.fields.message);
});

test("rejects control characters in the name", () => {
  const result = validateContact({ ...validPayload, name: "Jane\u0000Doe" });
  assert.equal(result.ok, false);
  assert.ok(result.fields.name);
});

test("accepts a missing subject and stores null", () => {
  const result = validateContact({ ...validPayload, subject: undefined });
  assert.equal(result.ok, true);
  assert.equal(result.value.subject, null);
});

test("rejects a subject over the limit", () => {
  const result = validateContact({
    ...validPayload,
    subject: "s".repeat(LIMITS.subject.max + 1),
  });
  assert.equal(result.ok, false);
  assert.ok(result.fields.subject);
});

test("rejects non-object payloads without throwing", () => {
  for (const payload of [null, undefined, "string", 42, []]) {
    const result = validateContact(payload);
    assert.equal(result.ok, false);
    assert.ok(result.fields.name);
  }
});

test("rejects non-string values instead of coercing them", () => {
  const result = validateContact({ ...validPayload, name: { $ne: null } });
  assert.equal(result.ok, false);
  assert.ok(result.fields.name);
});

test("reports all failing fields at once", () => {
  const result = validateContact({ name: "", email: "", service: "", message: "" });
  assert.equal(result.ok, false);
  assert.deepEqual(Object.keys(result.fields).sort(), [
    "email",
    "message",
    "name",
    "service",
  ]);
});
