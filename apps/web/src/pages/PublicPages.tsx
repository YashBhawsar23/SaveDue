import {
  MIN_PASSWORD_LENGTH,
  isValidEmailFormat,
  sanitizeReturnPath,
  validateDisplayName,
  validatePasswordPolicy,
} from "@saved-resources/shared/auth-validation";
import { APP_DISPLAY_NAME } from "@saved-resources/shared/constants";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { authApi } from "../api.js";
import { useAuth } from "../auth-hooks.js";
import {
  HomeIconBell,
  HomeIconCheck,
  HomeIconLink,
  HomeIconShield,
  HomeIconSparkles,
  SparkAccent,
} from "../components/home/HomeIcons.js";
import { PasswordField } from "../components/PasswordField.js";
import { Alert } from "../components/ui/Alert.js";
import { Button } from "../components/ui/Button.js";
import { buttonClassName } from "../components/ui/button-styles.js";
import { FormField, TextInput } from "../components/ui/Field.js";
import { Link } from "../router.js";
import { useRouter } from "../router-hooks.js";
import {
  beginActiveOperation,
  useTrackActiveOperation,
  useTrackUnsavedWork,
} from "../lib/pwa-update-safety.js";

const CARD_CLASS = "sd-auth-card mx-auto w-full max-w-md p-6 sm:p-8";
const LINK_CLASS =
  "font-semibold text-[#2441d5] underline decoration-[#ffd641] decoration-2 underline-offset-4 hover:text-[#1c34ae] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2441d5]";
const AUTH_HEADING_CLASS =
  "sd-font-display text-2xl leading-[1.1] font-extrabold tracking-tight text-[#211915] sm:text-3xl";
const AUTH_ICON_BADGE_CLASS =
  "mb-4 inline-flex h-11 w-11 items-center justify-center rounded-2xl border-2 border-[#211915] bg-[#ffd641] text-[#211915] shadow-[3px_3px_0_0_#211915]";

