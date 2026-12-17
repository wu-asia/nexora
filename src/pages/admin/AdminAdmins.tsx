import { useEffect, useState, type FormEvent } from "react";
import {
  adminAddAdmin,
  adminAdmin,
  adminAdminPermissions,
  adminAdmins,
  adminMe,
  adminChangeRole,
  adminDeleteAdmin,
  adminResetAdminPassword,
  adminRevokeAdminSessions,
  adminSetAdminDisabled,
  adminSetAdminPermissions,
  adminStartImpersonation,
  type AdminAccount,
  type AdminPermissionDefinition,
  type AdminRole,
} from "../../api/admin";
import { validateUsername } from "../../lib/credentials";

/** Human-readable groups; permission keys and descriptions come from the API. */
const PERMISSION_GROUPS: Array<[string, string]> = [
  ["overview", "Overview"],
  ["tickets", "Tickets"],
  ["users", "Customers"],
  ["mail", "Email"],
  ["email_domains", "Registration domains"],
  ["admins", "Administrators"],
  ["audit", "Audit"],
];

export default function AdminAdmins() {
  const [admins, setAdmins] = useState<AdminAccount[]>([]);
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [usernameError, setUsernameError] = useState("");
  const [notice, setNotice] = useState("");
  // The initial / temporary password is only ever held in component memory
  // for the single response that created or reset it; it is never stored.
  const [oneTimeSecret, setOneTimeSecret] = useState("");
  const [resetId, setResetId] = useState<number | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [detail, setDetail] = useState<AdminAccount | null>(null);
  // Permission management is Owner-only. The role comes from the server,
  // not from a hidden button: an ordinary Admin cannot even open this panel.
  const [isOwner, setIsOwner] = useState(false);
  const [permissionTarget, setPermissionTarget] = useState<AdminAccount | null>(null);
  const [permissionKeys, setPermissionKeys] = useState<string[]>([]);
  const [permissionDefinitions, setPermissionDefinitions] = useState<AdminPermissionDefinition[]>([]);
  // Impersonation requires an explicit Owner password re-check. The form state
  // lives only in this component; no password is stored or logged anywhere.
  const [impersonateTarget, setImpersonateTarget] = useState<AdminAccount | null>(null);
  const [reauthPassword, setReauthPassword] = useState("");
  const [impersonateReason, setImpersonateReason] = useState("");
  const [impersonateReadOnly, setImpersonateReadOnly] = useState(false);

  function load() {
    adminAdmins().then((result) => {
      if (result.ok) setAdmins(result.admins);
      else setError(result.message);
    });
  }

  useEffect(() => {
    load();
    // Read the effective console identity, not the raw Owner session: during
    // an impersonation `/console/me` reports the target Admin, so Owner-only
    // controls stay hidden while the Owner acts as someone else.
    adminMe().then((result) => {
      if (result.ok) setIsOwner(result.admin.role === "owner" && !result.impersonation);
    });
  }, []);

  function beginAction() {
    setError("");
    setNotice("");
    setOneTimeSecret("");
  }

  /**
   * The server repeats this check; the local one exists so a typo is caught
   * before a round trip. An empty field is allowed — the address becomes the
   * username, which is what every pre-existing account already does.
   */
  function checkUsername(value: string): string {
    if (!value) return "";
    return validateUsername(value) ?? "";
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    beginAction();
    const localUsernameError = checkUsername(username);
    setUsernameError(localUsernameError);
    if (localUsernameError) return;

    const result = await adminAddAdmin({
      email,
      username: username || undefined,
      displayName,
      password,
      role: "admin",
    });
    if (!result.ok) {
      // A username problem belongs under the field, not in a banner that
      // repeats the same sentence twice.
      if (result.fields?.username) setUsernameError(result.fields.username);
      else if (result.fields?.password) setError(result.fields.password);
      else setError(result.message);
    } else {
      setNotice(
        "Administrator added. Copy the initial password below now — it is shown once and must be changed at first sign-in."
      );
      setOneTimeSecret(result.initialPassword);
      setEmail("");
      setUsername("");
      setDisplayName("");
      setPassword("");
      setUsernameError("");
      load();
    }
  }

  async function changeRole(id: number, next: AdminRole) {
    beginAction();
    const result = await adminChangeRole(id, next);
    if (!result.ok) setError(result.message);
    else {
      setNotice("Role updated. That administrator's sessions were revoked.");
      load();
    }
  }

  async function showDetail(id: number) {
    beginAction();
    const result = await adminAdmin(id);
    if (!result.ok) setError(result.message);
    else setDetail(result.admin);
  }

  async function openPermissions(id: number) {
    beginAction();
    setPermissionTarget(null);
    const result = await adminAdminPermissions(id);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setPermissionTarget(admins.find((admin) => admin.id === id) ?? null);
    setPermissionKeys(result.permissions);
    setPermissionDefinitions(result.definitions);
  }

  function togglePermission(key: string, checked: boolean) {
    setPermissionKeys((current) =>
      checked ? [...new Set([...current, key])].sort() : current.filter((item) => item !== key)
    );
  }

  async function savePermissions() {
    if (!permissionTarget) return;
    beginAction();
    const result = await adminSetAdminPermissions(permissionTarget.id, permissionKeys);
    if (!result.ok) {
      setError(result.fields?.permissions || result.message);
      return;
    }
    setNotice(
      `Permissions saved. Granted: ${result.granted.length}; revoked: ${result.revoked.length}. Changes apply immediately.`
    );
    setPermissionKeys(result.permissions);
    load();
  }

  async function toggleDisabled(admin: AdminAccount) {
    if (
      !admin.disabled &&
      !window.confirm(`Suspend ${admin.email || admin.displayName}? All of their sessions will be revoked.`)
    ) {
      return;
    }
    beginAction();
    const result = await adminSetAdminDisabled(admin.id, !admin.disabled);
    if (!result.ok) setError(result.message);
    else {
      setNotice(
        result.admin.disabled
          ? "Administrator suspended. All sessions were revoked."
          : "Administrator restored. Previous sessions stay revoked."
      );
      load();
    }
  }

  async function revokeSessions(id: number) {
    if (!window.confirm("Revoke every active session for this administrator?")) return;
    beginAction();
    const result = await adminRevokeAdminSessions(id);
    if (!result.ok) setError(result.message);
    else {
      setNotice(`Revoked ${result.sessionsRevoked} active session(s).`);
      load();
    }
  }

  async function resetPasswordSubmit(event: FormEvent, id: number) {
    event.preventDefault();
    if (!window.confirm("Reset this administrator's password? All current sessions will be revoked.")) {
      return;
    }
    beginAction();
    const result = await adminResetAdminPassword(id, resetPassword);
    if (!result.ok) {
      setError(result.fields?.password || result.message);
      return;
    }
    setNotice(
      "Password reset. Copy the temporary password below now — it is shown once, all sessions were revoked, and the administrator must change it at next sign-in."
    );
    setOneTimeSecret(result.temporaryPassword);
    setResetId(null);
    setResetPassword("");
    load();
  }

  async function startImpersonation(event: FormEvent) {
    event.preventDefault();
    const target = impersonateTarget;
    if (!target) return;
    if (
      !window.confirm(
        `Impersonate ${target.email || target.displayName}? Your real owner session stays active, ` +
          "all actions are audited under your identity, and the session is short-lived."
      )
    ) {
      return;
    }
    beginAction();
    const result = await adminStartImpersonation(target.id, {
      password: reauthPassword,
      reason: impersonateReason,
      readOnly: impersonateReadOnly,
    });
    if (!result.ok) {
      setError(result.fields?.password || result.message);
      return;
    }
    // Reload so the shared layout re-fetches /console/me and shows the banner.
    setImpersonateTarget(null);
    setReauthPassword("");
    setImpersonateReason("");
    window.location.assign("/admin");
  }

  async function remove(id: number) {
    if (!window.confirm("Delete this administrator? Their audit and ticket history will be preserved.")) {
      return;
    }
    beginAction();
    const result = await adminDeleteAdmin(id);
    if (!result.ok) setError(result.message);
    else {
      setNotice("Administrator deleted. Audit log and ticket history are preserved.");
      load();
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Administrators</h1>
      {error && (
        <p role="alert" className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-200">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-200">
          {notice}
        </p>
      )}
      {oneTimeSecret && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-100">
          <p>One-time password (shown once, not retrievable later):</p>
          <code className="mt-1 block select-all rounded bg-slate-950/60 px-2 py-1 font-mono text-base">
            {oneTimeSecret}
          </code>
        </div>
      )}

      <form onSubmit={add} className="flex flex-wrap gap-3 rounded-xl border border-slate-800 bg-slate-900 p-5">
        <input
          aria-label="New administrator email"
          type="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="newadmin@gmail.com"
          className="min-w-48 flex-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        />
        <input
          aria-label="Username"
          value={username}
          onChange={(event) => {
            setUsername(event.target.value);
            if (usernameError) setUsernameError(checkUsername(event.target.value));
          }}
          onBlur={() => setUsernameError(checkUsername(username))}
          placeholder="Username (optional)"
          aria-invalid={!!usernameError}
          aria-describedby={usernameError ? "username-error" : "username-hint"}
          className="min-w-40 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        />
        <input
          aria-label="Display name"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          placeholder="Display name (optional)"
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        />
        <input
          aria-label="Initial password"
          type="password"
          required
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="Initial password"
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        />
        <button type="submit" className="rounded-lg bg-brand-500 px-4 py-2 text-sm">Add</button>

        <p
          id={usernameError ? "username-error" : "username-hint"}
          role={usernameError ? "alert" : undefined}
          className={`basis-full text-xs ${usernameError ? "text-rose-300" : "text-slate-400"}`}
        >
          {usernameError ||
            "New accounts are always ordinary Admins. Letters, numbers and underscores only (3–40 characters) for the optional username; the initial password is stored only as a hash and must be changed at first sign-in."}
        </p>
      </form>

      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
        {admins.length === 0 ? (
          <p className="p-5 text-sm text-slate-400">No administrators yet.</p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {admins.map((admin) => (
              <li key={admin.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div>
                  <p className="text-sm font-medium">{admin.email || admin.displayName}</p>
                  <p className="text-xs text-slate-400">
                    {admin.role === "owner" ? "Owner" : "Admin"}
                    {admin.username ? ` · ${admin.username}` : ""} · last sign-in{" "}
                    {admin.lastLoginAt || "never"}
                    {admin.disabled ? " · Suspended" : ""}
                    {admin.mustChangePassword ? " · Password change required" : ""}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label={`Role for ${admin.email}`}
                    value={admin.role}
                    onChange={(event) => changeRole(admin.id, event.target.value as AdminRole)}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-sm"
                  >
                    <option value="admin">Admin</option>
                    <option value="owner">Owner</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => showDetail(admin.id)}
                    className="rounded-lg border border-slate-600 px-2 py-1 text-sm text-slate-200"
                  >
                    Details
                  </button>
                  {isOwner && admin.role === "admin" && (
                    <button
                      type="button"
                      onClick={() => openPermissions(admin.id)}
                      className="rounded-lg border border-slate-600 px-2 py-1 text-sm text-slate-200"
                    >
                      Permissions
                    </button>
                  )}
                  {isOwner && admin.role === "admin" && !admin.disabled && !admin.deleted && (
                    <button
                      type="button"
                      onClick={() => {
                        beginAction();
                        setImpersonateTarget(
                          impersonateTarget?.id === admin.id ? null : admin
                        );
                        setReauthPassword("");
                        setImpersonateReason("");
                        setImpersonateReadOnly(false);
                      }}
                      className="rounded-lg border border-amber-500/50 px-2 py-1 text-sm text-amber-200 hover:bg-amber-500/10"
                    >
                      Impersonate
                    </button>
                  )}
                  {admin.role === "admin" ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          beginAction();
                          setResetId(resetId === admin.id ? null : admin.id);
                          setResetPassword("");
                        }}
                        className="rounded-lg border border-slate-600 px-2 py-1 text-sm text-slate-200"
                      >
                        Reset password
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleDisabled(admin)}
                        className="rounded-lg border border-slate-600 px-2 py-1 text-sm text-slate-200"
                      >
                        {admin.disabled ? "Restore" : "Suspend"}
                      </button>
                      <button
                        type="button"
                        onClick={() => revokeSessions(admin.id)}
                        className="rounded-lg border border-slate-600 px-2 py-1 text-sm text-slate-200"
                      >
                        Revoke sessions
                      </button>
                      <button
                        type="button"
                        onClick={() => remove(admin.id)}
                        className="rounded-lg border border-rose-500/40 px-2 py-1 text-sm text-rose-300"
                      >
                        Delete
                      </button>
                    </>
                  ) : (
                    <span className="text-xs text-slate-500">Owner protected</span>
                  )}
                </div>
                {detail && detail.id === admin.id && (
                  <div className="basis-full rounded-lg border border-slate-800 bg-slate-950/50 p-3 text-xs text-slate-300">
                    <p>
                      ID {detail.id} · {detail.email} · {detail.role === "owner" ? "Owner" : "Admin"}
                      {" · "}
                      {detail.deleted
                        ? "Deleted"
                        : detail.disabled
                          ? "Suspended"
                          : "Active"}
                      {" · "}
                      {detail.mustChangePassword
                        ? "Password change required"
                        : "Password current"}
                      {" · "}active sessions {detail.activeSessions ?? "—"}
                    </p>
                    <p className="mt-1 text-slate-400">
                      Created {detail.createdAt || "unknown"}
                      {" · "}last sign-in {detail.lastLoginAt || "never"}
                      {" · "}password updated {detail.passwordUpdatedAt || "never"}
                    </p>
                    {isOwner && admin.role === "admin" && (
                      <p className="mt-2 flex flex-wrap gap-3">
                        <a
                          href={`/admin/login-history?adminId=${admin.id}`}
                          className="text-brand-300 hover:underline"
                        >
                          Login history
                        </a>
                        <a
                          href={`/admin/sessions?adminId=${admin.id}`}
                          className="text-brand-300 hover:underline"
                        >
                          Session management
                        </a>
                      </p>
                    )}
                  </div>
                )}
                {isOwner && impersonateTarget?.id === admin.id && (
                  <form
                    onSubmit={startImpersonation}
                    className="basis-full space-y-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-slate-200"
                  >
                    <h3 className="font-semibold text-amber-200">
                      Impersonate {admin.email || admin.displayName}
                    </h3>
                    <p className="text-xs text-slate-400">
                      Re-enter your owner password to confirm. The owner session is not replaced; a
                      separate short-lived session is created and every action is audited under your
                      real identity.
                    </p>
                    <input
                      aria-label="Owner password to confirm impersonation"
                      type="password"
                      required
                      autoComplete="current-password"
                      value={reauthPassword}
                      onChange={(event) => setReauthPassword(event.target.value)}
                      placeholder="Your owner password"
                      className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
                    />
                    <input
                      aria-label="Reason for impersonation"
                      required
                      minLength={3}
                      maxLength={200}
                      value={impersonateReason}
                      onChange={(event) => setImpersonateReason(event.target.value)}
                      placeholder="Reason (recorded in the audit log)"
                      className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
                    />
                    <label className="flex items-center gap-2 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={impersonateReadOnly}
                        onChange={(event) => setImpersonateReadOnly(event.target.checked)}
                      />
                      Read-only session (blocks all writes)
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="submit"
                        className="rounded-lg bg-amber-400 px-3 py-1.5 text-sm font-semibold text-slate-900"
                      >
                        Start impersonation
                      </button>
                      <button
                        type="button"
                        onClick={() => setImpersonateTarget(null)}
                        className="rounded-lg border border-slate-600 px-3 py-1.5 text-sm"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
                {isOwner && permissionTarget?.id === admin.id && (
                  <div className="basis-full space-y-3 rounded-lg border border-slate-800 bg-slate-950/50 p-3 text-sm text-slate-300">
                    <h3 className="font-semibold">
                      Permissions for {admin.email || admin.displayName}
                    </h3>
                    <p className="text-xs text-slate-400">
                      Only explicitly enabled capabilities are available. Saving takes effect
                      immediately; the administrator does not need to sign in again.
                    </p>
                    {PERMISSION_GROUPS.map(([group, label]) => {
                      const groupDefinitions = permissionDefinitions.filter(
                        (definition) => definition.group === group
                      );
                      if (groupDefinitions.length === 0) return null;
                      return (
                        <fieldset key={group} className="rounded-lg border border-slate-800 p-3">
                          <legend className="px-1 font-medium text-slate-200">{label}</legend>
                          <div className="space-y-2">
                            {groupDefinitions.map((definition) => (
                              <label
                                key={definition.key}
                                className="flex items-start gap-2 text-xs text-slate-300"
                              >
                                <input
                                  type="checkbox"
                                  aria-label={`Permission ${definition.key}`}
                                  checked={permissionKeys.includes(definition.key)}
                                  disabled={definition.ownerOnly}
                                  onChange={(event) =>
                                    togglePermission(definition.key, event.target.checked)
                                  }
                                  className="mt-0.5"
                                />
                                <span>
                                  <code className="text-slate-400">{definition.key}</code>
                                  {" — "}
                                  {definition.description}
                                  {definition.ownerOnly && (
                                    <strong className="text-amber-300"> Owner only</strong>
                                  )}
                                </span>
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      );
                    })}
                    <button
                      type="button"
                      onClick={savePermissions}
                      className="rounded-lg bg-brand-500 px-3 py-1.5 text-sm"
                    >
                      Save permissions
                    </button>
                  </div>
                )}
                {resetId === admin.id && (
                  <form
                    onSubmit={(event) => resetPasswordSubmit(event, admin.id)}
                    className="flex basis-full flex-wrap items-center gap-2 border-t border-slate-800 pt-3"
                  >
                    <input
                      aria-label={`New temporary password for ${admin.email || admin.id}`}
                      type="password"
                      required
                      autoComplete="new-password"
                      value={resetPassword}
                      onChange={(event) => setResetPassword(event.target.value)}
                      placeholder="New temporary password"
                      className="min-w-48 flex-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-brand-500 px-3 py-1.5 text-sm"
                    >
                      Confirm reset
                    </button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
