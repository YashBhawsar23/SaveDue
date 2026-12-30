import { createContext, useContext } from "react";

export interface RouterLocation {
  pathname: string;
  search: string;
  hash: string;
  /** Opaque client-only session scope marker attached to history entries (never a credential). */
  historyScope: string | null;
}

export interface RouterContextValue {
  location: RouterLocation;
  navigate: (
    to: string,
    options?: { replace?: boolean; bypassDirty?: boolean; searchScope?: string | null },
  ) => void;
  setActiveSearchScope: (scope: string | null) => void;
}

export const RouterContext = createContext<RouterContextValue | null>(null);

export function useRouter(): RouterContextValue {
  const ctx = useContext(RouterContext);
  if (!ctx) {
    throw new Error("useRouter must be used inside RouterProvider");
  }
  return ctx;
}
