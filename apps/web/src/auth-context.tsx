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

const AUTH_CHANNEL_NAME = "savedue-auth-events";
const REVALIDATE_MIN_INTERVAL_MS = 5_000;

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

  // Monotonic epoch ensures stale in-flight /api/me or sign-out responses never
  // resurrect cleared or previous-user auth state after logout, deletion, or switch.
  const epochRef = useRef(0);
  const generationRef = useRef(0);
  const accountRef = useRef<MePayload | null>(null);
  const lastRevalidateAtRef = useRef(0);
  const signOutUnconfirmedRef = useRef(false);
  const signOutInFlightCountRef = useRef(0);
  const lastUnconfirmedSignOutContextRef = useRef<ExpectedAuthContext | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const transitionCbRef = useRef(onSessionTransition);

  useEffect(() => {
    transitionCbRef.current = onSessionTransition;
  }, [onSessionTransition]);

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
    [bumpGeneration, syncExpectedContext],
  );

  const applyAuthenticated = useCallback(
    (payload: MePayload, forceNewGeneration = false) => {
      const prev = accountRef.current;
      const changed =
        forceNewGeneration ||
        !prev ||
        prev.user.id !== payload.user.id ||
        prev.session.id !== payload.session.id;
      accountRef.current = payload;
      signOutUnconfirmedRef.current = false;
      lastUnconfirmedSignOutContextRef.current = null;
      setAccountState(payload);
      setStatus("authenticated");
      setError(null);
      setSignOutWarning(null);
      if (changed) {
        bumpGeneration();
      } else {
        syncExpectedContext();
      }
    },
    [bumpGeneration, syncExpectedContext],
  );

  const refresh = useCallback(
    async (options?: { broadcastOnSignIn?: boolean }): Promise<MePayload | null> => {
      const requestEpoch = ++epochRef.current;
      lastRevalidateAtRef.current = Date.now();
      setError(null);
      const res = await authApi.getMe();
      if (requestEpoch !== epochRef.current) {
        return null;
      }
      if (res.ok && res.data) {
        applyAuthenticated(res.data, Boolean(options?.broadcastOnSignIn));
        if (options?.broadcastOnSignIn) {
          broadcast("signed-in");
        }
        return res.data;
      }
      if (res.status === 401 || res.status === 403) {
        applyUnauthenticated(null);
        return null;
      }
      applyUnauthenticated(res.message ?? "Unable to verify session status right now.");
      return null;
    },
    [applyAuthenticated, applyUnauthenticated, broadcast],
  );

  const clearAccount = useCallback(
    (options?: { broadcast?: AuthBroadcastEvent }) => {
      epochRef.current += 1;
      accountRef.current = null;
      setAccountState(null);
      setStatus("unauthenticated");
      setError(null);
      bumpGeneration();
      if (options?.broadcast) {
        broadcast(options.broadcast);
      }
    },
    [broadcast, bumpGeneration],
  );

  const setAccount = useCallback(
    (payload: MePayload, options?: { newGeneration?: boolean; broadcast?: boolean }) => {
      epochRef.current += 1;
      applyAuthenticated(payload, Boolean(options?.newGeneration));
      if (options?.broadcast) {
        broadcast("signed-in");
      }
    },
    [applyAuthenticated, broadcast],
  );

  const handleContextMismatch = useCallback(() => {
    epochRef.current += 1;
    accountRef.current = null;
    setAccountState(null);
    setStatus("unauthenticated");
    setError("Your session changed in another tab. Please sign in again to continue safely.");
    bumpGeneration();
  }, [bumpGeneration]);

  const signOut = useCallback(async (): Promise<SignOutOutcome> => {
    const opGen = generationRef.current;
    const opAccount = accountRef.current;
    const expectedCtx = opAccount
      ? { userId: opAccount.user.id, sessionId: opAccount.session.id }
      : lastUnconfirmedSignOutContextRef.current;
    const isRetryWithClearedAccount = opAccount === null && expectedCtx !== null;
    const opEpoch = ++epochRef.current;

    signOutInFlightCountRef.current += 1;
    let res;
    try {
      res = await authApi.signOut({
        expectedContext: expectedCtx,
        expectedGeneration: opGen,
        allowClearedContext: isRetryWithClearedAccount,
      });
    } finally {
      signOutInFlightCountRef.current = Math.max(0, signOutInFlightCountRef.current - 1);
    }

    // If another auth transition occurred while this sign-out was in flight,
    // never clear state, display a warning, navigate, or broadcast over the newer session.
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

    // Only HTTP 401 authoritatively establishes the session is already invalid.
    // HTTP 403 (e.g. origin/CSRF rejection), 409 mismatch, 429, 5xx, and network
    // failures MUST remain unconfirmed.
    if (res.status === 401) {
      signOutUnconfirmedRef.current = false;
      lastUnconfirmedSignOutContextRef.current = null;
      setSignOutWarning(null);
      clearAccount({ broadcast: "signed-out" });
      return { outcome: "already_invalid" };
    }

    // Clear protected client data locally so private info cannot remain exposed,
    // while honestly informing the user that server-side sign-out was NOT confirmed.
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
        applyUnauthenticated(res.message ?? "Unable to verify session status right now.");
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
      // Clear local protected state immediately, then revalidate cleanly.
      epochRef.current += 1;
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
  }, [bumpGeneration, refresh]);

  // Bounded session revalidation on tab focus / visibility return (no polling).
  // Never run while a sign-out is in flight or unconfirmed so focus events cannot
  // silently resurrect a session or dismiss the unconfirmed sign-out warning.
  useEffect(() => {
    const maybeRevalidate = () => {
      if (document.visibilityState === "hidden") return;
      if (signOutInFlightCountRef.current > 0) return;
      if (signOutUnconfirmedRef.current) return;
      if (Date.now() - lastRevalidateAtRef.current < REVALIDATE_MIN_INTERVAL_MS) return;
      void refresh();
    };
    window.addEventListener("focus", maybeRevalidate);
    document.addEventListener("visibilitychange", maybeRevalidate);
    return () => {
      window.removeEventListener("focus", maybeRevalidate);
      document.removeEventListener("visibilitychange", maybeRevalidate);
    };
  }, [refresh]);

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
