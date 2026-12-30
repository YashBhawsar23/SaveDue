import { useState } from "react";
import { useAuth } from "../../auth-hooks.js";
import { isAuthenticatedWorkspaceRoute, usePwaUpdate } from "../../lib/pwa.js";
import type { DiscardConfirmationSnapshot } from "../../lib/pwa-update-safety.js";
import { useRouter } from "../../router-hooks.js";
import { Button } from "../ui/Button.js";
import { ConfirmDialog } from "../ui/Modal.js";

/**
 * Compact, non-blocking update notification placed in normal document flow so it
 * never overlaps the floating Quick Save panel, mobile drawers, or active forms.
 *
 * Visibility policy:
 * - Never displayed on the public homepage (`/`) or unauthenticated auth pages.
 * - Displayed inside authenticated workspace routes (`/app*`, `/settings*`) only
 *   when a waiting update cannot safely activate automatically.
 */
export function PwaUpdateBanner() {
  const { status } = useAuth();
  const { location } = useRouter();
  const { updateAvailable, updating, updateMessage, updateNow, dismiss } = usePwaUpdate();
  const [discardSnapshot, setDiscardSnapshot] = useState<DiscardConfirmationSnapshot | null>(null);

  const inWorkspace =
    status === "authenticated" && isAuthenticatedWorkspaceRoute(location.pathname);

  if (!updateAvailable || !inWorkspace) return null;

  const handleUpdateNow = async () => {
    const result = await updateNow();
    if (result.outcome === "confirm_discard") {
      setDiscardSnapshot(result.discardSnapshot);
    }
  };

  const handleConfirmDiscard = async () => {
    const snapshot = discardSnapshot;
    setDiscardSnapshot(null);
    if (!snapshot) return;
    const result = await updateNow({ allowDiscardLocal: true, discardSnapshot: snapshot });
    if (result.outcome === "confirm_discard") {
      setDiscardSnapshot(result.discardSnapshot);
    }
  };

  return (
    <>
      <div
        role="status"
        aria-live="polite"
        className="border-b-2 border-ink bg-brand-yellow-soft px-4 py-2.5 text-ink"
      >
        <div className="mx-auto flex max-w-7xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink">
              A new version of SaveDue is available. Save any unfinished work before updating.
            </p>
            {updateMessage ? (
              <p className="mt-1 text-xs font-medium text-ink-secondary">{updateMessage}</p>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={updating}
              onClick={() => void handleUpdateNow()}
            >
              Update now
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={updating}
              onClick={dismiss}
            >
              Later
            </Button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={discardSnapshot !== null}
        title="Discard unsaved work and update?"
        description="You have unsaved changes in this tab. Updating now will discard them and reload SaveDue."
        confirmLabel="Discard and update"
        cancelLabel="Cancel"
        destructive
        busy={updating}
        onCancel={() => setDiscardSnapshot(null)}
        onConfirm={() => void handleConfirmDiscard()}
      />
    </>
  );
}
