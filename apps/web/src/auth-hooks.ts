import { createContext, useContext } from "react";
import type { MePayload } from "./api.js";

export type AuthStatus = "loading" | "authenticated" | "unauthenticated";

export type AuthBroadcastEvent = "signed-out" | "signed-in" | "account-deleted" | "session-revoked";

export interface SignOutOutcome {
  outcome: "confirmed" | "already_invalid" | "stale" | "failed";
  message?: string;
}

export interface AuthContextValue {
  status: AuthStatus;
  account: MePayload | null;
  error: string | null;
  /** Strictly increasing generation incremented on every login, logout, deletion, or switch. */
  sessionGeneration: number;
  /** True only if the captured generation (and optional user/session IDs) is still active. */
  isCurrentSession: (generation: number, userId?: string, sessionId?: string) => boolean;
  /** Non-sensitive sign-out status notice when a previous sign-out could not be confirmed. */
  signOutWarning: string | null;
  clearSignOutWarning: () => void;
  /** Remaining Retry-After cooldown seconds before background revalidation may retry (0 when ready). */
  retryCooldownSeconds: number;
  refresh: (options?: {
    broadcastOnSignIn?: boolean;
    mode?: "revalidate" | "establish";
  }) => Promise<MePayload | null>;
  clearAccount: (options?: { broadcast?: AuthBroadcastEvent }) => void;
  setAccount: (
    payload: MePayload,
    options?: { newGeneration?: boolean; broadcast?: boolean },
  ) => void;
  signOut: () => Promise<SignOutOutcome>;
  handleContextMismatch: () => void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
