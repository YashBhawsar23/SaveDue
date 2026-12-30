import { useAuth } from "../../auth-hooks.js";
import { isAuthenticatedWorkspaceRoute, usePwaUpdate } from "../../lib/pwa.js";
import { useRouter } from "../../router-hooks.js";
import { Button } from "../ui/Button.js";

/**
 * Compact, dismissible update notification placed in normal document flow so it
 * never overlaps the floating Quick Save panel, mobile drawers, or active forms.
 *
 * Visibility policy:
 * - Never displayed on the public homepage (`/`) or unauthenticated auth pages.
 * - Displayed inside authenticated workspace routes (`/app*`, `/settings*`) only
 *   when a genuine waiting service worker update exists.
 */
export function PwaUpdateBanner() {
  const { status } = useAuth();
  const { location } = useRouter();
  const { updateAvailable, dismiss } = usePwaUpdate();

  const inWorkspace =
    status === "authenticated" && isAuthenticatedWorkspaceRoute(location.pathname);

  if (!updateAvailable || !inWorkspace) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="border-b-2 border-ink bg-brand-yellow-soft px-4 py-2.5 text-ink"
    >
      <div className="mx-auto flex max-w-7xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm font-medium text-ink">
          A new version of SaveDue is available. Save your work, then close all SaveDue tabs and
          reopen to update.
        </p>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-label="Dismiss update notice"
            onClick={dismiss}
          >
            Dismiss
          </Button>
        </div>
      </div>
    </div>
  );
}
