import { useEffect, useState } from "react";
import { Alert } from "../components/ui/Alert.js";
import { Button } from "../components/ui/Button.js";
import { buttonClassName } from "../components/ui/button-styles.js";
import { notificationsApi } from "../lib/notifications-api.js";
import { Link } from "../router.js";
import { useRouter } from "../router-hooks.js";

type LookupResult =
  | { token: string; kind: "valid" }
  | { token: string; kind: "invalid" }
  | { token: string; kind: "expired" }
  | { token: string; kind: "error"; message: string };

/**
 * Public confirmation-gated unsubscribe page.
 * Visiting via GET NEVER mutates preferences so link scanners cannot unsubscribe users.
 */
export function UnsubscribePage() {
  const { location } = useRouter();
  const token = new URLSearchParams(location.search).get("token")?.trim() ?? "";

  const [lookupResult, setLookupResult] = useState<LookupResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    void notificationsApi
      .lookupUnsubscribe(token, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (!res.ok || !res.data) {
          setLookupResult({
            token,
            kind: "error",
            message: "Unable to check this unsubscribe link right now.",
          });
          return;
        }
        setLookupResult(
          res.data.valid ? { token, kind: "valid" } : { token, kind: res.data.reason },
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLookupResult({
            token,
            kind: "error",
            message: "Unable to check this unsubscribe link right now.",
          });
        }
      });
    return () => controller.abort();
  }, [token]);

  const effectiveLookup = !token
    ? ({ kind: "invalid" } as const)
    : lookupResult?.token === token
      ? lookupResult
      : ({ kind: "loading" } as const);

  const handleConfirm = async () => {
    if (!token || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    const res = await notificationsApi.confirmUnsubscribe(token);
    setSubmitting(false);
    if (!res.ok || !res.data?.unsubscribed) {
      setSubmitError(
        res.message ??
          "This unsubscribe link is invalid or expired. Sign in to update notification preferences.",
      );
      return;
    }
    setConfirmed(true);
  };

  return (
    <section
      aria-labelledby="unsubscribe-heading"
      className="mx-auto max-w-lg space-y-5 rounded-xl border border-border bg-surface p-6"
    >
      <h1 id="unsubscribe-heading" className="text-2xl font-semibold tracking-tight text-ink">
        Reminder email preferences
      </h1>

      {confirmed ? (
        <Alert tone="success" title="Unsubscribed from reminder emails">
          <p>
            Reminder emails have been turned off. In-app reminder notifications and important
            account security emails remain unaffected.
          </p>
        </Alert>
      ) : effectiveLookup.kind === "loading" ? (
        <p className="text-sm text-ink-secondary">Checking unsubscribe link…</p>
      ) : effectiveLookup.kind === "valid" ? (
        <div className="space-y-4">
          <p className="text-sm text-ink-secondary">
            Confirm below to turn off optional reminder emails. No change is made until you click
            the button. Account verification, password reset, and security emails are unaffected.
          </p>
          {submitError ? (
            <Alert tone="error">
              <p>{submitError}</p>
            </Alert>
          ) : null}
          <Button variant="primary" loading={submitting} onClick={() => void handleConfirm()}>
            Unsubscribe from reminder emails
          </Button>
        </div>
      ) : effectiveLookup.kind === "expired" ? (
        <Alert tone="warning" title="Unsubscribe link expired">
          <p>
            This link has expired. Sign in to manage your reminder email preferences in Account
            settings.
          </p>
        </Alert>
      ) : effectiveLookup.kind === "error" ? (
        <Alert tone="error">
          <p>{effectiveLookup.message}</p>
        </Alert>
      ) : (
        <Alert tone="warning" title="Invalid unsubscribe link">
          <p>
            This unsubscribe link is invalid or has already been replaced. Sign in to manage your
            notification preferences.
          </p>
        </Alert>
      )}

      <div className="border-t border-border pt-4">
        <Link to="/sign-in" className={buttonClassName({ variant: "secondary", size: "sm" })}>
          Sign in to SaveDue
        </Link>
      </div>
    </section>
  );
}
