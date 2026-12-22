import {
  ACCOUNT_DELETE_CONFIRMATION,
  MIN_PASSWORD_LENGTH,
  getAvailableTimezones,
  isValidIanaTimezone,
  validateDisplayName,
  validatePasswordPolicy,
} from "@saved-resources/shared/auth-validation";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { authApi, type SessionListItem } from "../api.js";
import { useAuth } from "../auth-hooks.js";
import { PasswordField } from "../components/PasswordField.js";
import { Link } from "../router.js";
import { useRouter } from "../router-hooks.js";

const CARD_CLASS = "rounded-lg border border-slate-200 bg-white p-5 shadow-xs sm:p-6";
const INPUT_CLASS =
  "block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:ring-2 focus:ring-slate-900 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500";
const PRIMARY_BTN_CLASS =
  "rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-60";
const SECONDARY_BTN_CLASS =
  "rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-800 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-60";
const DANGER_BTN_CLASS =
  "rounded-md bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700 disabled:cursor-not-allowed disabled:opacity-60";

function formatUtcTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function AuthenticatedLandingPage() {
  const { account, clearAccount } = useAuth();
  const { navigate } = useRouter();
  const [signingOut, setSigningOut] = useState(false);

  if (!account) return null;

  const handleSignOut = async () => {
    setSigningOut(true);
    await authApi.signOut();
    clearAccount();
    navigate("/sign-in", { replace: true });
  };

  return (
    <div className="space-y-6">
      <section
        aria-labelledby="account-home-heading"
        className="flex flex-wrap items-start justify-between gap-4"
      >
        <div>
          <p className="text-sm font-medium text-slate-600">Signed in</p>
          <h1
            id="account-home-heading"
            className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl"
          >
            Welcome, {account.user.name}
          </h1>
          <p className="mt-1 text-sm text-slate-600">{account.user.email}</p>
        </div>
        <button
          type="button"
          onClick={() => void handleSignOut()}
          disabled={signingOut}
          className={SECONDARY_BTN_CLASS}
        >
          {signingOut ? "Signing out..." : "Sign out"}
        </button>
      </section>

      <section aria-labelledby="account-summary-heading" className={CARD_CLASS}>
        <h2 id="account-summary-heading" className="text-lg font-semibold text-slate-900">
          Account foundation ready
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-slate-700">
          Your verified account and isolated database preferences are active. Saved resource
          management, categories, tags, AI enrichment, search, and reminders are planned for later
          stages and are not included in this build.
        </p>

        <dl className="mt-5 grid gap-4 border-t border-slate-100 pt-5 sm:grid-cols-3">
          <div>
            <dt className="text-xs font-medium tracking-wide text-slate-600 uppercase">Email</dt>
            <dd className="mt-1 text-sm font-medium text-slate-900">
              {account.user.emailVerified ? "Verified" : "Pending"}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-slate-600 uppercase">Timezone</dt>
            <dd className="mt-1 text-sm font-medium text-slate-900">
              {account.preferences.timezone}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-slate-600 uppercase">
              Current session
            </dt>
            <dd className="mt-1 font-mono text-xs text-slate-800">
              …{account.session.id.slice(-8)}
            </dd>
          </div>
        </dl>

        <div className="mt-6 flex flex-wrap gap-2.5 border-t border-slate-100 pt-5">
          <Link to="/settings/profile" className={SECONDARY_BTN_CLASS}>
            Edit profile & timezone
          </Link>
          <Link to="/settings/password" className={SECONDARY_BTN_CLASS}>
            Change password
          </Link>
          <Link to="/settings/sessions" className={SECONDARY_BTN_CLASS}>
            Manage sessions
          </Link>
          <Link
            to="/settings/delete-account"
            className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2 text-sm font-medium text-red-800 hover:bg-red-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700"
          >
            Delete account
          </Link>
        </div>
      </section>
    </div>
  );
}

