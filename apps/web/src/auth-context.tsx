import { SESSION_CONTEXT_MISMATCH_CODE } from "@saved-resources/shared/constants";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  authApi,
  setExpectedAuthContext,
  setSessionContextMismatchListener,
  type ExpectedAuthContext,
  type MePayload,
} from "./api.js";
import {
  AuthContext,
  type AuthBroadcastEvent,
  type AuthStatus,
  type SignOutOutcome,
} from "./auth-hooks.js";
import { setOwnerCapabilityActive } from "./lib/owner-api.js";
import { beginActiveOperation } from "./lib/pwa-update-safety.js";

const AUTH_CHANNEL_NAME = "savedue-auth-events";
const REVALIDATE_MIN_INTERVAL_MS = 5_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

interface AuthBroadcastMessage {
  type: AuthBroadcastEvent;
  at: number;
}

function isValidBroadcastMessage(value: unknown): value is AuthBroadcastMessage {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  return (
    (obj.type === "signed-out" ||
      obj.type === "signed-in" ||
      obj.type === "account-deleted" ||
      obj.type === "session-revoked") &&
    typeof obj.at === "number"
  );
}

function parseExpiresAtMs(expiresAt: string): number {
  const ms = new Date(expiresAt).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

export function AuthProvider({
  children,
  onSessionTransition,
}: {
  children: ReactNode;
  onSessionTransition?: () => void;
}) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [account, setAccountState] = useState<MePayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signOutWarning, setSignOutWarning] = useState<string | null>(null);
  const [sessionGeneration, setSessionGeneration] = useState(0);
  const [retryCooldownUntilMs, setRetryCooldownUntilMs] = useState<number | null>(null);
  const [retryCooldownSeconds, setRetryCooldownSeconds] = useState(0);

  // Monotonic epoch ensures stale in-flight /api/me or sign-out responses never
  // resurrect cleared or previous-user auth state after logout, deletion, or switch.
  const epochRef = useRef(0);
  const generationRef = useRef(0);
  const accountRef = useRef<MePayload | null>(null);
  const lastRevalidateAtRef = useRef(0);
  const retryCooldownUntilRef = useRef(0);
  const expiryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signOutUnconfirmedRef = useRef(false);
  const signOutInFlightCountRef = useRef(0);
  const lastUnconfirmedSignOutContextRef = useRef<ExpectedAuthContext | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const transitionCbRef = useRef(onSessionTransition);

  useEffect(() => {
    transitionCbRef.current = onSessionTransition;
  }, [onSessionTransition]);

  const clearExpiryTimer = useCallback(() => {
    if (expiryTimerRef.current !== null) {
      clearTimeout(expiryTimerRef.current);
      expiryTimerRef.current = null;
    }
  }, []);

  const clearRetryCooldown = useCallback(() => {
    retryCooldownUntilRef.current = 0;
    setRetryCooldownUntilMs(null);
    setRetryCooldownSeconds(0);
  }, []);

  const setRetryCooldown = useCallback((durationMs: number) => {
    const safeMs = Math.max(REVALIDATE_MIN_INTERVAL_MS, Math.floor(durationMs));
    const until = Date.now() + safeMs;
    retryCooldownUntilRef.current = until;
    setRetryCooldownUntilMs(until);
    setRetryCooldownSeconds(Math.max(1, Math.ceil(safeMs / 1000)));
  }, []);

  // Bounded 1-second UI ticker ONLY while a Retry-After cooldown is active.
  useEffect(() => {
    if (retryCooldownUntilMs === null) return;
    const updateRemaining = () => {
      const remainingMs = retryCooldownUntilMs - Date.now();
      if (remainingMs <= 0) {
        retryCooldownUntilRef.current = 0;
        setRetryCooldownUntilMs(null);
        setRetryCooldownSeconds(0);
        return;
      }
      setRetryCooldownSeconds(Math.max(1, Math.ceil(remainingMs / 1000)));
    };
    updateRemaining();
    const handle = setInterval(updateRemaining, 1000);
    return () => clearInterval(handle);
  }, [retryCooldownUntilMs]);

  const syncExpectedContext = useCallback(() => {
    const current = accountRef.current;
    setExpectedAuthContext(
      current ? { userId: current.user.id, sessionId: current.session.id } : null,
      generationRef.current,
    );
  }, []);

  const bumpGeneration = useCallback(() => {
    generationRef.current += 1;
    syncExpectedContext();
    setSessionGeneration(generationRef.current);
    transitionCbRef.current?.();
  }, [syncExpectedContext]);

  const broadcast = useCallback((type: AuthBroadcastEvent) => {
    try {
      channelRef.current?.postMessage({ type, at: Date.now() } satisfies AuthBroadcastMessage);
    } catch {
      // BroadcastChannel may be unavailable or closed in restricted environments.
    }
  }, []);

  const clearSignOutWarning = useCallback(() => {
    setSignOutWarning(null);
  }, []);

  const isCurrentSession = useCallback(
    (generation: number, userId?: string, sessionId?: string): boolean => {
      if (generation !== generationRef.current) return false;
      const current = accountRef.current;
      if (!current) return false;
      if (userId !== undefined && current.user.id !== userId) return false;
      if (sessionId !== undefined && current.session.id !== sessionId) return false;
      return true;
    },
    [],
  );

  const applyUnauthenticated = useCallback(
    (nextError: string | null) => {
      clearExpiryTimer();
      clearRetryCooldown();
      setOwnerCapabilityActive(false);
      const hadAccount = accountRef.current !== null;
      accountRef.current = null;
      setAccountState(null);
      setStatus("unauthenticated");
      setError(nextError);
      if (hadAccount) {
        bumpGeneration();
      } else {
        syncExpectedContext();
      }
    },
    [bumpGeneration, clearExpiryTimer, clearRetryCooldown, syncExpectedContext],
  );

  const enforceCurrentExpiry = useCallback((): boolean => {
    const current = accountRef.current;
    if (!current) return false;
    const expiresAtMs = parseExpiresAtMs(current.session.expiresAt);
    if (!Number.isFinite(expiresAtMs) || Date.now() >= expiresAtMs) {
      epochRef.current += 1;
      applyUnauthenticated("Your session has expired. Please sign in again.");
      return true;
    }
    return false;
  }, [applyUnauthenticated]);

  const scheduleExpiryTimer = useCallback(
    (payload: MePayload, expectedGen: number) => {
      clearExpiryTimer();
      const expiresAtMs = parseExpiresAtMs(payload.session.expiresAt);
      if (!Number.isFinite(expiresAtMs)) return;

      const scheduleNext = () => {
        clearExpiryTimer();
        const remainingMs = expiresAtMs - Date.now();
        if (remainingMs <= 0) {
          if (
            generationRef.current === expectedGen &&
            accountRef.current?.user.id === payload.user.id &&
            accountRef.current?.session.id === payload.session.id
          ) {
            epochRef.current += 1;
            applyUnauthenticated("Your session has expired. Please sign in again.");
          }
          return;
        }
        const delay = Math.min(MAX_TIMEOUT_MS, remainingMs);
        expiryTimerRef.current = setTimeout(() => {
          expiryTimerRef.current = null;
          // Guard against obsolete timers after renewal, switch, or sign-out.
          if (
            generationRef.current !== expectedGen ||
            accountRef.current?.user.id !== payload.user.id ||
            accountRef.current?.session.id !== payload.session.id
          ) {
            return;
          }
          if (Date.now() >= expiresAtMs) {
            epochRef.current += 1;
            applyUnauthenticated("Your session has expired. Please sign in again.");
            return;
          }
          // Handle browser timer clamping or early wake-up by rescheduling remainder.
          scheduleNext();
        }, delay);
      };

      scheduleNext();
    },
    [applyUnauthenticated, clearExpiryTimer],
  );

  // Clean up expiry timer on unmount.
  useEffect(() => {
    return () => {
      clearExpiryTimer();
    };
  }, [clearExpiryTimer]);

  const applyAuthenticated = useCallback(
    (payload: MePayload, forceNewGeneration = false): boolean => {
      const expiresAtMs = parseExpiresAtMs(payload.session.expiresAt);
      if (!Number.isFinite(expiresAtMs) || Date.now() >= expiresAtMs) {
        applyUnauthenticated("Your session has expired. Please sign in again.");
        return false;
      }

      const prev = accountRef.current;
      const changed =
        forceNewGeneration ||
        !prev ||
        prev.user.id !== payload.user.id ||
        prev.session.id !== payload.session.id;
      accountRef.current = payload;
      signOutUnconfirmedRef.current = false;
      lastUnconfirmedSignOutContextRef.current = null;
      clearRetryCooldown();
      setOwnerCapabilityActive(payload.isOwner === true);
      setAccountState(payload);
      setStatus("authenticated");
      setError(null);
      setSignOutWarning(null);
      if (changed) {
        bumpGeneration();
      } else {
        syncExpectedContext();
      }
      scheduleExpiryTimer(payload, generationRef.current);
      return true;
    },
    [
      applyUnauthenticated,
      bumpGeneration,
      clearRetryCooldown,
      scheduleExpiryTimer,
      syncExpectedContext,
    ],
  );

  const applyTransientRevalidationFailure = useCallback(
    (res: { status: number; message?: string; retryAfterSeconds?: number }) => {
      const current = accountRef.current;
      // Initial unverified session stays fail-closed.
      if (!current) {
        const retryNote =
          res.status === 429 && res.retryAfterSeconds
            ? ` Please wait ${res.retryAfterSeconds} seconds before trying again.`
            : "";
        applyUnauthenticated(
          `${res.message ?? "Unable to verify session status right now."}${retryNote}`,
        );
        return;
      }

      // Never retain protected data past the active session's known expiry boundary.
      if (enforceCurrentExpiry()) {
        return;
      }

      // Fail closed on owner capability whenever server-confirmed status is temporarily unavailable,
      // without demoting the user's ordinary verified session.
      setOwnerCapabilityActive(false);
      if (current.isOwner === true) {
        const downgraded: MePayload = { ...current, isOwner: false };
        accountRef.current = downgraded;
        setAccountState(downgraded);
      }

      // Active verified session is NOT demoted to expired on transient 429, 503,
      // or network failures during ordinary background revalidation. Enforce
      // Retry-After cooldown for both automatic and manual background retries.
      if (res.status === 429) {
        const cooldownMs = res.retryAfterSeconds
          ? Math.max(REVALIDATE_MIN_INTERVAL_MS, res.retryAfterSeconds * 1000)
          : REVALIDATE_MIN_INTERVAL_MS;
        setRetryCooldown(cooldownMs);
      } else if (res.retryAfterSeconds) {
        setRetryCooldown(res.retryAfterSeconds * 1000);
      }

      const message =
        res.status === 429
          ? res.retryAfterSeconds
            ? `Session verification is temporarily rate-limited. Automatic revalidation is paused for ${res.retryAfterSeconds}s; please wait before retrying.`
            : "Session verification is temporarily rate-limited. Please wait before retrying."
          : res.status === 503
            ? "Session verification is temporarily unavailable. Your last verified view is kept while you reconnect."
            : (res.message ??
              "Unable to reach the server to verify your session. Your last verified view is kept until you reconnect.");
      setError(message);
    },
    [applyUnauthenticated, enforceCurrentExpiry, setRetryCooldown],
  );

  const refresh = useCallback(
    async (options?: {
      broadcastOnSignIn?: boolean;
      mode?: "revalidate" | "establish";
    }): Promise<MePayload | null> => {
      const isEstablish = options?.mode === "establish" || Boolean(options?.broadcastOnSignIn);

      if (!isEstablish) {
        // Always clear expired local sessions even when cooldown blocks network calls.
        if (enforceCurrentExpiry()) {
          return null;
        }
        if (accountRef.current !== null && Date.now() < retryCooldownUntilRef.current) {
          return accountRef.current;
        }
      }

      const requestEpoch = ++epochRef.current;
      lastRevalidateAtRef.current = Date.now();
      const releaseEstablish = isEstablish ? beginActiveOperation("auth-establish") : null;

      try {
        if (isEstablish) {
          // Explicit sign-in / account switch: immediately clear any cached previous
          // account, timers, cooldown, and query caches BEFORE calling /api/me so a
          // failed verification can NEVER return or display the obsolete account.
          clearExpiryTimer();
          clearRetryCooldown();
          const hadAccount = accountRef.current !== null;
          accountRef.current = null;
          signOutUnconfirmedRef.current = false;
          lastUnconfirmedSignOutContextRef.current = null;
          setAccountState(null);
          setStatus("unauthenticated");
          setError(null);
          setSignOutWarning(null);
          if (hadAccount) {
            bumpGeneration();
          } else {
            syncExpectedContext();
          }
          if (options?.broadcastOnSignIn) {
            // Server cookie already changed; invalidate other tabs immediately.
            broadcast("signed-in");
          }
        }

        const res = await authApi.getMe();
        if (requestEpoch !== epochRef.current) {
          return null;
        }
        if (res.ok && res.data) {
          const prev = accountRef.current;
          const accountChanged =
            Boolean(prev) &&
            (prev!.user.id !== res.data.user.id || prev!.session.id !== res.data.session.id);
          const accepted = applyAuthenticated(res.data, isEstablish);
          if (!accepted) {
            return null;
          }
          if (!isEstablish && accountChanged) {
            broadcast("signed-in");
          }
          return res.data;
        }
        if (res.status === 401 || res.status === 403) {
          applyUnauthenticated(null);
          return null;
        }
        if (
          !isEstablish &&
          (res.status === 429 || res.status === 503 || res.errorCode === "NETWORK_ERROR")
        ) {
          applyTransientRevalidationFailure(res);
          return accountRef.current;
        }
        // Fail closed on explicit sign-in / session establishment or unknown errors.
        const retryNote =
          res.status === 429 && res.retryAfterSeconds
            ? ` Please wait ${res.retryAfterSeconds} seconds before trying again.`
            : "";
        if (res.status === 429 && res.retryAfterSeconds) {
          setRetryCooldown(res.retryAfterSeconds * 1000);
        }
        applyUnauthenticated(
          `${res.message ?? "Unable to verify session status right now."}${retryNote}`,
        );
        return null;
      } finally {
        releaseEstablish?.();
      }
    },
    [
      applyAuthenticated,
      applyTransientRevalidationFailure,
      applyUnauthenticated,
      broadcast,
      bumpGeneration,
      clearExpiryTimer,
      clearRetryCooldown,
      enforceCurrentExpiry,
      setRetryCooldown,
      syncExpectedContext,
    ],
  );

  const clearAccount = useCallback(
    (options?: { broadcast?: AuthBroadcastEvent }) => {
      epochRef.current += 1;
      clearExpiryTimer();
      clearRetryCooldown();
      setOwnerCapabilityActive(false);
      accountRef.current = null;
      setAccountState(null);
      setStatus("unauthenticated");
      setError(null);
      bumpGeneration();
      if (options?.broadcast) {
        broadcast(options.broadcast);
      }
    },
    [broadcast, bumpGeneration, clearExpiryTimer, clearRetryCooldown],
  );

  const setAccount = useCallback(
    (payload: MePayload, options?: { newGeneration?: boolean; broadcast?: boolean }) => {
      epochRef.current += 1;
      const accepted = applyAuthenticated(payload, Boolean(options?.newGeneration));
      if (accepted && options?.broadcast) {
        broadcast("signed-in");
      }
    },
    [applyAuthenticated, broadcast],
  );

  const handleContextMismatch = useCallback(() => {
    epochRef.current += 1;
    clearExpiryTimer();
    clearRetryCooldown();
    setOwnerCapabilityActive(false);
    accountRef.current = null;
    setAccountState(null);
    setStatus("unauthenticated");
    setError("Your session changed in another tab. Please sign in again to continue safely.");
    bumpGeneration();
  }, [bumpGeneration, clearExpiryTimer, clearRetryCooldown]);

  const signOut = useCallback(async (): Promise<SignOutOutcome> => {
    const opGen = generationRef.current;
    const opAccount = accountRef.current;
    const expectedCtx = opAccount
      ? { userId: opAccount.user.id, sessionId: opAccount.session.id }
      : lastUnconfirmedSignOutContextRef.current;
    const isRetryWithClearedAccount = opAccount === null && expectedCtx !== null;
    const opEpoch = ++epochRef.current;

    signOutInFlightCountRef.current += 1;
    const releaseSignOut = beginActiveOperation("auth-signout");
    let res;
    try {
      res = await authApi.signOut({
        expectedContext: expectedCtx,
        expectedGeneration: opGen,
        allowClearedContext: isRetryWithClearedAccount,
      });
    } finally {
      signOutInFlightCountRef.current = Math.max(0, signOutInFlightCountRef.current - 1);
      releaseSignOut();
    }

    if (
      generationRef.current !== opGen ||
      epochRef.current !== opEpoch ||
      res.errorCode === "STALE_SESSION_CONTEXT"
    ) {
      return { outcome: "stale" };
    }

    if (res.ok) {
      signOutUnconfirmedRef.current = false;
      lastUnconfirmedSignOutContextRef.current = null;
      setSignOutWarning(null);
      clearAccount({ broadcast: "signed-out" });
      return { outcome: "confirmed" };
    }

    if (res.status === 401) {
      signOutUnconfirmedRef.current = false;
      lastUnconfirmedSignOutContextRef.current = null;
      setSignOutWarning(null);
      clearAccount({ broadcast: "signed-out" });
      return { outcome: "already_invalid" };
    }

    signOutUnconfirmedRef.current = true;
    if (opAccount !== null) {
      lastUnconfirmedSignOutContextRef.current = expectedCtx;
    }

    const warning =
      res.status === 409 && res.errorCode === SESSION_CONTEXT_MISMATCH_CODE
        ? "Your local view was cleared, but another tab changed to a different session. We did not sign out that newer session."
        : res.errorCode === "NETWORK_ERROR"
          ? "Your local view was cleared, but we could not reach the server to confirm sign-out. Please retry sign-out when you reconnect."
          : res.status === 403
            ? "Your local view was cleared, but the server rejected the sign-out request. Please retry sign-out from this app window or close your browser."
            : "Your local view was cleared, but server-side sign-out could not be confirmed. Please retry sign-out or close your browser.";
    setSignOutWarning(warning);
    clearAccount();
    return { outcome: "failed", message: warning };
  }, [clearAccount]);

  useEffect(() => {
    setSessionContextMismatchListener(handleContextMismatch);
    return () => setSessionContextMismatchListener(null);
  }, [handleContextMismatch]);

  // Initial session check on mount.
  useEffect(() => {
    let active = true;
    const requestEpoch = ++epochRef.current;
    lastRevalidateAtRef.current = Date.now();
    void authApi.getMe().then((res) => {
      if (!active || requestEpoch !== epochRef.current) return;
      if (res.ok && res.data) {
        applyAuthenticated(res.data);
      } else if (res.status === 401 || res.status === 403) {
        applyUnauthenticated(null);
      } else {
        const retryNote =
          res.status === 429 && res.retryAfterSeconds
            ? ` Please wait ${res.retryAfterSeconds} seconds before trying again.`
            : "";
        applyUnauthenticated(
          `${res.message ?? "Unable to verify session status right now."}${retryNote}`,
        );
      }
    });
    return () => {
      active = false;
    };
  }, [applyAuthenticated, applyUnauthenticated]);

  // Cross-tab BroadcastChannel listener (non-sensitive signals only).
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    let channel: BroadcastChannel;
    try {
      channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
    } catch {
      return;
    }
    channelRef.current = channel;
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (!isValidBroadcastMessage(event.data)) return;
      epochRef.current += 1;
      clearExpiryTimer();
      clearRetryCooldown();
      setOwnerCapabilityActive(false);
      accountRef.current = null;
      setAccountState(null);
      setStatus("unauthenticated");
      setError(
        event.data.type === "signed-in"
          ? "Your account changed in another tab. Refreshing session..."
          : null,
      );
      bumpGeneration();
      void refresh();
    };
    return () => {
      channel.onmessage = null;
      channel.close();
      channelRef.current = null;
    };
  }, [bumpGeneration, clearExpiryTimer, clearRetryCooldown, refresh]);

  // Bounded session revalidation on tab focus / visibility return (no polling).
  // Always enforces known expiry even when cooldown suppresses a network call.
  useEffect(() => {
    const maybeRevalidate = () => {
      if (document.visibilityState === "hidden") return;
      if (enforceCurrentExpiry()) return;
      if (signOutInFlightCountRef.current > 0) return;
      if (signOutUnconfirmedRef.current) return;
      if (Date.now() < retryCooldownUntilRef.current) return;
      if (Date.now() - lastRevalidateAtRef.current < REVALIDATE_MIN_INTERVAL_MS) return;
      void refresh();
    };
    window.addEventListener("focus", maybeRevalidate);
    document.addEventListener("visibilitychange", maybeRevalidate);
    return () => {
      window.removeEventListener("focus", maybeRevalidate);
      document.removeEventListener("visibilitychange", maybeRevalidate);
    };
  }, [enforceCurrentExpiry, refresh]);

  return (
    <AuthContext.Provider
      value={{
        status,
        account,
        error,
        sessionGeneration,
        isCurrentSession,
        signOutWarning,
        clearSignOutWarning,
        retryCooldownSeconds,
        refresh,
        clearAccount,
        setAccount,
        signOut,
        handleContextMismatch,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
