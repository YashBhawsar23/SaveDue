import { usePwaInstall } from "../../lib/pwa.js";
import { Badge } from "../ui/Badge.js";
import { Button } from "../ui/Button.js";

const CARD_CLASS =
  "rounded-2xl border border-ink/20 bg-surface p-5 shadow-[3px_3px_0_0_rgba(33,25,21,0.07)] sm:p-6";

/**
 * Discreet install button shown in the homepage footer only when the browser
 * explicitly exposes a native installation prompt and the app is not standalone.
 */
export function PwaInstallFooterButton() {
  const { canPromptInstall, outcome, triggerInstall } = usePwaInstall();

  if (!canPromptInstall) return null;

  return (
    <button
      type="button"
      onClick={() => void triggerInstall()}
      disabled={outcome === "prompting"}
      className="cursor-pointer font-semibold text-[#2441d5] underline decoration-[#2441d5]/40 underline-offset-4 hover:text-[#1c34ae] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2441d5]"
    >
      {outcome === "prompting" ? "Installing..." : "Install SaveDue"}
    </button>
  );
}

/**
 * Account settings card providing truthful, capability-gated installation
 * controls for desktop/Android browsers and manual instructions for iOS/iPadOS Safari.
 */
export function PwaInstallSettingsCard() {
  const {
    canPromptInstall,
    isStandalone,
    isIosSafari,
    installed,
    outcome,
    errorMessage,
    triggerInstall,
  } = usePwaInstall();

  return (
    <section aria-labelledby="pwa-install-heading" className={CARD_CLASS}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="pwa-install-heading" className="text-base font-semibold text-ink">
            Install SaveDue
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
            {isStandalone
              ? "SaveDue is running as an installed app on this device."
              : installed
                ? "SaveDue has been installed on this device. Open it from your app launcher or home screen."
                : canPromptInstall
                  ? "Add SaveDue to your device for quick access in its own window."
                  : isIosSafari
                    ? "Add SaveDue to your home screen for quick, app-like access on iPhone or iPad."
                    : "SaveDue works right in your browser. Install options appear automatically in supported browsers."}
          </p>
        </div>

        {isStandalone ? (
          <Badge tone="success">Installed mode</Badge>
        ) : installed ? (
          <Badge tone="success">Installed</Badge>
        ) : canPromptInstall ? (
          <Button
            variant="secondary"
            size="sm"
            loading={outcome === "prompting"}
            onClick={() => void triggerInstall()}
          >
            {outcome === "prompting" ? "Opening prompt..." : "Install SaveDue"}
          </Button>
        ) : null}
      </div>

      {isIosSafari && !isStandalone ? (
        <ol className="mt-4 list-decimal space-y-1.5 border-t border-border pt-4 pl-5 text-sm text-ink-secondary">
          <li>Tap the Share button in Safari.</li>
          <li>Select &ldquo;Add to Home Screen&rdquo;.</li>
          <li>Tap &ldquo;Add&rdquo; to launch SaveDue from your home screen.</li>
        </ol>
      ) : null}

      {outcome === "dismissed" && !canPromptInstall && !isStandalone ? (
        <p role="status" className="mt-3 text-xs text-ink-muted">
          Installation prompt dismissed. You can keep using SaveDue in your browser.
        </p>
      ) : null}

      {outcome === "accepted" && !installed && !isStandalone ? (
        <p role="status" className="mt-3 text-xs text-ink-muted">
          Installation accepted. Your browser will finish setting up the app shortcut.
        </p>
      ) : null}

      {errorMessage ? (
        <p role="alert" className="mt-3 text-xs text-danger">
          {errorMessage}
        </p>
      ) : null}
    </section>
  );
}
