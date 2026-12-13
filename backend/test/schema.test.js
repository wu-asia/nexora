/**
 * Schema tests.
 *
 * Boots a throwaway database and asserts the migration result: every table
 * exists, foreign keys are declared and enforced, CHECK constraints reject
 * bad enum values, and the indexes the query paths rely on are present.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-schema-"));
process.env.DB_PATH = path.join(tmpDir, "schema.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const { getDb, inspectSchema, closeDb, LATEST_VERSION } = await import(
  "../src/database/index.js"
);

const db = getDb();

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("schema version is the latest migration", () => {
  assert.equal(db.pragma("user_version", { simple: true }), LATEST_VERSION);
  assert.ok(LATEST_VERSION >= 2);
});

test("all expected tables exist", () => {
  const report = inspectSchema();
  assert.deepEqual(report.missing, []);
  assert.equal(report.integrity, "ok");
  assert.equal(report.foreignKeyErrors.length, 0);
});

test("foreign keys are declared on every child table", () => {
  const expectations = {
    feedback_replies: ["feedback", "administrators"],
    feedback_events: ["feedback", "administrators"],
    admin_sessions: ["administrators"],
    admin_audit_log: ["administrators"],
  };

  for (const [table, parents] of Object.entries(expectations)) {
    const fks = db.pragma(`foreign_key_list(${table})`);
    const referenced = fks.map((fk) => fk.table);
    for (const parent of parents) {
      assert.ok(
        referenced.includes(parent),
        `${table} should reference ${parent}, found ${referenced.join(",") || "none"}`
      );
    }
  }
});

test("cascade delete removes thread entries with the ticket", () => {
  db.prepare("DELETE FROM feedback").run();

  const info = db
    .prepare(
      `INSERT INTO feedback (reference, type, title, description, access_token_hash)
       VALUES ('NX-TESTCASC', 'bug', 'Cascade check', 'Body long enough to pass.', 'hash')`
    )
    .run();

  db.prepare(
    `INSERT INTO feedback_replies (feedback_id, author_kind, body)
     VALUES (?, 'visitor', 'follow up')`
  ).run(info.lastInsertRowid);
  db.prepare(
    `INSERT INTO feedback_events (feedback_id, from_status, to_status, actor_kind)
     VALUES (?, NULL, 'new', 'visitor')`
  ).run(info.lastInsertRowid);

  db.prepare("DELETE FROM feedback WHERE id = ?").run(info.lastInsertRowid);

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM feedback_replies").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM feedback_events").get().n, 0);
});

test("foreign key enforcement is on", () => {
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO feedback_replies (feedback_id, author_kind, body)
         VALUES (999999, 'visitor', 'orphan')`
      )
      .run()
  );
});

test("feedback rejects unknown type and status values", () => {
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO feedback (reference, type, title, description, access_token_hash)
         VALUES ('NX-BADTYPE1', 'exploit', 'x', 'y', 'h')`
      )
      .run()
  );

  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO feedback (reference, type, title, description, status, access_token_hash)
         VALUES ('NX-BADSTAT1', 'bug', 'x', 'y', 'hacked', 'h')`
      )
      .run()
  );
});

test("internal visibility requires an admin author", () => {
  db.prepare("DELETE FROM feedback").run();
  const info = db
    .prepare(
      `INSERT INTO feedback (reference, type, title, description, access_token_hash)
       VALUES ('NX-VISIB001', 'question', 'Visibility', 'Body long enough to pass.', 'h')`
    )
    .run();
  const id = info.lastInsertRowid;

  // A visitor message can never be internal.
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO feedback_replies (feedback_id, author_kind, visibility, body)
         VALUES (?, 'visitor', 'internal', 'sneaky')`
      )
      .run(id)
  );

  // An admin note without an admin id is also rejected.
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO feedback_replies (feedback_id, author_kind, visibility, body)
         VALUES (?, 'admin', 'internal', 'note')`
      )
      .run(id)
  );
});

test("reference must be unique", () => {
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO feedback (reference, type, title, description, access_token_hash)
         VALUES ('NX-VISIB001', 'bug', 'dup', 'Body long enough to pass.', 'h')`
      )
      .run()
  );
});

test("defaults are applied: status new, unread 0, timestamps set", () => {
  const row = db
    .prepare("SELECT * FROM feedback WHERE reference = 'NX-VISIB001'")
    .get();

  assert.equal(row.status, "new");
  assert.equal(row.admin_unread, 0);
  assert.equal(row.is_anonymous, 0);
  assert.equal(row.visit_count, 0);
  assert.match(row.created_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(row.created_at, row.updated_at);
});

test("query-path indexes exist", () => {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
    .all()
    .map((row) => row.name);

  for (const index of [
    "idx_feedback_status_updated",
    "idx_feedback_type",
    "idx_feedback_created",
    "idx_reply_visible",
    "idx_event_ticket",
    "idx_session_expires",
    "idx_audit_created",
  ]) {
    assert.ok(rows.includes(index), `missing index ${index}`);
  }
});

test("migrations are idempotent: reopening keeps version and data", () => {
  const before = db.prepare("SELECT COUNT(*) AS n FROM feedback").get().n;
  closeDb();

  const reopened = getDb();
  assert.equal(reopened.pragma("user_version", { simple: true }), LATEST_VERSION);
  assert.equal(reopened.prepare("SELECT COUNT(*) AS n FROM feedback").get().n, before);
});
