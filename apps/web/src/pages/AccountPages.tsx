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
import { describeSessionDevice, formatTimezoneLabel } from "../lib/account-utils.js";
import { invalidateDashboard } from "../lib/dashboard-invalidation.js";
import { queryKeys } from "../lib/query-keys.js";
import { useRouter } from "../router-hooks.js";

const CARD_CLASS =
  "rounded-2xl border border-ink/20 bg-surface p-5 shadow-[3px_3px_0_0_rgba(33,25,21,0.07)] sm:p-6";

function formatUtcTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function ProfileSettingsSection() {
  const { account, setAccount, clearAccount, sessionGeneration, isCurrentSession } = useAuth();
  const { navigate } = useRouter();
  const queryClient = useQueryClient();
  const timezones = useMemo(() => getAvailableTimezones(), []);
  const timezoneLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const tz of timezones) {
      map.set(tz, formatTimezoneLabel(tz));
    }
    return map;
  }, [timezones]);

  const [name, setName] = useState(account?.user.name ?? "");
  const [timezone, setTimezone] = useState(account?.preferences.timezone ?? "UTC");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);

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
      setError("Please select a valid timezone.");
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

    const previousTimezone = account.preferences.timezone;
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
    <section id="profile" aria-labelledby="profile-heading" className={`${CARD_CLASS} scroll-mt-6`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2
            id="profile-heading"
            tabIndex={-1}
            className="text-base font-semibold text-ink focus:outline-none"
          >
            Profile
          </h2>
          <p className="mt-1 text-sm text-ink-secondary">
            Manage your display name and preferred timezone. Your email address cannot be changed.
          </p>
        </div>
        <Badge tone={account.user.emailVerified ? "success" : "warning"}>
          {account.user.emailVerified ? "Email verified" : "Verification pending"}
        </Badge>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-5 space-y-4">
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

        <FormField id="profile-email" label="Email address" hint="Read-only account email address.">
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
          label="Timezone"
          labelExtra={
            detectedBrowserTz && detectedBrowserTz !== timezone ? (
              <button
                type="button"
                onClick={() => setTimezone(detectedBrowserTz)}
                className="cursor-pointer text-xs font-medium text-accent underline underline-offset-2 hover:text-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                Use browser timezone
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
              {!timezones.includes(timezone) ? (
                <option value={timezone}>{formatTimezoneLabel(timezone)}</option>
              ) : null}
              {timezones.map((tz) => (
                <option key={tz} value={tz}>
                  {timezoneLabels.get(tz) ?? tz}
                </option>
              ))}
            </Select>
          )}
        </FormField>

        <div className="pt-1">
          <Button type="submit" variant="primary" loading={saving}>
            {saving ? "Saving..." : "Save changes"}
          </Button>
        </div>
      </form>
    </section>
  );
}