function AuthSplitShell({
  headingId,
  eyebrow,
  panelTitle,
  panelBody,
  children,
}: {
  headingId: string;
  eyebrow: string;
  panelTitle: string;
  panelBody: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={headingId}
      className="sd-auth-card mx-auto grid w-full max-w-4xl overflow-hidden md:grid-cols-12"
    >
      <div className="relative flex flex-col justify-between gap-6 border-b-2 border-[#211915] bg-[#ffd641] p-6 sm:p-7 md:col-span-5 md:border-r-2 md:border-b-0 md:p-8">
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border-2 border-[#211915] bg-white px-3 py-1 text-xs font-bold text-[#211915]">
              <HomeIconSparkles className="h-3.5 w-3.5 shrink-0" />
              {eyebrow}
            </span>
            <SparkAccent className="hidden h-7 w-7 shrink-0 md:block" color="#211915" />
          </div>

          {/* Pure CSS illustrative bookmark stack (zero external requests, strict CSP) */}
          <div aria-hidden="true" className="hidden space-y-2.5 pt-2 md:block">
            <div className="flex -rotate-1 items-center gap-3 rounded-xl border-2 border-[#211915] bg-white px-3.5 py-2.5 shadow-[3px_3px_0_0_#211915]">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#e7ecff] text-[#1a2f9e]">
                <HomeIconLink className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <p className="truncate text-xs font-bold text-[#211915]">Design systems guide</p>
                <p className="truncate text-[11px] font-medium text-[#524640]">blog.example.com</p>
              </div>
            </div>
            <div className="ml-4 flex rotate-1 items-center gap-3 rounded-xl border-2 border-[#211915] bg-[#efe8fb] px-3.5 py-2.5 shadow-[3px_3px_0_0_#211915]">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-[#4b2b8a]">
                <HomeIconBell className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <p className="truncate text-xs font-bold text-[#211915]">Frontend opening</p>
                <p className="truncate text-[11px] font-medium text-[#4b2b8a]">Revisit Friday</p>
              </div>
            </div>
          </div>

          <div className="space-y-2 md:pt-2">
            <p className="sd-font-display text-2xl leading-[1.08] font-extrabold tracking-tight text-[#211915] sm:text-3xl">
              {panelTitle}
            </p>
            <p className="text-sm leading-relaxed font-medium text-[#211915]">{panelBody}</p>
          </div>
        </div>

        <ul className="hidden space-y-2.5 border-t-2 border-[#211915]/20 pt-5 text-xs font-bold text-[#211915] md:block">
          <li className="flex items-center gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-[1.5px] border-[#211915] bg-white">
              <HomeIconShield className="h-3.5 w-3.5" />
            </span>
            <span>Private by default</span>
          </li>
          <li className="flex items-center gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-[1.5px] border-[#211915] bg-white">
              <HomeIconBell className="h-3.5 w-3.5" />
            </span>
            <span>Personal notes &amp; revisit reminders</span>
          </li>
          <li className="flex items-center gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-[1.5px] border-[#211915] bg-white">
              <HomeIconCheck className="h-3.5 w-3.5" />
            </span>
            <span>No ads or third-party trackers</span>
          </li>
        </ul>
      </div>

      <div className="flex flex-col justify-center bg-white p-6 sm:p-8 md:col-span-7 lg:p-10">
        {children}
      </div>
    </section>
  );
}

export function RegisterPage() {
  const { navigate } = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useTrackUnsavedWork("auth-register", Boolean(name || email || password));
  useTrackActiveOperation("auth-register-submit", submitting);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const nameRes = validateDisplayName(name);
    if (!nameRes.valid) {
      setError(nameRes.error);
      return;
    }
    if (!isValidEmailFormat(email)) {
      setError("Please enter a valid email address.");
      return;
    }
    const pwRes = validatePasswordPolicy(password);
    if (!pwRes.valid) {
      setError(pwRes.error);
      return;
    }

    setSubmitting(true);
    const res = await authApi.register({ name: nameRes.value, email: email.trim(), password });
    setSubmitting(false);

    if (!res.ok) {
      setError(res.message ?? "Unable to create account right now.");
      return;
    }

    navigate("/verify-email-pending", { replace: true });
  };

  return (
    <AuthSplitShell
      headingId="register-heading"
      eyebrow="Your internet, organised"
      panelTitle="Save your curiosity."
      panelBody="A home for the links, ideas and opportunities you don't want to lose."
    >
      <h1 id="register-heading" className={AUTH_HEADING_CLASS}>
        Create your account
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
        We will send a verification link before activating access to your account.
      </p>

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-6 space-y-4">
        {error ? (
          <Alert tone="error">
            <p>{error}</p>
          </Alert>
        ) : null}

        <FormField id="register-name" label="Display name" required>
          {(ariaProps) => (
            <TextInput
              {...ariaProps}
              name="name"
              type="text"
              autoComplete="name"
              required
              disabled={submitting}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </FormField>

        <FormField id="register-email" label="Email address" required>
          {(ariaProps) => (
            <TextInput
              {...ariaProps}
              name="email"
              type="email"
              autoComplete="email"
              required
              disabled={submitting}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}
        </FormField>

        <PasswordField
          id="register-password"
          name="password"
          label="Password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          value={password}
          onChange={setPassword}
          disabled={submitting}
          hint={`Use at least ${MIN_PASSWORD_LENGTH} characters. Longer passwords are recommended.`}
        />

        <Button
          type="submit"
          variant="primary"
          fullWidth
          loading={submitting}
          className="sd-auth-submit mt-2"
        >
          {submitting ? "Creating account..." : "Create account"}
        </Button>
      </form>

      <p className="mt-6 text-center text-sm text-ink-secondary">
        Already have an account?{" "}
        <Link to="/sign-in" className={LINK_CLASS}>
          Sign in
        </Link>
      </p>
    </AuthSplitShell>
  );
}

export function SignInPage() {
  const { refresh, signOut, signOutWarning, clearSignOutWarning, error: authError } = useAuth();
  const { location, navigate } = useRouter();
  const params = new URLSearchParams(location.search);
  const returnTo = sanitizeReturnPath(params.get("returnTo"), "/app/dashboard");
  const resetSuccess = params.get("reset") === "success";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [retryingSignOut, setRetryingSignOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsVerification, setNeedsVerification] = useState(false);
  useTrackUnsavedWork("auth-signin", Boolean(email || password));
  useTrackActiveOperation("auth-signin-submit", submitting || retryingSignOut);

  const handleRetrySignOut = async () => {
    setRetryingSignOut(true);
    const result = await signOut();
    setRetryingSignOut(false);
    if (result.outcome !== "failed" && result.outcome !== "stale") {
      clearSignOutWarning();
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNeedsVerification(false);

    if (!isValidEmailFormat(email) || password.length === 0) {
      setError("Please enter your email address and password.");
      return;
    }

    const releaseSignIn = beginActiveOperation("auth-signin-submit");
    setSubmitting(true);
    try {
      const res = await authApi.signIn({ email: email.trim(), password });

      if (!res.ok) {
        if (res.status === 403 || res.errorCode === "EMAIL_NOT_VERIFIED") {
          setNeedsVerification(true);
          setError("Please verify your email address before signing in.");
        } else if (res.status === 429) {
          setError(res.message ?? "Too many sign-in attempts. Please wait and try again.");
        } else {
          setError("Invalid email address or password.");
        }
        return;
      }

      const me = await refresh({ mode: "establish", broadcastOnSignIn: true });
      if (!me) {
        setError("Your session could not be established. Please try again.");
        return;
      }
      navigate(returnTo, { replace: true });
    } finally {
      setSubmitting(false);
      releaseSignIn();
    }
  };

  return (
    <AuthSplitShell
      headingId="signin-heading"
      eyebrow="Welcome back"
      panelTitle="Pick up where you left off."
      panelBody="Your saved links, personal notes and revisit reminders are waiting right where you left them."
    >
      <h1 id="signin-heading" className={AUTH_HEADING_CLASS}>
        Sign in
      </h1>
      <p className="mt-2 text-sm text-ink-secondary">Access your {APP_DISPLAY_NAME} library.</p>

      {resetSuccess ? (
        <Alert tone="success" className="mt-4">
          <p>Your password has been updated. Please sign in with your new password.</p>
        </Alert>
      ) : null}

      {signOutWarning ? (
        <Alert tone="warning" className="mt-4" title="Sign-out not confirmed">
          <p>{signOutWarning}</p>
          <div className="mt-2.5">
            <Button
              variant="secondary"
              size="sm"
              loading={retryingSignOut}
              onClick={() => void handleRetrySignOut()}
            >
              {retryingSignOut ? "Retrying..." : "Retry sign-out"}
            </Button>
          </div>
        </Alert>
      ) : null}

      {authError && !signOutWarning ? (
        <Alert tone="warning" className="mt-4">
          <p>{authError}</p>
        </Alert>
      ) : null}

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-6 space-y-4">
        {error ? (
          <Alert tone="error">
            <p>{error}</p>
            {needsVerification ? (
              <p className="mt-1">
                <Link to="/verify-email-pending" className="font-semibold underline">
                  Resend verification email
                </Link>
              </p>
            ) : null}
          </Alert>
        ) : null}

        <FormField id="signin-email" label="Email address" required>
          {(ariaProps) => (
            <TextInput
              {...ariaProps}
              name="email"
              type="email"
              autoComplete="email"
              required
              disabled={submitting}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}
        </FormField>

        <PasswordField
          id="signin-password"
          name="password"
          label="Password"
          autoComplete="current-password"
          value={password}
          onChange={setPassword}
          disabled={submitting}
        />

        <div className="text-right text-sm">
          <Link to="/forgot-password" className={LINK_CLASS}>
            Forgot password?
          </Link>
        </div>

        <Button
          type="submit"
          variant="primary"
          fullWidth
          loading={submitting}
          className="sd-auth-submit"
        >
          {submitting ? "Signing in..." : "Sign in"}
        </Button>
      </form>

      <p className="mt-6 text-center text-sm text-ink-secondary">
        Need an account?{" "}
        <Link to="/register" className={LINK_CLASS}>
          Create account
        </Link>
      </p>
    </AuthSplitShell>
  );
}

export function VerifyEmailPendingPage() {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useTrackUnsavedWork("auth-verify-pending", Boolean(email));
  useTrackActiveOperation("auth-verify-pending-submit", submitting);

  const handleResend = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setError(null);
    if (!isValidEmailFormat(email)) {
      setError("Please enter a valid email address.");
      return;
    }
    setSubmitting(true);
    const res = await authApi.resendVerification(email.trim());
    setSubmitting(false);
    if (!res.ok) {
      setError(res.message ?? "Unable to process your request right now.");
      return;
    }
    setNotice(
      "If this email belongs to an unverified account, a new verification link has been sent.",
    );
  };

  return (
    <section aria-labelledby="verify-pending-heading" className={CARD_CLASS}>
      <span className={AUTH_ICON_BADGE_CLASS} aria-hidden="true">
        <HomeIconBell className="h-5 w-5" />
      </span>
      <h1 id="verify-pending-heading" className={AUTH_HEADING_CLASS}>
        Check your inbox
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
        Check your inbox for a verification link to activate your account before signing in.
      </p>
      <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
        Can&apos;t find the email? Check your spam or junk folder, or request a new verification
        link below.
      </p>

      <form
        onSubmit={(e) => void handleResend(e)}
        noValidate
        className="mt-6 space-y-4 border-t-2 border-[#211915]/10 pt-5"
      >
        <p className="text-sm font-semibold text-ink">Need another verification link?</p>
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

        <FormField id="resend-email" label="Email address" required>
          {(ariaProps) => (
            <TextInput
              {...ariaProps}
              type="email"
              autoComplete="email"
              required
              disabled={submitting}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}
        </FormField>

        <Button
          type="submit"
          variant="primary"
          fullWidth
          loading={submitting}
          className="sd-auth-submit"
        >
          {submitting ? "Sending..." : "Resend verification email"}
        </Button>
      </form>

      <p className="mt-5 text-center text-sm text-ink-secondary">
        <Link to="/sign-in" className={LINK_CLASS}>
          Return to sign in
        </Link>
      </p>
    </section>
  );
}

export function VerifyEmailResultPage() {
  const { location } = useRouter();
  const params = new URLSearchParams(location.search);
  const errorParam = params.get("error");
  const isVerified = params.get("verified") === "true" && !errorParam;

  return (
    <section aria-labelledby="verify-result-heading" className={CARD_CLASS}>
      <span
        className={`mb-4 inline-flex h-11 w-11 items-center justify-center rounded-2xl border-2 border-[#211915] shadow-[3px_3px_0_0_#211915] ${
          isVerified ? "bg-[#e2f3ea] text-[#14532d]" : "bg-[#ffd641] text-[#211915]"
        }`}
        aria-hidden="true"
      >
        {isVerified ? (
          <HomeIconCheck className="h-5 w-5" />
        ) : (
          <HomeIconShield className="h-5 w-5" />
        )}
      </span>
      <h1 id="verify-result-heading" className={AUTH_HEADING_CLASS}>
        {isVerified ? "Email verified" : "Verification could not be completed"}
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
        {isVerified
          ? "Your email address has been verified. You can now sign in to your account."
          : "This verification link is invalid or has expired. You can request a fresh verification link below."}
      </p>
      <div className="mt-6">
        <Link
          to={isVerified ? "/sign-in" : "/verify-email-pending"}
          className={buttonClassName({
            variant: "primary",
            fullWidth: true,
            className: "sd-auth-submit",
          })}
        >
          {isVerified ? "Sign in" : "Request a new verification link"}
        </Link>
      </div>
    </section>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useTrackUnsavedWork("auth-forgot-password", Boolean(email));
  useTrackActiveOperation("auth-forgot-password-submit", submitting);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setError(null);
    if (!isValidEmailFormat(email)) {
      setError("Please enter a valid email address.");
      return;
    }
    setSubmitting(true);
    const res = await authApi.requestPasswordReset(email.trim());
    setSubmitting(false);
    if (!res.ok) {
      setError(res.message ?? "Unable to process your request right now.");
      return;
    }
    setNotice("If this email exists in our system, check your email for the reset link.");
  };

  return (
    <section aria-labelledby="forgot-heading" className={CARD_CLASS}>
      <span className={AUTH_ICON_BADGE_CLASS} aria-hidden="true">
        <HomeIconShield className="h-5 w-5" />
      </span>
      <h1 id="forgot-heading" className={AUTH_HEADING_CLASS}>
        Reset your password
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
        Enter your email address and we will send a time-limited reset link if an account exists.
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

        <FormField id="forgot-email" label="Email address" required>
          {(ariaProps) => (
            <TextInput
              {...ariaProps}
              type="email"
              autoComplete="email"
              required
              disabled={submitting}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}
        </FormField>

        <Button
          type="submit"
          variant="primary"
          fullWidth
          loading={submitting}
          className="sd-auth-submit"
        >
          {submitting ? "Sending..." : "Send reset link"}
        </Button>
      </form>

      <p className="mt-5 text-center text-sm text-ink-secondary">
        <Link to="/sign-in" className={LINK_CLASS}>
          Back to sign in
        </Link>
      </p>
    </section>
  );
}

export function ResetPasswordPage() {
  const { location, navigate } = useRouter();
  const initialParams = new URLSearchParams(location.search);
  const [token, setToken] = useState<string>(() => initialParams.get("token") ?? "");
  const [newPassword, setNewPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    initialParams.get("error") ? "This reset link is invalid or has expired." : null,
  );
  useTrackUnsavedWork("auth-reset-password", Boolean(newPassword));
  useTrackActiveOperation("auth-reset-password-submit", submitting);
  const activeTokenRef = useRef<string>(token);
  const navGenRef = useRef(0);
  const opSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const prevLocRef = useRef(location);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Do NOT bump `navGenRef` on unmount cleanup so React StrictMode simulated
      // remount stays in lockstep with navigation transitions.
      opSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    activeTokenRef.current = token;
  }, [token]);

  // Scrub initial reset token on mount while preserving router history state.
  useEffect(() => {
    if (typeof window !== "undefined" && window.location.search.includes("token=")) {
      window.history.replaceState(window.history.state, "", "/reset-password");
    }
  }, []);

  // Reset token, navigation generation, and transient state on any real navigation
  // (including A -> B -> A, token -> missing token, or back/forward).
  useEffect(() => {
    if (prevLocRef.current === location) return;
    prevLocRef.current = location;
    navGenRef.current += 1;
    opSeqRef.current += 1;

    const params = new URLSearchParams(location.search);
    const nextToken = params.get("token") ?? "";
    activeTokenRef.current = nextToken;
    setToken(nextToken);
    setNewPassword("");
    setSubmitting(false);
    setError(params.get("error") ? "This reset link is invalid or has expired." : null);

    if (typeof window !== "undefined" && window.location.search.includes("token=")) {
      window.history.replaceState(window.history.state, "", "/reset-password");
    }
  }, [location]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const submittedToken = activeTokenRef.current;
    if (!submittedToken) {
      setError("Reset token is missing. Please request a new password reset link.");
      return;
    }
    const pwRes = validatePasswordPolicy(newPassword);
    if (!pwRes.valid) {
      setError(pwRes.error);
      return;
    }

    const capturedGen = navGenRef.current;
    const capturedOp = ++opSeqRef.current;
    setSubmitting(true);
    const res = await authApi.resetPassword({ token: submittedToken, newPassword });
    // Fence by BOTH navigation generation and operation sequence (so A -> B -> A
    // or unmount/remount never applies an obsolete submission result or navigates).
    if (
      !mountedRef.current ||
      navGenRef.current !== capturedGen ||
      opSeqRef.current !== capturedOp ||
      activeTokenRef.current !== submittedToken
    ) {
      return;
    }
    setSubmitting(false);

    if (!res.ok) {
      setError(res.message ?? "This reset link is invalid or has expired.");
      return;
    }
    activeTokenRef.current = "";
    setToken("");
    navigate("/sign-in?reset=success", { replace: true });
  };

  return (
    <section aria-labelledby="reset-heading" className={CARD_CLASS}>
      <span className={AUTH_ICON_BADGE_CLASS} aria-hidden="true">
        <HomeIconShield className="h-5 w-5" />
      </span>
      <h1 id="reset-heading" className={AUTH_HEADING_CLASS}>
        Choose a new password
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
        Resetting your password signs out all existing sessions. You will need to sign in again.
      </p>

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-6 space-y-4">
        {error ? (
          <Alert tone="error">
            <p>{error}</p>
          </Alert>
        ) : null}

        <PasswordField
          id="reset-new-password"
          name="newPassword"
          label="New password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          value={newPassword}
          onChange={setNewPassword}
          disabled={submitting || !token}
          hint={`Use at least ${MIN_PASSWORD_LENGTH} characters. Longer passwords are recommended.`}
        />

        <Button
          type="submit"
          variant="primary"
          fullWidth
          loading={submitting}
          disabled={!token}
          className="sd-auth-submit"
        >
          {submitting ? "Updating password..." : "Update password"}
        </Button>
      </form>

      <p className="mt-5 text-center text-sm text-ink-secondary">
        <Link to="/forgot-password" className={LINK_CLASS}>
          Request a new reset link
        </Link>
      </p>
    </section>
  );
}

export function AccountDeletedPage() {
  return (
    <section aria-labelledby="deleted-heading" className={CARD_CLASS}>
      <span
        className="mb-4 inline-flex h-11 w-11 items-center justify-center rounded-2xl border-2 border-[#211915] bg-[#efe8fb] text-[#4b2b8a] shadow-[3px_3px_0_0_#211915]"
        aria-hidden="true"
      >
        <HomeIconCheck className="h-5 w-5" />
      </span>
      <h1 id="deleted-heading" className={AUTH_HEADING_CLASS}>
        Account deleted
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
        Your account, active sessions, credentials, saved links, categories, tags, and preferences
        have been permanently deleted.
      </p>
      <div className="mt-6">
        <Link
          to="/"
          className={buttonClassName({
            variant: "primary",
            fullWidth: true,
            className: "sd-auth-submit",
          })}
        >
          Return home
        </Link>
      </div>
    </section>
  );
}