export function ProfileSettingsPage() {
  const { account, setAccount, clearAccount } = useAuth();
  const { navigate } = useRouter();
  const timezones = useMemo(() => getAvailableTimezones(), []);

  const [name, setName] = useState(account?.user.name ?? "");
  const [timezone, setTimezone] = useState(account?.preferences.timezone ?? "UTC");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!account) return null;

  const detectedBrowserTz = (() => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return isValidIanaTimezone(tz) ? tz : null;
    } catch {
      return null;
    }
  })();

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setError(null);

    const nameRes = validateDisplayName(name);
    if (!nameRes.valid) {
      setError(nameRes.error);
      return;
    }
    if (!isValidIanaTimezone(timezone)) {
      setError("Please select a valid IANA timezone.");
      return;
    }

    setSaving(true);
    const res = await authApi.updateProfile({ name: nameRes.value, timezone });
    setSaving(false);

    if (res.status === 401) {
      clearAccount();
      navigate("/sign-in", { replace: true });
      return;
    }
    if (!res.ok || !res.data) {
      setError(res.message ?? "Unable to save profile changes.");
      return;
    }

    setAccount(res.data);
    setNotice("Your profile and timezone preferences have been saved.");
  };

  return (
    <section aria-labelledby="profile-heading" className={`mx-auto max-w-2xl ${CARD_CLASS}`}>
      <h1 id="profile-heading" className="text-2xl font-semibold tracking-tight text-slate-900">
        Profile settings
      </h1>
      <p className="mt-1.5 text-sm text-slate-600">
        Update your display name and preferred timezone. Your email address is read-only.
      </p>

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-6 space-y-4">
        {error ? (
          <div
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            {error}
          </div>
        ) : null}
        {notice ? (
          <div
            role="status"
            className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
          >
            {notice}
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label htmlFor="profile-email" className="block text-sm font-medium text-slate-900">
            Email address
          </label>
          <input
            id="profile-email"
            type="email"
            value={account.user.email}
            readOnly
            className="block w-full rounded-md border border-slate-200 bg-slate-100 px-3 py-2 text-sm text-slate-700"
          />
          <p className="text-xs text-slate-600">
            Status: {account.user.emailVerified ? "Verified" : "Unverified"} · Read-only in Stage 03
          </p>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="profile-name" className="block text-sm font-medium text-slate-900">
            Display name
          </label>
          <input
            id="profile-name"
            type="text"
            autoComplete="name"
            required
            disabled={saving}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={INPUT_CLASS}
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="profile-timezone" className="block text-sm font-medium text-slate-900">
              Timezone (IANA)
            </label>
            {detectedBrowserTz && detectedBrowserTz !== timezone ? (
              <button
                type="button"
                onClick={() => setTimezone(detectedBrowserTz)}
                className="text-xs font-medium text-slate-900 underline underline-offset-2"
              >
                Use browser timezone ({detectedBrowserTz})
              </button>
            ) : null}
          </div>
          <select
            id="profile-timezone"
            value={timezone}
            disabled={saving}
            onChange={(e) => setTimezone(e.target.value)}
            className={INPUT_CLASS}
          >
            {!timezones.includes(timezone) ? <option value={timezone}>{timezone}</option> : null}
            {timezones.map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap gap-3 pt-2">
          <button type="submit" disabled={saving} className={PRIMARY_BTN_CLASS}>
            {saving ? "Saving..." : "Save changes"}
          </button>
          <Link to="/app" className={SECONDARY_BTN_CLASS}>
            Back to account
          </Link>
        </div>
      </form>
    </section>
  );
}

export function ChangePasswordPage() {
  const { clearAccount } = useAuth();
  const { navigate } = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setError(null);

    if (!currentPassword) {
      setError("Please enter your current password.");
      return;
    }
    const pwRes = validatePasswordPolicy(newPassword);
    if (!pwRes.valid) {
      setError(pwRes.error);
      return;
    }

    setSubmitting(true);
    const res = await authApi.changePassword({ currentPassword, newPassword });
    setSubmitting(false);

    if (res.status === 401) {
      clearAccount();
      navigate("/sign-in", { replace: true });
      return;
    }
    if (!res.ok) {
      setError(res.message ?? "Unable to change your password.");
      return;
    }

    setCurrentPassword("");
    setNewPassword("");
    setNotice("Password changed successfully. All other active sessions have been signed out.");
  };

  return (
    <section aria-labelledby="change-pw-heading" className={`mx-auto max-w-2xl ${CARD_CLASS}`}>
      <h1 id="change-pw-heading" className="text-2xl font-semibold tracking-tight text-slate-900">
        Change password
      </h1>
      <p className="mt-1.5 text-sm text-slate-600">
        Updating your password revokes all other active sessions on your account.
      </p>

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-6 space-y-4">
        {error ? (
          <div
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            {error}
          </div>
        ) : null}
        {notice ? (
          <div
            role="status"
            className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
          >
            {notice}
          </div>
        ) : null}

        <PasswordField
          id="change-current-pw"
          name="currentPassword"
          label="Current password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={setCurrentPassword}
          disabled={submitting}
        />

        <PasswordField
          id="change-new-pw"
          name="newPassword"
          label="New password"
          autoComplete="new-password"
          value={newPassword}
          onChange={setNewPassword}
          disabled={submitting}
          hint={`Use at least ${MIN_PASSWORD_LENGTH} characters. Passphrases and spaces are encouraged.`}
        />

        <div className="flex flex-wrap gap-3 pt-2">
          <button type="submit" disabled={submitting} className={PRIMARY_BTN_CLASS}>
            {submitting ? "Updating..." : "Update password"}
          </button>
          <Link to="/app" className={SECONDARY_BTN_CLASS}>
            Back to account
          </Link>
        </div>
      </form>
    </section>
  );
}

export function SessionsPage() {
  const { clearAccount } = useAuth();
  const { navigate } = useRouter();
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await authApi.listSessions();
    setLoading(false);
    if (res.status === 401) {
      clearAccount();
      navigate("/sign-in", { replace: true });
      return;
    }
    if (!res.ok || !res.data) {
      setError(res.message ?? "Unable to load active sessions.");
      return;
    }
    setSessions(res.data.sessions);
  }, [clearAccount, navigate]);

  useEffect(() => {
    let active = true;
    void authApi.listSessions().then((res) => {
      if (!active) return;
      setLoading(false);
      if (res.status === 401) {
        clearAccount();
        navigate("/sign-in", { replace: true });
        return;
      }
      if (!res.ok || !res.data) {
        setError(res.message ?? "Unable to load active sessions.");
        return;
      }
      setSessions(res.data.sessions);
    });
    return () => {
      active = false;
    };
  }, [clearAccount, navigate]);

  const handleRevoke = async (session: SessionListItem) => {
    setBusyId(session.id);
    setError(null);
    setNotice(null);
    const res = await authApi.revokeSession(session.id);
    setBusyId(null);

    if (res.status === 401) {
      clearAccount();
      navigate("/sign-in", { replace: true });
      return;
    }
    if (!res.ok) {
      setError(res.message ?? "Unable to revoke session.");
      return;
    }
    if (session.isCurrent) {
      clearAccount();
      navigate("/sign-in", { replace: true });
      return;
    }
    setNotice("Session revoked.");
    await load();
  };

  const handleRevokeOthers = async () => {
    setBusyId("others");
    setError(null);
    setNotice(null);
    const res = await authApi.revokeOtherSessions();
    setBusyId(null);
    if (!res.ok || !res.data) {
      setError(res.message ?? "Unable to revoke other sessions.");
      return;
    }
    setNotice(`Signed out ${res.data.revokedCount} other session(s).`);
    await load();
  };

  const otherCount = sessions.filter((s) => !s.isCurrent).length;

  return (
    <section aria-labelledby="sessions-heading" className={`mx-auto max-w-2xl ${CARD_CLASS}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1
            id="sessions-heading"
            className="text-2xl font-semibold tracking-tight text-slate-900"
          >
            Active sessions
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Review devices signed in to your account and revoke access immediately.
          </p>
        </div>
        {otherCount > 0 ? (
          <button
            type="button"
            onClick={() => void handleRevokeOthers()}
            disabled={busyId !== null}
            className={SECONDARY_BTN_CLASS}
          >
            {busyId === "others" ? "Revoking..." : "Sign out other sessions"}
          </button>
        ) : null}
      </div>

      {error ? (
        <div
          role="alert"
          className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
        >
          {error}
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
        >
          {notice}
        </div>
      ) : null}

      {loading ? (
        <p className="mt-6 text-sm text-slate-600">Loading active sessions...</p>
      ) : sessions.length === 0 ? (
        <p className="mt-6 text-sm text-slate-600">No active sessions found.</p>
      ) : (
        <ul className="mt-6 divide-y divide-slate-200 border-t border-slate-200">
          {sessions.map((session) => (
            <li key={session.id} className="flex flex-wrap items-start justify-between gap-3 py-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-medium text-slate-900">
                    Session …{session.id.slice(-8)}
                  </span>
                  {session.isCurrent ? (
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-900">
                      Current device
                    </span>
                  ) : null}
                </div>
                <p className="truncate text-xs text-slate-600">
                  {session.userAgent ?? "Browser / client device"}
                </p>
                <p className="text-xs text-slate-600">
                  Signed in {formatUtcTimestamp(session.createdAt)} · Expires{" "}
                  {formatUtcTimestamp(session.expiresAt)}
                </p>
              </div>

              <button
                type="button"
                onClick={() => void handleRevoke(session)}
                disabled={busyId !== null}
                className={SECONDARY_BTN_CLASS}
              >
                {busyId === session.id ? "Revoking..." : session.isCurrent ? "Sign out" : "Revoke"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function DeleteAccountPage() {
  const { clearAccount } = useAuth();
  const { navigate } = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit =
    acknowledged &&
    confirmation === ACCOUNT_DELETE_CONFIRMATION &&
    currentPassword.length > 0 &&
    !submitting;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!acknowledged || confirmation !== ACCOUNT_DELETE_CONFIRMATION) {
      setError(`Confirm you understand and type ${ACCOUNT_DELETE_CONFIRMATION} to continue.`);
      return;
    }

    setSubmitting(true);
    const res = await authApi.deleteAccount({
      currentPassword,
      confirmation: ACCOUNT_DELETE_CONFIRMATION,
    });
    setSubmitting(false);

    if (res.status === 401) {
      clearAccount();
      navigate("/sign-in", { replace: true });
      return;
    }
    if (!res.ok) {
      setError(res.message ?? "Unable to delete account right now.");
      return;
    }

    clearAccount();
    navigate("/account-deleted", { replace: true });
  };

  return (
    <section
      aria-labelledby="delete-heading"
      className="mx-auto max-w-2xl rounded-lg border border-red-200 bg-white p-5 shadow-xs sm:p-6"
    >
      <h1 id="delete-heading" className="text-2xl font-semibold tracking-tight text-red-900">
        Delete account permanently
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-700">
        This action is permanent and cannot be undone. Your account credentials, sessions,
        verification records, and preferences will be permanently deleted immediately.
      </p>

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-6 space-y-4">
        {error ? (
          <div
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            {error}
          </div>
        ) : null}

        <PasswordField
          id="delete-current-pw"
          name="currentPassword"
          label="Current password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={setCurrentPassword}
          disabled={submitting}
        />

        <div className="space-y-1.5">
          <label htmlFor="delete-confirm-text" className="block text-sm font-medium text-slate-900">
            Type{" "}
            <code className="rounded bg-slate-100 px-1 py-0.5 font-mono">
              {ACCOUNT_DELETE_CONFIRMATION}
            </code>{" "}
            to confirm
          </label>
          <input
            id="delete-confirm-text"
            type="text"
            autoComplete="off"
            disabled={submitting}
            value={confirmation}
            onChange={(e) => setConfirmation(e.target.value)}
            className={INPUT_CLASS}
          />
        </div>

        <label className="flex items-start gap-2.5 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
            disabled={submitting}
            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-red-700 focus:ring-red-700"
          />
          <span>I understand that deleting my account is permanent and cannot be undone.</span>
        </label>

        <div className="flex flex-wrap gap-3 pt-2">
          <button type="submit" disabled={!canSubmit} className={DANGER_BTN_CLASS}>
            {submitting ? "Deleting account..." : "Permanently delete account"}
          </button>
          <Link to="/app" className={SECONDARY_BTN_CLASS}>
            Cancel
          </Link>
        </div>
      </form>
    </section>
  );
}
