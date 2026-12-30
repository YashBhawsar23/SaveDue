import { APP_DISPLAY_NAME } from "@saved-resources/shared/constants";
import { useAuth } from "../auth-hooks.js";
import { Alert } from "../components/ui/Alert.js";
import { Badge } from "../components/ui/Badge.js";
import { buttonClassName } from "../components/ui/button-styles.js";
import { IconChevronLeft, IconShield } from "../components/ui/Icons.js";
import { Link } from "../router.js";

const CARD_CLASS =
  "rounded-2xl border-2 border-ink/20 bg-surface p-5 shadow-[3px_3px_0_0_rgba(33,25,21,0.08)] sm:p-6";

/**
 * Lightweight installation, permissions, update, and privacy guide for the
 * SaveDue Manifest V3 browser extension.
 */
export function ExtensionGuidePage() {
  const { status } = useAuth();
  const backTarget = status === "authenticated" ? "/settings" : "/";
  const backLabel = status === "authenticated" ? "Back to Account Settings" : "Back to home";

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header className="space-y-3">
        <Link
          to={backTarget}
          className="inline-flex items-center gap-1 rounded text-sm font-medium text-ink-secondary hover:text-ink"
        >
          <IconChevronLeft />
          <span>{backLabel}</span>
        </Link>

        <div className="flex flex-wrap items-center gap-2.5">
          <h1
            tabIndex={-1}
            className="font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl"
          >
            {APP_DISPLAY_NAME} Browser Extension
          </h1>
          <Badge tone="neutral">Manifest V3 · v1.0.0</Badge>
        </div>

        <p className="text-sm leading-relaxed text-ink-secondary">
          Capture the active webpage or any right-clicked link directly into SaveDue without copying
          URLs. All authentication and saving happen inside SaveDue&rsquo;s regular secure window.
        </p>
      </header>

      <Alert tone="info" title="Manual installation package">
        <p>
          The SaveDue extension is distributed as a downloadable ZIP archive for manual{" "}
          <strong>Load unpacked</strong> installation in Chromium desktop browsers. No extension
          store account is required, and no download link is published until a release package is
          approved.
        </p>
      </Alert>

      <section aria-labelledby="ext-features-heading" className={CARD_CLASS}>
        <h2 id="ext-features-heading" className="text-base font-semibold text-ink">
          What the extension does
        </h2>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-secondary">
          <li>
            <strong>Toolbar popup:</strong> Shows the current page title and URL preview with{" "}
            <strong>Save to SaveDue</strong> and <strong>Open my library</strong> actions.
          </li>
          <li>
            <strong>Right-click menus:</strong> Adds <em>Save current page to SaveDue</em> and{" "}
            <em>Save link to SaveDue</em> (saves the hyperlink target, not the surrounding page).
          </li>
          <li>
            <strong>First-party capture window:</strong> Opens SaveDue with the link prefilled so
            you can add a private note, category, tags, or revisit reminder and confirm before
            saving.
          </li>
          <li>
            <strong>Zero background tracking:</strong> Runs no content scripts, stores no passwords
            or cookies, and makes no network requests outside SaveDue.
          </li>
        </ul>
      </section>

      <section aria-labelledby="ext-browsers-heading" className={CARD_CLASS}>
        <h2 id="ext-browsers-heading" className="text-base font-semibold text-ink">
          Supported browsers
        </h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-border bg-bg p-3.5">
            <p className="text-sm font-semibold text-ink">Google Chrome</p>
            <p className="mt-1 text-xs text-ink-secondary">
              Desktop Chromium MV3 (v116+). Manage via <code>chrome://extensions</code>.
            </p>
          </div>
          <div className="rounded-xl border border-border bg-bg p-3.5">
            <p className="text-sm font-semibold text-ink">Microsoft Edge</p>
            <p className="mt-1 text-xs text-ink-secondary">
              Desktop Chromium MV3 (v116+). Manage via <code>edge://extensions</code>.
            </p>
          </div>
          <div className="rounded-xl border border-border bg-bg p-3.5">
            <p className="text-sm font-semibold text-ink">Brave</p>
            <p className="mt-1 text-xs text-ink-secondary">
              Desktop Chromium MV3 (v116+). Manage via <code>brave://extensions</code>.
            </p>
          </div>
        </div>
        <p className="mt-3 text-xs text-ink-muted">
          Firefox, Safari, and mobile browser extensions are not supported in this release.
        </p>
      </section>

      <section aria-labelledby="ext-install-heading" className={CARD_CLASS}>
        <h2 id="ext-install-heading" className="text-base font-semibold text-ink">
          How to install manually
        </h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-ink-secondary">
          <li>Download the versioned SaveDue extension ZIP and verify its SHA-256 checksum.</li>
          <li>
            Extract the archive into a permanent folder you will not delete (for example{" "}
            <code>Documents/SaveDue-Extension</code>). Make sure <code>manifest.json</code> sits at
            the top level of that folder.
          </li>
          <li>
            Open your browser&rsquo;s extension page (<code>chrome://extensions</code>,{" "}
            <code>edge://extensions</code>, or <code>brave://extensions</code>).
          </li>
          <li>
            Turn on <strong>Developer mode</strong>.
          </li>
          <li>
            Click <strong>Load unpacked</strong> and select the extracted folder containing{" "}
            <code>manifest.json</code>.
          </li>
          <li>Pin SaveDue to the browser toolbar for quick access.</li>
        </ol>
      </section>

      <section aria-labelledby="ext-permissions-heading" className={CARD_CLASS}>
        <div className="flex items-center gap-2">
          <IconShield className="h-4 w-4 text-accent" />
          <h2 id="ext-permissions-heading" className="text-base font-semibold text-ink">
            Permissions &amp; privacy
          </h2>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border text-xs font-semibold tracking-wide text-ink-muted uppercase">
                <th className="py-2 pr-4">Permission</th>
                <th className="py-2">Purpose</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70 text-ink-secondary">
              <tr>
                <td className="py-2.5 pr-4 font-mono text-xs font-semibold text-ink">activeTab</td>
                <td className="py-2.5">
                  Reads the active tab&rsquo;s title and URL only when you click the SaveDue toolbar
                  icon.
                </td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-mono text-xs font-semibold text-ink">
                  contextMenus
                </td>
                <td className="py-2.5">
                  Adds right-click menu options for saving the current page or a selected hyperlink.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-ink-muted">
          SaveDue does <strong>not</strong> request access to all websites, cookies, browsing
          history, clipboard contents, tab lists, or scripts injected into webpages. Captured links
          are passed in a URL fragment (<code>#url=…</code>) and removed promptly from the address
          bar once loaded. Note that browsers may still keep the initial navigation URL in local
          browser history until cleared.
        </p>
      </section>

      <section aria-labelledby="ext-update-heading" className={CARD_CLASS}>
        <h2 id="ext-update-heading" className="text-base font-semibold text-ink">
          Updating, uninstalling &amp; limitations
        </h2>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-secondary">
          <li>
            <strong>Manual updates:</strong> Unpacked extensions do not auto-update from a store.
            Download the newest release ZIP, verify its SHA-256 checksum, replace the files in your
            extension folder, and click the <strong>Reload</strong> icon on your browser&rsquo;s
            extensions page.
          </li>
          <li>
            <strong>Uninstalling:</strong> Open your browser&rsquo;s extensions page and click{" "}
            <strong>Remove</strong> next to SaveDue.
          </li>
          <li>
            <strong>Limitations:</strong> System pages (<code>chrome://</code>, <code>edge://</code>
            , <code>brave://</code>, <code>file://</code>, etc.) and SaveDue account/auth pages
            cannot be captured. Work or school managed browsers may restrict Developer Mode or
            unpacked extensions.
          </li>
        </ul>
      </section>

      <div className="flex flex-wrap gap-3">
        <Link
          to={status === "authenticated" ? "/app/dashboard" : "/"}
          className={buttonClassName({ variant: "secondary" })}
        >
          {status === "authenticated" ? "Go to Dashboard" : "Return home"}
        </Link>
      </div>
    </div>
  );
}

export default ExtensionGuidePage;