function SecuritySettingsSection({
  passwordExpanded,
  onTogglePassword,
  sessionsExpanded,
  onToggleSessions,
}: {
  passwordExpanded: boolean;
  onTogglePassword: () => void;
  sessionsExpanded: boolean;
  onToggleSessions: () => void;
}) {
  const { clearAccount, sessionGeneration, isCurrentSession } = useAuth();
  const { navigate } = useRouter();
  const queryClient = useQueryClient();

  // Password form state lives outside the disclosure panel so collapsing keeps entered inputs.
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwSubmitting, setPwSubmitting] = useState(false);
  const [pwNotice, setPwNotice] = useState<string | null>(null);
  const [pwError, setPwError] = useState<string | null>(null);
  const pwSubmittingRef = useRef(false);

  // Active sessions load lazily on first expand and refresh on every reopen.
  // Monotonic request IDs + AbortController prevent older async responses from
  // overwriting newer results after reopen, password change, or revocation.
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionsNotice, setSessionsNotice] = useState<string | null>(null);

  const sessionsRequestSeqRef = useRef(0);
  const sessionsAbortRef = useRef<AbortController | null>(null);
  const sessionActionInFlightRef = useRef(false);
  const sessionsExpandedRef = useRef(sessionsExpanded);

  useEffect(() => {
    sessionsExpandedRef.current = sessionsExpanded;
  }, [sessionsExpanded]);

  const invalidateSessionsRequests = useCallback(() => {
    sessionsRequestSeqRef.current += 1;
    sessionsAbortRef.current?.abort();
    sessionsAbortRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      invalidateSessionsRequests();
    };
  }, [invalidateSessionsRequests]);

  const expireSession = useCallback(() => {
    invalidateSessionsRequests();
    void queryClient.cancelQueries();
    queryClient.clear();
    clearAccount({ broadcast: "session-revoked" });
    navigate("/sign-in", { replace: true, bypassDirty: true });
  }, [clearAccount, invalidateSessionsRequests, navigate, queryClient]);

  const loadSessions = useCallback(async () => {
    invalidateSessionsRequests();
    const requestSeq = sessionsRequestSeqRef.current;
    const capturedGen = sessionGeneration;
    const controller = new AbortController();
    sessionsAbortRef.current = controller;

    setSessionsLoading(true);
    setSessionsError(null);

    const res = await authApi.listSessions(controller.signal);
    if (
      requestSeq !== sessionsRequestSeqRef.current ||
      controller.signal.aborted ||
      res.aborted ||
      !isCurrentSession(capturedGen)
    ) {
      return;
    }
    if (sessionsAbortRef.current === controller) {
      sessionsAbortRef.current = null;
    }
    setSessionsLoading(false);
    if (res.status === 401) {
      expireSession();
      return;
    }
    if (!res.ok || !res.data) {
      setSessionsError(res.message ?? "Unable to load active sessions.");
      return;
    }
    setSessions(res.data.sessions);
  }, [expireSession, invalidateSessionsRequests, isCurrentSession, sessionGeneration]);

  useEffect(() => {
    if (!sessionsExpanded) {
      invalidateSessionsRequests();
      return;
    }
    let active = true;
    invalidateSessionsRequests();
    const requestSeq = sessionsRequestSeqRef.current;
    const capturedGen = sessionGeneration;
    const controller = new AbortController();
    sessionsAbortRef.current = controller;

    void (async () => {
      setSessionsLoading(true);
      setSessionsError(null);
      const res = await authApi.listSessions(controller.signal);
      if (
        !active ||
        requestSeq !== sessionsRequestSeqRef.current ||
        controller.signal.aborted ||
        res.aborted ||
        !isCurrentSession(capturedGen)
      ) {
        return;
      }
      if (sessionsAbortRef.current === controller) {
        sessionsAbortRef.current = null;
      }
      setSessionsLoading(false);
      if (res.status === 401) {
        expireSession();
        return;
      }
      if (!res.ok || !res.data) {
        setSessionsError(res.message ?? "Unable to load active sessions.");
        return;
      }
      setSessions(res.data.sessions);
    })();
    return () => {
      active = false;
      invalidateSessionsRequests();
    };
  }, [
    expireSession,
    invalidateSessionsRequests,
    isCurrentSession,
    sessionGeneration,
    sessionsExpanded,
  ]);

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (pwSubmittingRef.current || sessionActionInFlightRef.current) return;
    setPwNotice(null);
    setPwError(null);

    if (!currentPassword) {
      setPwError("Please enter your current password.");
      return;
    }
    const pwRes = validatePasswordPolicy(newPassword);
    if (!pwRes.valid) {
      setPwError(pwRes.error);
      return;
    }

    const capturedGen = sessionGeneration;
    pwSubmittingRef.current = true;
    setPwSubmitting(true);
    let res;
    try {
      res = await authApi.changePassword({ currentPassword, newPassword });
    } finally {
      pwSubmittingRef.current = false;
    }
    if (!isCurrentSession(capturedGen)) return;
    setPwSubmitting(false);

    if (res.status === 401) {
      expireSession();
      return;
    }
    if (!res.ok) {
      setPwError(res.message ?? "Unable to change your password.");
      return;
    }

    // Invalidate any pre-change session list request immediately so it cannot
    // restore revoked sessions after the password change commits.
    invalidateSessionsRequests();
    setSessionsLoading(false);
    setSessionsError(null);
    setSessionsNotice(null);
    setSessions([]);
    setCurrentPassword("");
    setNewPassword("");
    setPwNotice("Password changed successfully. All other active sessions have been signed out.");
    if (sessionsExpandedRef.current) {
      await loadSessions();
    }
  };

  const handleRevoke = async (session: SessionListItem) => {
    if (sessionActionInFlightRef.current || pwSubmittingRef.current || busyId !== null) return;
    const capturedGen = sessionGeneration;
    invalidateSessionsRequests();
    setSessionsLoading(false);
    sessionActionInFlightRef.current = true;
    setBusyId(session.id);
    setSessionsError(null);
    setSessionsNotice(null);

    let res;
    try {
      res = await authApi.revokeSession(session.id);
    } catch {
      if (isCurrentSession(capturedGen)) {
        setBusyId(null);
        setSessionsError("Unable to revoke session.");
      }
      sessionActionInFlightRef.current = false;
      return;
    }
    if (!isCurrentSession(capturedGen)) {
      sessionActionInFlightRef.current = false;
      return;
    }

    if (res.status === 401) {
      sessionActionInFlightRef.current = false;
      setBusyId(null);
      expireSession();
      return;
    }
    if (!res.ok) {
      sessionActionInFlightRef.current = false;
      setBusyId(null);
      setSessionsError(res.message ?? "Unable to revoke session.");
      return;
    }
    if (session.isCurrent) {
      sessionActionInFlightRef.current = false;
      setBusyId(null);
      expireSession();
      return;
    }

    invalidateSessionsRequests();
    setSessions((prev) => prev.filter((item) => item.id !== session.id));
    setSessionsNotice("Session revoked.");
    const refreshPromise = sessionsExpandedRef.current ? loadSessions() : Promise.resolve();
    sessionActionInFlightRef.current = false;
    setBusyId(null);
    await refreshPromise;
  };

  const handleRevokeOthers = async () => {
    if (sessionActionInFlightRef.current || pwSubmittingRef.current || busyId !== null) return;
    const capturedGen = sessionGeneration;
    invalidateSessionsRequests();
    setSessionsLoading(false);
    sessionActionInFlightRef.current = true;
    setBusyId("others");
    setSessionsError(null);
    setSessionsNotice(null);

    let res;
    try {
      res = await authApi.revokeOtherSessions();
    } catch {
      if (isCurrentSession(capturedGen)) {
        setBusyId(null);
        setSessionsError("Unable to revoke other sessions.");
      }
      sessionActionInFlightRef.current = false;
      return;
    }
    if (!isCurrentSession(capturedGen)) {
      sessionActionInFlightRef.current = false;
      return;
    }

    if (res.status === 401) {
      sessionActionInFlightRef.current = false;
      setBusyId(null);
      expireSession();
      return;
    }
    if (!res.ok || !res.data) {
      sessionActionInFlightRef.current = false;
      setBusyId(null);
      setSessionsError(res.message ?? "Unable to revoke other sessions.");
      return;
    }

    invalidateSessionsRequests();
    setSessions((prev) => prev.filter((item) => item.isCurrent));
    setSessionsNotice(`Signed out ${res.data.revokedCount} other session(s).`);
    const refreshPromise = sessionsExpandedRef.current ? loadSessions() : Promise.resolve();
    sessionActionInFlightRef.current = false;
    setBusyId(null);
    await refreshPromise;
  };

  const otherCount = sessions.filter((s) => !s.isCurrent).length;
  const isSessionsLoading = sessionsExpanded && sessionsLoading;

  return (
    <section id="security" aria-labelledby="security-heading" className={`${CARD_CLASS} space-y-5`}>
      <div>
        <h2 id="security-heading" className="text-base font-semibold text-ink">
          Security
        </h2>
        <p className="mt-1 text-sm text-ink-secondary">
          Update your password and review devices signed in to your account.
        </p>
      </div>

      {/* Change password (collapsed by default) */}
      <div id="password" className="scroll-mt-6 border-t border-border pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h3
              id="change-pw-heading"
              tabIndex={-1}
              className="text-sm font-semibold text-ink focus:outline-none"
            >
              Change password
            </h3>
            <p className="mt-0.5 text-xs text-ink-secondary">
              Updating your password signs out all other active sessions.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-expanded={passwordExpanded}
            aria-controls="change-password-panel"
            onClick={onTogglePassword}
          >
            {passwordExpanded ? "Hide form" : "Change password"}
          </Button>
        </div>

        <div id="change-password-panel" hidden={!passwordExpanded} className="mt-4">
          <form onSubmit={(e) => void handlePasswordSubmit(e)} noValidate className="space-y-4">
            {pwError ? (
              <Alert tone="error">
                <p>{pwError}</p>
              </Alert>
            ) : null}
            {pwNotice ? (
              <Alert tone="success">
                <p>{pwNotice}</p>
              </Alert>
            ) : null}

            <PasswordField
              id="change-current-pw"
              name="currentPassword"
              label="Current password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={setCurrentPassword}
              disabled={pwSubmitting}
            />

            <PasswordField
              id="change-new-pw"
              name="newPassword"
              label="New password"
              autoComplete="new-password"
              minLength={MIN_PASSWORD_LENGTH}
              value={newPassword}
              onChange={setNewPassword}
              disabled={pwSubmitting}
              hint={`Use at least ${MIN_PASSWORD_LENGTH} characters. Longer passwords are recommended.`}
            />

            <div className="pt-1">
              <Button
                type="submit"
                variant="primary"
                loading={pwSubmitting}
                disabled={busyId !== null}
              >
                {pwSubmitting ? "Updating..." : "Update password"}
              </Button>
            </div>
          </form>
        </div>
      </div>

      {/* Active sessions (compact, collapsed & lazy-loaded by default) */}
      <div id="sessions" className="scroll-mt-6 border-t border-border pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h3
              id="sessions-heading"
              tabIndex={-1}
              className="text-sm font-semibold text-ink focus:outline-none"
            >
              Active sessions
            </h3>
            <p className="mt-0.5 text-xs text-ink-secondary">
              Review devices signed in to your account and revoke access immediately.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-expanded={sessionsExpanded}
            aria-controls="active-sessions-panel"
            onClick={onToggleSessions}
          >
            {sessionsExpanded ? "Hide sessions" : "Manage sessions"}
          </Button>
        </div>

        <div id="active-sessions-panel" hidden={!sessionsExpanded} className="mt-4 space-y-4">
          {otherCount > 0 ? (
            <div className="flex justify-end">
              <Button
                variant="secondary"
                size="sm"
                loading={busyId === "others"}
                disabled={busyId !== null || pwSubmitting || isSessionsLoading}
                onClick={() => void handleRevokeOthers()}
              >
                {busyId === "others" ? "Revoking..." : "Sign out other sessions"}
              </Button>
            </div>
          ) : null}

          {sessionsError ? (
            <Alert tone="error">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p>{sessionsError}</p>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={isSessionsLoading || busyId !== null}
                  onClick={() => void loadSessions()}
                >
                  Retry
                </Button>
              </div>
            </Alert>
          ) : null}
          {sessionsNotice ? (
            <Alert tone="success">
              <p>{sessionsNotice}</p>
            </Alert>
          ) : null}

          {isSessionsLoading ? (
            <p className="text-sm text-ink-muted">Loading active sessions...</p>
          ) : sessionsError && sessions.length === 0 ? null : sessions.length === 0 ? (
            <p className="text-sm text-ink-muted">No active sessions found.</p>
          ) : (
            <ul className="divide-y divide-border rounded-xl border border-border bg-surface-subtle/40 px-4">
              {sessions.map((session) => (
                <li
                  key={session.id}
                  className="flex flex-wrap items-start justify-between gap-3 py-3.5"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-ink">
                        {describeSessionDevice(session.userAgent)}
                      </span>
                      {session.isCurrent ? <Badge tone="success">Current device</Badge> : null}
                    </div>
                    <p className="text-xs text-ink-muted">
                      Signed in {formatUtcTimestamp(session.createdAt)} · Expires{" "}
                      {formatUtcTimestamp(session.expiresAt)}
                    </p>
                  </div>

                  <Button
                    variant="secondary"
                    size="sm"
                    loading={busyId === session.id}
                    disabled={busyId !== null || pwSubmitting || isSessionsLoading}
                    onClick={() => void handleRevoke(session)}
                  >
                    {busyId === session.id
                      ? "Revoking..."
                      : session.isCurrent
                        ? "Sign out"
                        : "Revoke"}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

export function AccountSettingsPage() {
  const { account } = useAuth();
  const { location } = useRouter();
  const hash = location.hash;

  const [passwordExpanded, setPasswordExpanded] = useState(hash === "#password");
  const [sessionsExpanded, setSessionsExpanded] = useState(hash === "#sessions");
  const [lastHandledHash, setLastHandledHash] = useState(hash);

  // Sync expansion immediately when navigating to a settings fragment without collapsing
  // any section the user already opened (preserving entered password values).
  if (hash !== lastHandledHash) {
    setLastHandledHash(hash);
    if (hash === "#password" && !passwordExpanded) {
      setPasswordExpanded(true);
    }
    if (hash === "#sessions" && !sessionsExpanded) {
      setSessionsExpanded(true);
    }
  }

  // Smoothly scroll and move focus to the targeted section heading on direct fragment links.
  useEffect(() => {
    const headingId =
      hash === "#profile"
        ? "profile-heading"
        : hash === "#password"
          ? "change-pw-heading"
          : hash === "#sessions"
            ? "sessions-heading"
            : null;
    if (!headingId) return;

    const timer = window.setTimeout(() => {
      const target = document.getElementById(headingId);
      if (!(target instanceof HTMLElement)) return;
      const prefersReducedMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({
        behavior: prefersReducedMotion ? "auto" : "smooth",
        block: "start",
      });
      target.focus({ preventScroll: true });
    }, 0);

    return () => window.clearTimeout(timer);
  }, [hash]);

  if (!account) return null;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <header>
        <h1
          id="account-settings-heading"
          className="font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl"
        >
          Account Settings
        </h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Manage your profile, security, preferences, and account.
        </p>
      </header>

      <ProfileSettingsSection />

      <SecuritySettingsSection
        passwordExpanded={passwordExpanded}
        onTogglePassword={() => setPasswordExpanded((prev) => !prev)}
        sessionsExpanded={sessionsExpanded}
        onToggleSessions={() => setSessionsExpanded((prev) => !prev)}
      />

      <NotificationPreferencesCard />
      <AiPreferencesCard />
      <PwaInstallSettingsCard />

      <section
        id="browser-extension"
        aria-labelledby="browser-extension-heading"
        className={CARD_CLASS}
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="browser-extension-heading" className="text-base font-semibold text-ink">
              Browser extension
            </h2>
            <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
              Save webpages and links from Chrome, Edge, or Brave using SaveDue&rsquo;s lightweight
              Manifest V3 extension.
            </p>
          </div>
          <Link to="/extension" className={buttonClassName({ variant: "secondary", size: "sm" })}>
            Setup guide
          </Link>
        </div>
      </section>

      <section
        id="delete-account"
        aria-labelledby="delete-account-section-heading"
        className="rounded-2xl border-2 border-danger-border bg-surface p-5 shadow-[3px_3px_0_0_rgba(166,27,27,0.08)] sm:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="delete-account-section-heading" className="text-base font-semibold text-danger">
              Delete account
            </h2>
            <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
              Permanently delete your account, saved links, notes, reminders, and preferences. This
              action cannot be undone.
            </p>
          </div>
          <Link
            to="/settings/delete-account"
            className={buttonClassName({ variant: "danger-outline" })}
          >
            Delete account
          </Link>
        </div>
      </section>
    </div>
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
