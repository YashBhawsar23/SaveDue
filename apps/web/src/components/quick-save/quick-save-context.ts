import { createContext, useContext } from "react";
import type { ResourceDetail } from "../../lib/resources-api.js";

/**
 * Callback registered by the single live `UserQueryProvider` inside `ProtectedShell`
 * so floating Quick Save updates and invalidates existing caches without creating a
 * second QueryClient or loading `@tanstack/react-query` on the signed-out homepage.
 */
export type QuickSaveCacheInvalidator = (
  created: ResourceDetail,
  userId: string,
  capturedGen: number,
) => Promise<void> | void;

export interface QuickSaveBridgeValue {
  registerCacheInvalidator: (token: symbol, fn: QuickSaveCacheInvalidator) => void;
  unregisterCacheInvalidator: (token: symbol) => void;
  notifyResourceCreated: (
    created: ResourceDetail,
    userId: string,
    capturedGen: number,
  ) => Promise<void>;
  setOverlayOpen: (token: symbol, open: boolean) => void;
  overlayOpen: boolean;
}

const noop = () => {};

export const QuickSaveBridgeContext = createContext<QuickSaveBridgeValue>({
  registerCacheInvalidator: noop,
  unregisterCacheInvalidator: noop,
  notifyResourceCreated: async () => {},
  setOverlayOpen: noop,
  overlayOpen: false,
});

export function useQuickSaveBridge(): QuickSaveBridgeValue {
  return useContext(QuickSaveBridgeContext);
}

const SUPPRESSED_EXACT_ROUTES = new Set([
  "/sign-in",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/verify-email-pending",
  "/account-deleted",
  "/unsubscribe",
  "/settings/delete-account",
  "/app/resources/new",
  "/capture",
]);

const EDIT_RESOURCE_ROUTE_RE = /^\/app\/resources\/[^/]+\/edit$/;

/**
 * Routes where the floating Quick Save panel must not appear or compete with
 * dedicated authentication, destructive-action, or full resource-editing forms.
 * Note: root `/` IS eligible for authenticated visitors.
 */
export function isQuickSaveSuppressedRoute(pathname: string): boolean {
  const normalized = pathname || "/";
  return SUPPRESSED_EXACT_ROUTES.has(normalized) || EDIT_RESOURCE_ROUTE_RE.test(normalized);
}

export function isQuickSaveAutoOpenEligible(pathname: string): boolean {
  return !isQuickSaveSuppressedRoute(pathname);
}

/**
 * Returns true while any blocking modal dialog or inert root lock is active.
 */
export function hasActiveModalDialog(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.querySelector('[role="dialog"][aria-modal="true"]') ||
    document.getElementById("root")?.hasAttribute("inert"),
  );
}
