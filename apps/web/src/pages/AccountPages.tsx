import {
  ACCOUNT_DELETE_CONFIRMATION,
  MIN_PASSWORD_LENGTH,
  getAvailableTimezones,
  isValidIanaTimezone,
  validateDisplayName,
  validatePasswordPolicy,
} from "@saved-resources/shared/auth-validation";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { authApi, type SessionListItem } from "../api.js";
import { useAuth } from "../auth-hooks.js";
import { PasswordField } from "../components/PasswordField.js";
import { Alert } from "../components/ui/Alert.js";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { buttonClassName } from "../components/ui/button-styles.js";
import { FormField, Select, TextInput } from "../components/ui/Field.js";
import { Link } from "../router.js";
import { AiPreferencesCard } from "../components/account/AiPreferencesCard.js";
import { NotificationPreferencesCard } from "../components/account/NotificationPreferencesCard.js";
import { PwaInstallSettingsCard } from "../components/pwa/PwaInstallCard.js";
import { invalidateDashboard } from "../lib/dashboard-invalidation.js";
import { queryKeys } from "../lib/query-keys.js";
import { useRouter } from "../router-hooks.js";
import { useTrackActiveOperation, useTrackUnsavedWork } from "../lib/pwa-update-safety.js";

const CARD_CLASS =
  "rounded-2xl border border-ink/20 bg-surface p-5 shadow-[3px_3px_0_0_rgba(33,25,21,0.07)] sm:p-6";

function formatUtcTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function AccountOverviewPage() {
  const { account, signOut } = useAuth();
  const { navigate } = useRouter();
  const queryClient = useQueryClient();
  const [signingOut, setSigningOut] = useState(false);
  const signingOutRef = useRef(false);

  if (!account) return null;

  const handleSignOut = async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setSigningOut(true);
    void queryClient.cancelQueries();
    try {
      const result = await signOut();
      if (result.outcome === "stale") return;
      queryClient.clear();
      navigate("/sign-in", { replace: true, bypassDirty: true });
    } finally {
      signingOutRef.current = false;
      setSigningOut(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <section
        aria-labelledby="account-home-heading"
        className="flex flex-wrap items-start justify-between gap-4"
      >
        <div className="min-w-0">
          <p className="text-xs font-semibold tracking-wider text-accent uppercase">Account</p>
          <h1
            id="account-home-heading"
            className="mt-1 font-display break-words text-2xl font-bold tracking-tight text-ink sm:text-3xl"
          >
            Welcome, {account.user.name}
          </h1>
          <p className="mt-1 break-all text-sm text-ink-secondary">{account.user.email}</p>
        </div>
        <Button variant="secondary" loading={signingOut} onClick={() => void handleSignOut()}>
          {signingOut ? "Signing out..." : "Sign out"}
        </Button>
      </section>

      <section aria-labelledby="account-summary-heading" className={CARD_CLASS}>
        <h2 id="account-summary-heading" className="text-base font-semibold text-ink">
          Account details
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
          Manage your profile, timezone preference, password, and active browser sessions.
        </p>

        <dl className="mt-5 grid gap-4 border-t border-border pt-5 sm:grid-cols-3">
          <div>
            <dt className="text-xs font-medium tracking-wide text-ink-muted uppercase">Email</dt>
            <dd className="mt-1 text-sm font-medium text-ink">
              {account.user.emailVerified ? "Verified" : "Pending"}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-ink-muted uppercase">Timezone</dt>
            <dd className="mt-1 break-words text-sm font-medium text-ink">
              {account.preferences.timezone}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-ink-muted uppercase">
              Current session
            </dt>
            <dd className="mt-1 font-mono text-xs text-ink-secondary">
              …{account.session.id.slice(-8)}
            </dd>
          </div>
        </dl>

        <div className="mt-6 flex flex-wrap gap-2.5 border-t border-border pt-5">
          <Link to="/settings/profile" className={buttonClassName({ variant: "secondary" })}>
            Edit profile & timezone
          </Link>
          <Link to="/settings/password" className={buttonClassName({ variant: "secondary" })}>
            Change password
          </Link>
          <Link to="/settings/sessions" className={buttonClassName({ variant: "secondary" })}>
            Manage sessions
          </Link>
          <Link
            to="/settings/delete-account"
            className={buttonClassName({ variant: "danger-outline" })}
          >
            Delete account
          </Link>
        </div>
      </section>

      <NotificationPreferencesCard />
      <AiPreferencesCard />
      <PwaInstallSettingsCard />
    </div>
  );
}

export function ProfileSettingsPage() {
  const { account, setAccount, clearAccount, sessionGeneration, isCurrentSession } = useAuth();
  const { navigate } = useRouter();
  const queryClient = useQueryClient();
  const timezones = useMemo(() => getAvailableTimezones(), []);

  const [name, setName] = useState(account?.user.name ?? "");
  const [timezone, setTimezone] = useState(account?.preferences.timezone ?? "UTC");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  useTrackUnsavedWork(
    "settings-profile",
    Boolean(account && (name !== account.user.name || timezone !== account.preferences.timezone)),
  );
  useTrackActiveOperation("settings-profile-save", saving);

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
    if (savingRef.current) return;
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

    const capturedGen = sessionGeneration;
    savingRef.current = true;
    setSaving(true);
    const res = await authApi.updateProfile({ name: nameRes.value, timezone });
    savingRef.current = false;
    if (!isCurrentSession(capturedGen)) return;
    setSaving(false);

    if (res.status === 401) {
      void queryClient.cancelQueries();
      queryClient.clear();
      clearAccount();
      navigate("/sign-in", { replace: true, bypassDirty: true });
      return;
    }
    if (!res.ok || !res.data) {
      setError(res.message ?? "Unable to save profile changes.");
      return;
    }

    const previousTimezone = account?.preferences.timezone;
    setAccount(res.data);
    if (previousTimezone !== res.data.preferences.timezone) {
      const uid = res.data.user.id;
      await Promise.all([
        invalidateDashboard(queryClient, uid),
        queryClient.invalidateQueries({ queryKey: queryKeys.reminders(uid) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(uid) }),
      ]);
    }
    setNotice("Your profile and timezone preferences have been saved.");
  };

  return (
    <section aria-labelledby="profile-heading" className={`mx-auto max-w-2xl ${CARD_CLASS}`}>
      <h1 id="profile-heading" className="font-display text-2xl font-bold tracking-tight text-ink">
        Profile settings
      </h1>
      <p className="mt-1.5 text-sm text-ink-secondary">
        Update your display name and preferred timezone. Your email address is read-only.
      </p>

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-6 space-y-4">
        {error ? (
          <Alert tone="error">
            <p>{error}</p>
          </Alert>
        ) : null}
        {notice ? (
          <Alert tone="success">
            <p>{notice}</p>
          </Alert>
        ) : null}

        <FormField
          id="profile-email"
          label="Email address"
          hint={`Status: ${account.user.emailVerified ? "Verified" : "Unverified"} · Read-only`}
        >
          {(ariaProps) => (
            <TextInput
              {...ariaProps}
              type="email"
              value={account.user.email}
              readOnly
              className="bg-surface-subtle text-ink-secondary"
            />
          )}
        </FormField>

        <FormField id="profile-name" label="Display name" required>
          {(ariaProps) => (
            <TextInput
              {...ariaProps}
              type="text"
              autoComplete="name"
              required
              disabled={saving}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </FormField>

        <FormField
          id="profile-timezone"
          label="Timezone (IANA)"
          labelExtra={
            detectedBrowserTz && detectedBrowserTz !== timezone ? (
              <button
                type="button"
                onClick={() => setTimezone(detectedBrowserTz)}
                className="text-xs font-medium text-accent underline underline-offset-2 hover:text-accent-hover"
              >
                Use browser timezone ({detectedBrowserTz})
              </button>
            ) : null
          }
        >
          {(ariaProps) => (
            <Select
              {...ariaProps}
              value={timezone}
              disabled={saving}
              onChange={(e) => setTimezone(e.target.value)}
            >
              {!timezones.includes(timezone) ? <option value={timezone}>{timezone}</option> : null}
              {timezones.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </Select>
          )}
        </FormField>

        <div className="flex flex-wrap gap-3 pt-2">
          <Button type="submit" variant="primary" loading={saving}>
            {saving ? "Saving..." : "Save changes"}
          </Button>
          <Link to="/settings" className={buttonClassName({ variant: "secondary" })}>
            Back to account
          </Link>
        </div>
      </form>
    </section>
  );
}

export function ChangePasswordPage() {
  const { clearAccount, sessionGeneration, isCurrentSession } = useAuth();
  const { navigate } = useRouter();
  const queryClient = useQueryClient();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  useTrackUnsavedWork("settings-password", Boolean(currentPassword || newPassword));
  useTrackActiveOperation("settings-password-submit", submitting);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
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

    const capturedGen = sessionGeneration;
    submittingRef.current = true;
    setSubmitting(true);
    const res = await authApi.changePassword({ currentPassword, newPassword });
    submittingRef.current = false;
    if (!isCurrentSession(capturedGen)) return;
    setSubmitting(false);

    if (res.status === 401) {
      void queryClient.cancelQueries();
      queryClient.clear();
      clearAccount();
      navigate("/sign-in", { replace: true, bypassDirty: true });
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
      <h1
        id="change-pw-heading"
        className="font-display text-2xl font-bold tracking-tight text-ink"
      >
        Change password
      </h1>
      <p className="mt-1.5 text-sm text-ink-secondary">
        Updating your password revokes all other active sessions on your account.
      </p>

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-6 space-y-4">
        {error ? (
          <Alert tone="error">
            <p>{error}</p>
          </Alert>
        ) : null}
        {notice ? (
          <Alert tone="success">
            <p>{notice}</p>
          </Alert>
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
          minLength={MIN_PASSWORD_LENGTH}
          value={newPassword}
          onChange={setNewPassword}
          disabled={submitting}
          hint={`Use at least ${MIN_PASSWORD_LENGTH} characters. Longer passwords are recommended.`}
        />

        <div className="flex flex-wrap gap-3 pt-2">
          <Button type="submit" variant="primary" loading={submitting}>
            {submitting ? "Updating..." : "Update password"}
          </Button>
          <Link to="/settings" className={buttonClassName({ variant: "secondary" })}>
            Back to account
          </Link>
        </div>
      </form>
    </section>
  );
}

export function SessionsPage() {
  const { clearAccount, sessionGeneration, isCurrentSession } = useAuth();
  const { navigate } = useRouter();
  const queryClient = useQueryClient();
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useTrackActiveOperation("settings-sessions", busyId !== null);

  const expireSession = useCallback(() => {
    void queryClient.cancelQueries();
    queryClient.clear();
    clearAccount({ broadcast: "session-revoked" });
    navigate("/sign-in", { replace: true, bypassDirty: true });
  }, [clearAccount, navigate, queryClient]);

  const load = useCallback(async () => {
    const capturedGen = sessionGeneration;
    setLoading(true);
    setError(null);
    const res = await authApi.listSessions();
    if (!isCurrentSession(capturedGen)) return;
    setLoading(false);
    if (res.status === 401) {
      expireSession();
      return;
    }
    if (!res.ok || !res.data) {
      setError(res.message ?? "Unable to load active sessions.");
      return;
    }
    setSessions(res.data.sessions);
  }, [expireSession, isCurrentSession, sessionGeneration]);

  useEffect(() => {
    let active = true;
    const capturedGen = sessionGeneration;
    void authApi.listSessions().then((res) => {
      if (!active || !isCurrentSession(capturedGen)) return;
      setLoading(false);
      if (res.status === 401) {
        expireSession();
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
  }, [expireSession, isCurrentSession, sessionGeneration]);

  const handleRevoke = async (session: SessionListItem) => {
    if (busyId !== null) return;
    const capturedGen = sessionGeneration;
    setBusyId(session.id);
    setError(null);
    setNotice(null);
    const res = await authApi.revokeSession(session.id);
    if (!isCurrentSession(capturedGen)) return;
    setBusyId(null);

    if (res.status === 401) {
      expireSession();
      return;
    }
    if (!res.ok) {
      setError(res.message ?? "Unable to revoke session.");
      return;
    }
    if (session.isCurrent) {
      expireSession();
      return;
    }
    setNotice("Session revoked.");
    await load();
  };

  const handleRevokeOthers = async () => {
    if (busyId !== null) return;
    const capturedGen = sessionGeneration;
    setBusyId("others");
    setError(null);
    setNotice(null);
    const res = await authApi.revokeOtherSessions();
    if (!isCurrentSession(capturedGen)) return;
    setBusyId(null);
    if (res.status === 401) {
      expireSession();
      return;
    }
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
            className="font-display text-2xl font-bold tracking-tight text-ink"
          >
            Active sessions
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Review devices signed in to your account and revoke access immediately.
          </p>
        </div>
        {otherCount > 0 ? (
          <Button
            variant="secondary"
            size="sm"
            loading={busyId === "others"}
            disabled={busyId !== null}
            onClick={() => void handleRevokeOthers()}
          >
            {busyId === "others" ? "Revoking..." : "Sign out other sessions"}
          </Button>
        ) : null}
      </div>

      {error ? (
        <Alert tone="error" className="mt-4">
          <p>{error}</p>
        </Alert>
      ) : null}
      {notice ? (
        <Alert tone="success" className="mt-4">
          <p>{notice}</p>
        </Alert>
      ) : null}

      {loading ? (
        <p className="mt-6 text-sm text-ink-muted">Loading active sessions...</p>
      ) : sessions.length === 0 ? (
        <p className="mt-6 text-sm text-ink-muted">No active sessions found.</p>
      ) : (
        <ul className="mt-6 divide-y divide-border border-t border-border">
          {sessions.map((session) => (
            <li key={session.id} className="flex flex-wrap items-start justify-between gap-3 py-4">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-medium text-ink">
                    Session …{session.id.slice(-8)}
                  </span>
                  {session.isCurrent ? <Badge tone="success">Current device</Badge> : null}
                </div>
                <p className="truncate text-xs text-ink-secondary">
                  {session.userAgent ?? "Browser / client device"}
                </p>
                <p className="text-xs text-ink-muted">
                  Signed in {formatUtcTimestamp(session.createdAt)} · Expires{" "}
                  {formatUtcTimestamp(session.expiresAt)}
                </p>
              </div>

              <Button
                variant="secondary"
                size="sm"
                loading={busyId === session.id}
                disabled={busyId !== null}
                onClick={() => void handleRevoke(session)}
              >
                {busyId === session.id ? "Revoking..." : session.isCurrent ? "Sign out" : "Revoke"}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function DeleteAccountPage() {
  const { clearAccount, sessionGeneration, isCurrentSession } = useAuth();
  const { navigate } = useRouter();
  const queryClient = useQueryClient();
  const [currentPassword, setCurrentPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  useTrackUnsavedWork(
    "settings-delete-account",
    Boolean(currentPassword || confirmation || acknowledged),
  );
  useTrackActiveOperation("settings-delete-account-submit", submitting);

  const canSubmit =
    acknowledged &&
    confirmation === ACCOUNT_DELETE_CONFIRMATION &&
    currentPassword.length > 0 &&
    !submitting;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setError(null);
    if (!acknowledged || confirmation !== ACCOUNT_DELETE_CONFIRMATION) {
      setError(`Confirm you understand and type ${ACCOUNT_DELETE_CONFIRMATION} to continue.`);
      return;
    }

    const capturedGen = sessionGeneration;
    submittingRef.current = true;
    setSubmitting(true);
    const res = await authApi.deleteAccount({
      currentPassword,
      confirmation: ACCOUNT_DELETE_CONFIRMATION,
    });
    submittingRef.current = false;
    if (!isCurrentSession(capturedGen)) return;
    setSubmitting(false);

    if (res.status === 401) {
      void queryClient.cancelQueries();
      queryClient.clear();
      clearAccount();
      navigate("/sign-in", { replace: true, bypassDirty: true });
      return;
    }
    if (!res.ok) {
      setError(res.message ?? "Unable to delete account right now.");
      return;
    }

    void queryClient.cancelQueries();
    queryClient.clear();
    clearAccount({ broadcast: "account-deleted" });
    navigate("/account-deleted", { replace: true, bypassDirty: true });
  };

  return (
    <section
      aria-labelledby="delete-heading"
      className="mx-auto max-w-2xl rounded-2xl border-2 border-danger-border bg-surface p-5 shadow-[3px_3px_0_0_rgba(166,27,27,0.1)] sm:p-6"
    >
      <h1
        id="delete-heading"
        className="font-display text-2xl font-bold tracking-tight text-danger"
      >
        Delete account permanently
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
        This action is permanent and cannot be undone. Your account credentials, sessions, saved
        links, personal notes, categories, tags, extracted webpage text, AI enrichments, reminders,
        notifications, verification records, and preferences will be permanently deleted
        immediately.
      </p>

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-6 space-y-4">
        {error ? (
          <Alert tone="error">
            <p>{error}</p>
          </Alert>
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

        <FormField
          id="delete-confirm-text"
          label={`Type ${ACCOUNT_DELETE_CONFIRMATION} to confirm`}
          required
        >
          {(ariaProps) => (
            <TextInput
              {...ariaProps}
              type="text"
              autoComplete="off"
              disabled={submitting}
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
            />
          )}
        </FormField>

        <label className="flex items-start gap-2.5 text-sm text-ink-secondary">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
            disabled={submitting}
            className="mt-0.5 h-4 w-4 rounded border-border-strong accent-danger"
          />
          <span>I understand that deleting my account is permanent and cannot be undone.</span>
        </label>

        <div className="flex flex-wrap gap-3 pt-2">
          <Button type="submit" variant="danger" disabled={!canSubmit} loading={submitting}>
            {submitting ? "Deleting account..." : "Permanently delete account"}
          </Button>
          <Link to="/settings" className={buttonClassName({ variant: "secondary" })}>
            Cancel
          </Link>
        </div>
      </form>
    </section>
  );
}
