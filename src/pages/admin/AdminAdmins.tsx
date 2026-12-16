import { useEffect, useState, type FormEvent } from "react";
import {
  adminAddAdmin,
  adminAdmins,
  adminChangeRole,
  adminDeleteAdmin,
  type AdminAccount,
  type AdminRole,
} from "../../api/admin";
import { validateUsername } from "../../lib/credentials";

export default function AdminAdmins() {
  const [admins, setAdmins] = useState<AdminAccount[]>([]);
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<AdminRole>("admin");
  const [error, setError] = useState("");
  const [usernameError, setUsernameError] = useState("");
  const [notice, setNotice] = useState("");

  function load() {
    adminAdmins().then((result) => {
      if (result.ok) setAdmins(result.admins);
      else setError(result.message);
    });
  }

  useEffect(load, []);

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
    setError("");
    setNotice("");
    const localUsernameError = checkUsername(username);
    setUsernameError(localUsernameError);
    if (localUsernameError) return;

    const result = await adminAddAdmin({
      email,
      username: username || undefined,
      displayName,
      role,
    });
    if (!result.ok) {
      // A username problem belongs under the field, not in a banner that
      // repeats the same sentence twice.
      if (result.fields?.username) setUsernameError(result.fields.username);
      else setError(result.message);
    } else {
      setNotice("Administrator added. That address can now request a sign-in code.");
      setEmail("");
      setUsername("");
      setDisplayName("");
      setUsernameError("");
      load();
    }
  }

  async function changeRole(id: number, next: AdminRole) {
    const result = await adminChangeRole(id, next);
    if (!result.ok) setError(result.message);
    else {
      setNotice("Role updated. That administrator's sessions were revoked.");
      load();
    }
  }

  async function remove(id: number) {
    const result = await adminDeleteAdmin(id);
    if (!result.ok) setError(result.message);
    else {
      setNotice("Administrator removed.");
      load();
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Administrators</h1>
      {error && <p role="alert" className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-200">{error}</p>}
      {notice && <p className="rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-200">{notice}</p>}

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
        <select
          aria-label="Role"
          value={role}
          onChange={(event) => setRole(event.target.value as AdminRole)}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        >
          <option value="admin">Admin</option>
          <option value="owner">Owner</option>
        </select>
        <button type="submit" className="rounded-lg bg-brand-500 px-4 py-2 text-sm">Add</button>

        <p
          id={usernameError ? "username-error" : "username-hint"}
          role={usernameError ? "alert" : undefined}
          className={`basis-full text-xs ${usernameError ? "text-rose-300" : "text-slate-400"}`}
        >
          {usernameError ||
            "Letters, numbers and underscores only (3–40 characters). Leave blank to use the email address."}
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
                    {admin.username || admin.displayName || "—"} · last sign-in{" "}
                    {admin.lastLoginAt || "never"}
                  </p>
                </div>
                <div className="flex items-center gap-2">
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
                    onClick={() => remove(admin.id)}
                    className="rounded-lg border border-rose-500/40 px-2 py-1 text-sm text-rose-300"
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
