-- Migration 007 — email domain allowlist management
--
-- Replaces the hardcoded provider whitelist with a database-backed table that
-- administrators can manage from the console. Additive only: existing users,
-- sessions, verification codes, tickets and administrator records are not
-- modified or deleted.
--
-- Notes:
--   * Domains are stored normalised (trimmed, lower-case) with no "@", scheme
--     or path; SQLite enforces case-insensitive uniqueness through the NOCASE
--     unique index below.
--   * The initial rows are exactly the 31 domains that were previously
--     hardcoded in config/emailDomains.js, so the registration policy does not
--     change at migration time. Administrators can add/remove from here on.
--   * created_by_admin_id / updated_by_admin_id reference administrators and
--     become NULL if an administrator is deleted; removing an administrator
--     never removes a domain, and removing a domain never touches users.

CREATE TABLE IF NOT EXISTS email_domain_allowlist (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  domain                TEXT    NOT NULL,
  created_at            TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT    NOT NULL DEFAULT (datetime('now')),
  created_by_admin_id   INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  updated_by_admin_id   INTEGER REFERENCES administrators(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_email_domain_allowlist_domain
  ON email_domain_allowlist(domain COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_email_domain_allowlist_created_by
  ON email_domain_allowlist(created_by_admin_id);

-- Seed: the previous hardcoded allowlist, preserved verbatim.
INSERT OR IGNORE INTO email_domain_allowlist (domain) VALUES
  ('126.com'),
  ('163.com'),
  ('188.com'),
  ('aliyun.com'),
  ('aol.com'),
  ('fastmail.com'),
  ('foxmail.com'),
  ('gmail.com'),
  ('gmx.com'),
  ('gmx.net'),
  ('googlemail.com'),
  ('hotmail.com'),
  ('icloud.com'),
  ('live.com'),
  ('mac.com'),
  ('me.com'),
  ('msn.com'),
  ('outlook.com'),
  ('proton.me'),
  ('protonmail.com'),
  ('qq.com'),
  ('sina.com'),
  ('sohu.com'),
  ('vip.126.com'),
  ('vip.163.com'),
  ('vip.qq.com'),
  ('yahoo.com'),
  ('yandex.com'),
  ('yeah.net'),
  ('ymail.com'),
  ('zoho.com');
