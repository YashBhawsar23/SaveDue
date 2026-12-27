import { Component, useEffect, type ErrorInfo, type ReactNode } from "react";
import {
  clearChunkReloadGuard,
  isDynamicImportError,
  trySingleChunkReload,
} from "./route-boundary-utils.js";

interface RouteBoundaryProps {
  resetKey: string;
  children: ReactNode;
}

interface RouteBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
  reloading: boolean;
}

/**
 * Route-scoped error and dynamic-import recovery boundary.
 * Handles stale chunk errors after deployments with at most ONE bounded reload
 * per session tab so infinite reload loops are impossible.
 */
export class RouteBoundary extends Component<RouteBoundaryProps, RouteBoundaryState> {
  override state: RouteBoundaryState = { hasError: false, isChunkError: false, reloading: false };

  static getDerivedStateFromError(error: unknown): RouteBoundaryState {
    return {
      hasError: true,
      isChunkError: isDynamicImportError(error),
      reloading: false,
    };
  }

  override componentDidCatch(error: Error, _info: ErrorInfo): void {
    if (isDynamicImportError(error) && trySingleChunkReload()) {
      this.setState({ reloading: true });
    }
  }

  override componentDidUpdate(prevProps: RouteBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, isChunkError: false, reloading: false });
    }
  }

  override render(): ReactNode {
    if (this.state.reloading) {
      return (
        <div
          role="status"
          aria-live="polite"
          className="py-16 text-center text-sm text-ink-secondary"
        >
          Refreshing to the latest version...
        </div>
      );
    }

    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="mx-auto flex max-w-md flex-col items-center gap-4 rounded-xl border border-border bg-surface p-6 text-center sm:p-8"
        >
          <h1 className="text-xl font-semibold text-ink">
            {this.state.isChunkError ? "Page update available" : "Unable to display this page"}
          </h1>
          <p className="text-sm leading-relaxed text-ink-secondary">
            {this.state.isChunkError
              ? "A newer version of SaveDue may have been deployed, or the connection dropped while loading this view. Reload to continue."
              : "Something went wrong while loading this view. Reload the page or return home."}
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => {
                clearChunkReloadGuard();
                window.location.reload();
              }}
              className="min-h-[40px] rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-ink hover:opacity-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Reload page
            </button>
            <a
              href="/"
              className="inline-flex min-h-[40px] items-center rounded-lg border border-border-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Go home
            </a>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

/**
 * Accessible suspense fallback displayed while a lazy route chunk downloads.
 * Reserves vertical space to minimize layout shift and avoids flashing distracting spinners.
 * Keep the live-region status element OUTSIDE any `aria-busy="true"` subtree so assistive
 * technology announces status text promptly without deferring it until loading completes.
 */
export function RouteLoadingFallback({
  label = "Loading page...",
  minHeightClass = "min-h-[240px]",
}: {
  label?: string;
  minHeightClass?: string;
}) {
  return (
    <div
      className={`flex ${minHeightClass} flex-col items-center justify-center gap-3 py-12 text-center`}
    >
      <div aria-busy="true" className="flex items-center justify-center">
        <span
          aria-hidden="true"
          className="h-6 w-6 animate-spin rounded-full border-2 border-border-strong border-t-accent motion-reduce:animate-none"
        />
      </div>
      <p role="status" aria-live="polite" className="text-sm font-medium text-ink-secondary">
        {label}
      </p>
    </div>
  );
}

/**
 * Ensures keyboard/screen-reader focus moves to `main h1` after a lazy route
 * chunk finishes mounting (since the router effect may run before Suspense resolves).
 */
export function RouteContentFocus({
  pathname,
  children,
}: {
  pathname: string;
  children: ReactNode;
}) {
  useEffect(() => {
    clearChunkReloadGuard();
    const heading = document.querySelector("main h1");
    if (heading instanceof HTMLElement && document.activeElement !== heading) {
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
  }, [pathname]);

  return <>{children}</>;
}
