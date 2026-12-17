-- Migration 009 — fine-grained administrator permissions (Owner/Admin Phase 3)
--
-- The catalogue is stored in the database so the server can validate every
-- key and the console can render a human-readable, grouped permission picker.
-- Grants are per ordinary Admin. Owners are always authorised by role and do
-- NOT need grant rows; their authority cannot be removed by editing grants.
--
-- Keys marked owner_only are catalogued for a single vocabulary but can never
-- be granted to an ordinary Admin: the service rejects them, and even a
-- hand-inserted grant row is ignored by the permission check.
--
-- Baseline grants reproduce exactly the access an ordinary Admin had before
-- this phase (tickets, users, mail read, allowlist read, dashboard). They do
-- not include any administrator management, audit, or configuration-write
-- permission. New accounts receive the same documented baseline in the
-- repository insert path, so the upgrade does not accidentally grant more.
-- No existing migration is modified and no role/account is created here.

CREATE TABLE IF NOT EXISTS admin_permissions (
  key         TEXT PRIMARY KEY,
  group_name  TEXT NOT NULL,
  description TEXT NOT NULL,
  owner_only  INTEGER NOT NULL DEFAULT 0 CHECK (owner_only IN (0, 1)),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO admin_permissions (key, group_name, description, owner_only) VALUES
  ('dashboard.view',        'overview',      'View the console overview and aggregate counters.', 0),
  ('tickets.view',          'tickets',       'View customer ticket lists, threads and history.', 0),
  ('tickets.reply',         'tickets',       'Post public replies to customer tickets.', 0),
  ('tickets.note',          'tickets',       'Post internal notes on customer tickets.', 0),
  ('tickets.close',         'tickets',       'Change ticket status and reopen closed tickets.', 0),
  ('tickets.manage',        'tickets',       'Full ticket management; implies all other ticket permissions.', 0),
  ('users.view',            'users',         'View customer email list and per-customer ticket history.', 0),
  ('mail.view',             'mail',          'View email policy, overrides, send stats and logs.', 0),
  ('mail.manage',           'mail',          'Change system-wide email policy and per-address overrides.', 1),
  ('email_domains.view',    'email_domains', 'View the registration email-domain allowlist.', 0),
  ('email_domains.manage',  'email_domains', 'Add or remove registration-allowed email domains.', 1),
  ('admins.view',           'admins',        'View administrator accounts and account details.', 0),
  ('admins.manage',         'admins',        'Create, update, suspend, reset, delete administrators and change roles.', 1),
  ('admins.sessions.revoke','admins',        'Revoke administrator sessions.', 1),
  ('audit.view',            'audit',         'Read the administrator audit log.', 0),
  ('audit.export',          'audit',         'Export audit data (reserved; no endpoint yet).', 1);

CREATE TABLE IF NOT EXISTS admin_permission_grants (
  admin_id            INTEGER NOT NULL REFERENCES administrators(id) ON DELETE CASCADE,
  permission_key      TEXT NOT NULL REFERENCES admin_permissions(key) ON DELETE CASCADE,
  granted_by_admin_id INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  granted_at          TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (admin_id, permission_key)
);

CREATE INDEX IF NOT EXISTS idx_admin_permission_grants_key
  ON admin_permission_grants(permission_key, admin_id);

-- Existing ordinary admins keep their previous read/operate capabilities.
-- This is a narrow, explicitly enumerated baseline — not "all permissions".
INSERT OR IGNORE INTO admin_permission_grants (admin_id, permission_key, granted_at)
SELECT a.id, p.key, datetime('now')
  FROM administrators AS a
  CROSS JOIN admin_permissions AS p
 WHERE a.role = 'admin'
   AND a.deleted_at IS NULL
   AND p.key IN (
     'dashboard.view', 'tickets.view', 'tickets.reply', 'tickets.note',
     'tickets.close', 'users.view', 'mail.view', 'email_domains.view'
   );
