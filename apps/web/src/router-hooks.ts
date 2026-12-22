import { createContext, useContext } from "react";

export interface RouterLocation {
  pathname: string;
  search: string;
}

export interface RouterContextValue {
  location: RouterLocation;
  navigate: (to: string, options?: { replace?: boolean; bypassDirty?: boolean }) => void;
}

export const RouterContext = createContext<RouterContextValue | null>(null);

export function useRouter(): RouterContextValue {
  const ctx = useContext(RouterContext);
  if (!ctx) {
    throw new Error("useRouter must be used inside RouterProvider");
  }
  return ctx;
}
