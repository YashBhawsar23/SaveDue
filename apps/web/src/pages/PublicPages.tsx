import {
  MIN_PASSWORD_LENGTH,
  isValidEmailFormat,
  sanitizeReturnPath,
  validateDisplayName,
  validatePasswordPolicy,
} from "@saved-resources/shared/auth-validation";
import { APP_WORKING_NAME, APP_WORKING_TAGLINE } from "@saved-resources/shared/constants";
import { useEffect, useState, type FormEvent } from "react";
import { authApi } from "../api.js";
import { useAuth } from "../auth-hooks.js";
import { PasswordField } from "../components/PasswordField.js";
import { Link } from "../router.js";
import { useRouter } from "../router-hooks.js";

const CARD_CLASS =
  "mx-auto max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-xs sm:p-7";
const INPUT_CLASS =
  "block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:ring-2 focus:ring-slate-900 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500";
const PRIMARY_BTN_CLASS =
  "w-full rounded-md bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-60";
const LINK_CLASS =
  "font-medium text-slate-900 underline underline-offset-2 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900";

export function HomePage() {
  const { status } = useAuth();
  return (
    <div className="space-y-8">
      <section aria-labelledby="foundation-heading" className="space-y-4">
        <p className="text-sm font-medium text-slate-600">Stage 03 · Account foundation</p>
        <h1
          id="foundation-heading"
          className="text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl"
        >
          {APP_WORKING_NAME}
        </h1>
        <p className="max-w-2xl text-base leading-relaxed text-slate-700">{APP_WORKING_TAGLINE}</p>
        <div className="flex flex-wrap gap-3 pt-2">
          {status === "authenticated" ? (
            <Link
              to="/app"
              className="rounded-md bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
            >
              Go to your account
            </Link>
          ) : (
            <>
              <Link
                to="/register"
                className="rounded-md bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
              >
                Create an account
              </Link>
              <Link
                to="/sign-in"
                className="rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-900 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
              >
                Sign in
              </Link>
            </>
          )}
        </div>
      </section>

      <section
        aria-labelledby="stage-scope-heading"
        className="rounded-lg border border-slate-200 bg-white p-5 sm:p-6"
      >
        <h2 id="stage-scope-heading" className="text-lg font-semibold text-slate-900">
          What is available in this build
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-700">
          This Stage 03 build provides secure account registration, email verification, sign-in and
          sign-out, password recovery, password changes, profile and timezone settings, active
          session management, and permanent account deletion. Saved link management, webpage
          extraction, AI enrichment, search, and reminders are planned for later stages.
        </p>
      </section>
    </div>
  );
}

export function RegisterPage() {
  const { navigate } = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    <section aria-labelledby="register-heading" className={CARD_CLASS}>
      <h1 id="register-heading" className="text-2xl font-semibold tracking-tight text-slate-900">
        Create your account
      </h1>
      <p className="mt-1.5 text-sm text-slate-600">
        We will send a verification link before activating access to your account.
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

        <div className="space-y-1.5">
          <label htmlFor="register-name" className="block text-sm font-medium text-slate-900">
            Display name
          </label>
          <input
            id="register-name"
            name="name"
            type="text"
            autoComplete="name"
            required
            disabled={submitting}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={INPUT_CLASS}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="register-email" className="block text-sm font-medium text-slate-900">
            Email address
          </label>
          <input
            id="register-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            disabled={submitting}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={INPUT_CLASS}
          />
        </div>

        <PasswordField
          id="register-password"
          name="password"
          label="Password"
          autoComplete="new-password"
          value={password}
          onChange={setPassword}
          disabled={submitting}
          hint={`Use at least ${MIN_PASSWORD_LENGTH} characters. Passphrases and spaces are encouraged.`}
        />

        <button type="submit" disabled={submitting} className={PRIMARY_BTN_CLASS}>
          {submitting ? "Creating account..." : "Create account"}
        </button>
      </form>

      <p className="mt-5 text-center text-sm text-slate-600">
        Already have an account?{" "}
        <Link to="/sign-in" className={LINK_CLASS}>
          Sign in
        </Link>
      </p>
    </section>
  );
}

