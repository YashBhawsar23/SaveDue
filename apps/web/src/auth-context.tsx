import { useCallback, useEffect, useState, type ReactNode } from "react";
import { authApi, type MePayload } from "./api.js";
import { AuthContext, type AuthStatus } from "./auth-hooks.js";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [account, setAccountState] = useState<MePayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<MePayload | null> => {
    setError(null);
    const res = await authApi.getMe();
    if (res.ok && res.data) {
      setAccountState(res.data);
      setStatus("authenticated");
      return res.data;
    }
    if (res.status === 401 || res.status === 403) {
      setAccountState(null);
      setStatus("unauthenticated");
      return null;
    }
    setAccountState(null);
    setStatus("unauthenticated");
    setError(res.message ?? "Unable to verify session status right now.");
    return null;
  }, []);

  const clearAccount = useCallback(() => {
    setAccountState(null);
    setStatus("unauthenticated");
    setError(null);
  }, []);

  const setAccount = useCallback((payload: MePayload) => {
    setAccountState(payload);
    setStatus("authenticated");
    setError(null);
  }, []);

  useEffect(() => {
    let active = true;
    void authApi.getMe().then((res) => {
      if (!active) return;
      if (res.ok && res.data) {
        setAccountState(res.data);
        setStatus("authenticated");
        setError(null);
      } else if (res.status === 401 || res.status === 403) {
        setAccountState(null);
        setStatus("unauthenticated");
        setError(null);
      } else {
        setAccountState(null);
        setStatus("unauthenticated");
        setError(res.message ?? "Unable to verify session status right now.");
      }
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <AuthContext.Provider value={{ status, account, error, refresh, clearAccount, setAccount }}>
      {children}
    </AuthContext.Provider>
  );
}
