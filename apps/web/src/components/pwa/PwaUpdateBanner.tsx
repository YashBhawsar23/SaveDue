import { usePwaUpdate } from "../../lib/pwa.js";
import { IconClose } from "../ui/Icons.js";

/**
 * Calm, non-blocking update notification placed in normal document flow so it
 * never overlaps the floating Quick Save panel, mobile drawers, or active forms.
 */
export function PwaUpdateBanner() {
  const { updateAvailable, dismiss } = usePwaUpdate();

  if (!updateAvailable) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="border-b-2 border-ink bg-brand-yellow-soft px-4 py-2.5 text-ink"
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
        <p className="text-sm font-medium text-ink">
          A new version of SaveDue is ready. Save your work and reopen SaveDue to update.
        </p>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss update notice"
          className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-ink/25 bg-surface text-ink hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <IconClose className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