export function SignInPage() {
  const { refresh } = useAuth();
  const { location, navigate } = useRouter();
  const params = new URLSearchParams(location.search);
  const returnTo = sanitizeReturnPath(params.get("returnTo"), "/app");
  const resetSuccess = params.get("reset") === "success";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsVerification, setNeedsVerification] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNeedsVerification(false);

    if (!isValidEmailFormat(email) || password.length === 0) {
      setError("Please enter your email address and password.");
      return;
    }

    setSubmitting(true);
    const res = await authApi.signIn({ email: email.trim(), password });
    setSubmitting(false);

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

    const me = await refresh();
    if (!me) {
      setError("Your session could not be established. Please try again.");
      return;
    }
    navigate(returnTo, { replace: true });
  };

  return (
    <section aria-labelledby="signin-heading" className={CARD_CLASS}>
      <h1 id="signin-heading" className="text-2xl font-semibold tracking-tight text-slate-900">
        Sign in
      </h1>
      <p className="mt-1.5 text-sm text-slate-600">Access your {APP_WORKING_NAME} account.</p>

      {resetSuccess ? (
        <div
          role="status"
          className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
        >
          Your password has been updated. Please sign in with your new password.
        </div>
      ) : null}

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-6 space-y-4">
        {error ? (
          <div
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            <p>{error}</p>
            {needsVerification ? (
              <p className="mt-1">
                <Link to="/verify-email-pending" className="font-medium underline">
                  Resend verification email
                </Link>
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label htmlFor="signin-email" className="block text-sm font-medium text-slate-900">
            Email address
          </label>
          <input
            id="signin-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            disabled={submitting}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={INPUT_CLASS}
          />
        </div>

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

        <button type="submit" disabled={submitting} className={PRIMARY_BTN_CLASS}>
          {submitting ? "Signing in..." : "Sign in"}
        </button>
      </form>

      <p className="mt-5 text-center text-sm text-slate-600">
        Need an account?{" "}
        <Link to="/register" className={LINK_CLASS}>
          Create account
        </Link>
      </p>
    </section>
  );
}

export function VerifyEmailPendingPage() {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
      <h1
        id="verify-pending-heading"
        className="text-2xl font-semibold tracking-tight text-slate-900"
      >
        Check your inbox
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-700">
        If your email address is eligible, a verification link has been sent. Open that link to
        activate your account before signing in.
      </p>

      <form
        onSubmit={(e) => void handleResend(e)}
        noValidate
        className="mt-6 space-y-4 border-t border-slate-200 pt-5"
      >
        <p className="text-sm font-medium text-slate-900">Need another verification link?</p>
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
          <label htmlFor="resend-email" className="block text-sm font-medium text-slate-900">
            Email address
          </label>
          <input
            id="resend-email"
            type="email"
            autoComplete="email"
            required
            disabled={submitting}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={INPUT_CLASS}
          />
        </div>

        <button type="submit" disabled={submitting} className={PRIMARY_BTN_CLASS}>
          {submitting ? "Sending..." : "Resend verification email"}
        </button>
      </form>

      <p className="mt-5 text-center text-sm text-slate-600">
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
      <h1
        id="verify-result-heading"
        className="text-2xl font-semibold tracking-tight text-slate-900"
      >
        {isVerified ? "Email verified" : "Verification could not be completed"}
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-700">
        {isVerified
          ? "Your email address has been verified. You can now sign in to your account."
          : "This verification link is invalid or has expired. You can request a fresh verification link below."}
      </p>
      <div className="mt-6 flex flex-col gap-2.5">
        <Link
          to={isVerified ? "/sign-in" : "/verify-email-pending"}
          className={`${PRIMARY_BTN_CLASS} text-center`}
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
      <h1 id="forgot-heading" className="text-2xl font-semibold tracking-tight text-slate-900">
        Reset your password
      </h1>
      <p className="mt-1.5 text-sm text-slate-600">
        Enter your email address and we will send a time-limited reset link if an account exists.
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
          <label htmlFor="forgot-email" className="block text-sm font-medium text-slate-900">
            Email address
          </label>
          <input
            id="forgot-email"
            type="email"
            autoComplete="email"
            required
            disabled={submitting}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={INPUT_CLASS}
          />
        </div>

        <button type="submit" disabled={submitting} className={PRIMARY_BTN_CLASS}>
          {submitting ? "Sending..." : "Send reset link"}
        </button>
      </form>

      <p className="mt-5 text-center text-sm text-slate-600">
        <Link to="/sign-in" className={LINK_CLASS}>
          Back to sign in
        </Link>
      </p>
    </section>
  );
}

export function ResetPasswordPage() {
  const { location, navigate } = useRouter();
  const [token, setToken] = useState<string>(() => {
    const params = new URLSearchParams(location.search);
    return params.get("token") ?? "";
  });
  const [newPassword, setNewPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(() => {
    const params = new URLSearchParams(location.search);
    return params.get("error") ? "This reset link is invalid or has expired." : null;
  });

  useEffect(() => {
    // Scrub sensitive reset token from the browser address bar once captured in memory.
    if (window.location.search.includes("token=")) {
      window.history.replaceState(null, "", "/reset-password");
    }
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!token) {
      setError("Reset token is missing. Please request a new password reset link.");
      return;
    }
    const pwRes = validatePasswordPolicy(newPassword);
    if (!pwRes.valid) {
      setError(pwRes.error);
      return;
    }

    setSubmitting(true);
    const res = await authApi.resetPassword({ token, newPassword });
    setSubmitting(false);

    if (!res.ok) {
      setError(res.message ?? "This reset link is invalid or has expired.");
      return;
    }
    setToken("");
    navigate("/sign-in?reset=success", { replace: true });
  };

  return (
    <section aria-labelledby="reset-heading" className={CARD_CLASS}>
      <h1 id="reset-heading" className="text-2xl font-semibold tracking-tight text-slate-900">
        Choose a new password
      </h1>
      <p className="mt-1.5 text-sm text-slate-600">
        Resetting your password signs out all existing sessions. You will need to sign in again.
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
          id="reset-new-password"
          name="newPassword"
          label="New password"
          autoComplete="new-password"
          value={newPassword}
          onChange={setNewPassword}
          disabled={submitting || !token}
          hint={`Use at least ${MIN_PASSWORD_LENGTH} characters. Passphrases and spaces are encouraged.`}
        />

        <button type="submit" disabled={submitting || !token} className={PRIMARY_BTN_CLASS}>
          {submitting ? "Updating password..." : "Update password"}
        </button>
      </form>

      <p className="mt-5 text-center text-sm text-slate-600">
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
      <h1 id="deleted-heading" className="text-2xl font-semibold tracking-tight text-slate-900">
        Account deleted
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-700">
        Your account, active sessions, credentials, verification records, and saved preferences have
        been permanently deleted.
      </p>
      <div className="mt-6">
        <Link to="/" className={`${PRIMARY_BTN_CLASS} block text-center`}>
          Return home
        </Link>
      </div>
    </section>
  );
}
