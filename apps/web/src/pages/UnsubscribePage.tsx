import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Alert } from "../components/ui/Alert.js";
import { Button } from "../components/ui/Button.js";
import { buttonClassName } from "../components/ui/button-styles.js";
import { notificationsApi } from "../lib/notifications-api.js";
import { Link } from "../router.js";
import { useRouter } from "../router-hooks.js";
import { useTrackActiveOperation } from "../lib/pwa-update-safety.js";

type LookupResult =
  | { gen: number; token: string; kind: "valid" }
  | { gen: number; token: string; kind: "invalid" }
  | { gen: number; token: string; kind: "expired" }
  | { gen: number; token: string; kind: "error"; message: string };

function readUnsubscribeToken(search: string): string {
  return new URLSearchParams(search).get("token")?.trim() ?? "";
}

/**
 * Public confirmation-gated unsubscribe page.
 * Visiting via GET NEVER mutates preferences so link scanners cannot unsubscribe users.
 * Every async lookup and confirmation is fenced by a monotonic navigation generation
 * and operation sequence so A -> B -> A transitions, back/forward, and unmount/remount
 * can never apply obsolete responses to a newer context.
 */
export function UnsubscribePage() {
  const { location } = useRouter();
  const urlToken = readUnsubscribeToken(location.search);

  const [navState, setNavState] = useState<{ gen: number; token: string }>(() => ({
    gen: 0,
    token: urlToken,
  }));
  const activeTokenRef = useRef<string>(urlToken);
  const navGenRef = useRef<number>(0);
  const opSeqRef = useRef<number>(0);
  const [lookupResult, setLookupResult] = useState<LookupResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  useTrackActiveOperation("unsubscribe-submit", submitting);
  const [confirmedFor, setConfirmedFor] = useState<{ gen: number; token: string } | null>(null);
  const [submitErrorFor, setSubmitErrorFor] = useState<{
    gen: number;
    token: string;
    message: string;
  } | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Do NOT bump `navGenRef` on unmount cleanup: in React StrictMode simulated
      // unmount/remount re-runs effects on the same fiber while `navState.gen` stays
      // unchanged. `mountedRef` + `AbortController` + `opSeqRef` safely fence unmount.
      opSeqRef.current += 1;
    };
  }, []);

  // Track the exact router location object reference: `RouterProvider` produces a new
  // `location` object strictly on real navigation / popstate (never on our `replaceState` scrub).
  const prevLocRef = useRef(location);

  // Scrub initial token synchronously before paint so `?token=` never appears in the
  // address bar once the page renders, while preserving router history state.
  useLayoutEffect(() => {
    if (typeof window !== "undefined" && window.location.search.includes("token=")) {
      window.history.replaceState(window.history.state, "", "/unsubscribe");
    }
  }, []);

  // Synchronise active token and bump navigation generation whenever a real navigation occurs.
  useEffect(() => {
    if (prevLocRef.current === location) return;
    prevLocRef.current = location;

    const nextGen = navGenRef.current + 1;
    navGenRef.current = nextGen;
    opSeqRef.current += 1;
    const nextToken = readUnsubscribeToken(location.search);
    activeTokenRef.current = nextToken;
    setNavState({ gen: nextGen, token: nextToken });
    setLookupResult(null);
    setConfirmedFor(null);
    setSubmitErrorFor(null);
    setSubmitting(false);

    if (typeof window !== "undefined" && window.location.search.includes("token=")) {
      // Scrub token from URL while preserving router history state (including `__srIdx`).
      window.history.replaceState(window.history.state, "", "/unsubscribe");
    }
  }, [location]);

  useEffect(() => {
    const capturedGen = navState.gen;
    const capturedToken = navState.token;
    if (!capturedToken) return;
    const controller = new AbortController();
    void notificationsApi
      .lookupUnsubscribe(capturedToken, controller.signal)
      .then((res) => {
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          navGenRef.current !== capturedGen ||
          activeTokenRef.current !== capturedToken
        ) {
          return;
        }
        if (!res.ok || !res.data) {
          setLookupResult({
            gen: capturedGen,
            token: capturedToken,
            kind: "error",
            message: "Unable to check this unsubscribe link right now.",
          });
          return;
        }
        setLookupResult(
          res.data.valid
            ? { gen: capturedGen, token: capturedToken, kind: "valid" }
            : { gen: capturedGen, token: capturedToken, kind: res.data.reason },
        );
      })
      .catch(() => {
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          navGenRef.current !== capturedGen ||
          activeTokenRef.current !== capturedToken
        ) {
          return;
        }
        setLookupResult({
          gen: capturedGen,
          token: capturedToken,
          kind: "error",
          message: "Unable to check this unsubscribe link right now.",
        });
      });
    return () => controller.abort();
  }, [navState]);

  const effectiveLookup = !navState.token
    ? ({ kind: "invalid" } as const)
    : lookupResult?.gen === navState.gen && lookupResult?.token === navState.token
      ? lookupResult
      : ({ kind: "loading" } as const);

  const confirmed =
    Boolean(navState.token) &&
    confirmedFor?.gen === navState.gen &&
    confirmedFor?.token === navState.token;
  const submitError =
    navState.token &&
    submitErrorFor?.gen === navState.gen &&
    submitErrorFor?.token === navState.token
      ? submitErrorFor.message
      : null;

  const handleConfirm = async () => {
    const capturedGen = navGenRef.current;
    const reviewedToken = activeTokenRef.current;
    if (!reviewedToken || submitting || effectiveLookup.kind !== "valid") return;
    const capturedOp = ++opSeqRef.current;
    setSubmitting(true);
    setSubmitErrorFor(null);
    const res = await notificationsApi.confirmUnsubscribe(reviewedToken);
    if (
      !mountedRef.current ||
      navGenRef.current !== capturedGen ||
      opSeqRef.current !== capturedOp ||
      activeTokenRef.current !== reviewedToken
    ) {
      return;
    }
    setSubmitting(false);
    if (!res.ok || !res.data?.unsubscribed) {
      setSubmitErrorFor({
        gen: capturedGen,
        token: reviewedToken,
        message:
          res.message ??
          "This unsubscribe link is invalid or expired. Sign in to update notification preferences.",
      });
      return;
    }
    setConfirmedFor({ gen: capturedGen, token: reviewedToken });
  };

  return (
    <section
      aria-labelledby="unsubscribe-heading"
      className="mx-auto max-w-lg space-y-5 rounded-2xl border-2 border-ink bg-surface p-6 shadow-[4px_4px_0_0_var(--color-ink)]"
    >
      <h1
        id="unsubscribe-heading"
        className="font-display text-2xl font-bold tracking-tight text-ink"
      >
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
