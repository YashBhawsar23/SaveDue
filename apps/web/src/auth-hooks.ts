import { createContext, useContext } from "react";
import type { MePayload } from "./api.js";

export type AuthStatus = "loading" | "authenticated" | "unauthenticated";

export interface AuthContextValue {
  status: AuthStatus;
  account: MePayload | null;
  error: string | null;
  refresh: () => Promise<MePayload | null>;
  clearAccount: () => void;
  setAccount: (payload: MePayload) => void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
