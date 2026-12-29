import type { ReactNode } from "react";
import { UserQueryProvider } from "../../lib/query-client.js";
import { QuickSaveCacheBridge } from "../quick-save/QuickSaveCacheBridge.js";
import { AppShell } from "./AppShell.js";

/**
 * Lazy-loaded authenticated workspace shell combining `@tanstack/react-query`
 * and `AppShell` so public homepage and authentication visitors never download
 * workspace navigation or query-client code.
 */
export function ProtectedShell({
  sessionKey,
  userId,
  isOwner,
  children,
}: {
  sessionKey: string;
  userId: string;
  isOwner: boolean;
  children: ReactNode;
}) {
  return (
    <UserQueryProvider sessionKey={sessionKey} userId={userId} isOwner={isOwner}>
      <QuickSaveCacheBridge sessionKey={sessionKey} />
      <AppShell>{children}</AppShell>
    </UserQueryProvider>
  );
}

export default ProtectedShell;
