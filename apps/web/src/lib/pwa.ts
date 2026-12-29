import { useCallback, useEffect, useState } from "react";

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  prompt: () => Promise<void>;
}

export type PwaInstallOutcome = "idle" | "prompting" | "accepted" | "dismissed" | "error";

export interface PwaInstallState {
  canPromptInstall: boolean;
  isStandalone: boolean;
  isIosSafari: boolean;
  installed: boolean;
  outcome: PwaInstallOutcome;
  errorMessage: string | null;
  triggerInstall: () => Promise<void>;
}

export interface PwaUpdateState {
  updateAvailable: boolean;
  dismiss: () => void;
}

// Keep the latest native deferred install prompt in memory only (never persisted)
// so navigating from `/` to `/settings` retains install availability cleanly.
let deferredPromptRef: BeforeInstallPromptEvent | null = null;
let appInstalledInSession = false;
const promptSubscribers = new Set<() => void>();

function notifyPromptSubscribers() {
  for (const cb of promptSubscribers) {
    cb();
  }
}

/** Reset helper strictly for unit test isolation. */
export function __resetPwaPromptStateForTests(): void {
  deferredPromptRef = null;
  appInstalledInSession = false;
  promptSubscribers.clear();
}

export function detectStandaloneMode(
  win: Pick<Window, "matchMedia" | "navigator"> | undefined = typeof window !== "undefined"
    ? window
    : undefined,
): boolean {
  if (!win) return false;
  try {
    if (
      typeof win.matchMedia === "function" &&
      win.matchMedia("(display-mode: standalone)").matches
    ) {
      return true;
    }
  } catch {
    // Ignore matchMedia errors on restricted environments.
  }
  const navWithStandalone = win.navigator as Navigator & { standalone?: boolean };
  return navWithStandalone.standalone === true;
}

export function detectIosSafari(
  nav:
    Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints"> | undefined = typeof navigator !==
  "undefined"
    ? navigator
    : undefined,
): boolean {
  if (!nav) return false;
  const ua = nav.userAgent || "";
  const isIosDevice =
    /iPhone|iPad|iPod/i.test(ua) || (nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1);
  if (!isIosDevice) return false;
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(ua);
  return isSafari;
}

export function canRegisterServiceWorker(options?: {
  isProd?: boolean;
  hasWindow?: boolean;
  isSecureContext?: boolean;
  hasServiceWorker?: boolean;
}): boolean {
  const isProd = options?.isProd ?? import.meta.env.PROD;
  const hasWindow = options?.hasWindow ?? typeof window !== "undefined";
  const isSecureContext =
    options?.isSecureContext ??
    (typeof window !== "undefined" ? Boolean(window.isSecureContext) : false);
  const hasServiceWorker =
    options?.hasServiceWorker ?? (typeof navigator !== "undefined" && "serviceWorker" in navigator);
  return Boolean(isProd && hasWindow && isSecureContext && hasServiceWorker);
}

/**
 * Registers SaveDue's static-only production service worker without blocking
 * initial render, routing, or authentication. Fails silently on unsupported
 * or restricted environments.
 */
export function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!canRegisterServiceWorker()) {
    return Promise.resolve(null);
  }

  const doRegister = () =>
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch(() => null);

  if (document.readyState === "complete") {
    return doRegister();
  }

  return new Promise((resolve) => {
    window.addEventListener(
      "load",
      () => {
        void doRegister().then(resolve);
      },
      { once: true },
    );
  });
}

export function usePwaInstall(): PwaInstallState {
  const [isStandalone, setIsStandalone] = useState<boolean>(() => detectStandaloneMode());
  const [isIosSafari] = useState<boolean>(() => detectIosSafari());
  const [hasDeferredPrompt, setHasDeferredPrompt] = useState<boolean>(
    () => deferredPromptRef !== null && !appInstalledInSession,
  );
  const [installed, setInstalled] = useState<boolean>(() => appInstalledInSession);
  const [outcome, setOutcome] = useState<PwaInstallOutcome>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const syncFromModule = () => {
      setHasDeferredPrompt(deferredPromptRef !== null && !appInstalledInSession);
      setInstalled(appInstalledInSession);
    };
    promptSubscribers.add(syncFromModule);

    const onBeforeInstallPrompt = (event: Event) => {
      const promptEvent = event as BeforeInstallPromptEvent;
      if (typeof promptEvent.prompt !== "function") return;
      event.preventDefault();
      deferredPromptRef = promptEvent;
      setOutcome("idle");
      setErrorMessage(null);
      notifyPromptSubscribers();
    };

    const onAppInstalled = () => {
      deferredPromptRef = null;
      appInstalledInSession = true;
      setOutcome("accepted");
      setErrorMessage(null);
      notifyPromptSubscribers();
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);

    let mq: MediaQueryList | null = null;
    const onDisplayModeChange = (event: MediaQueryListEvent) => {
      setIsStandalone(event.matches || detectStandaloneMode());
    };
    if (typeof window.matchMedia === "function") {
      try {
        mq = window.matchMedia("(display-mode: standalone)");
        mq.addEventListener("change", onDisplayModeChange);
      } catch {
        mq = null;
      }
    }

    syncFromModule();

    return () => {
      promptSubscribers.delete(syncFromModule);
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onAppInstalled);
      if (mq) {
        mq.removeEventListener("change", onDisplayModeChange);
      }
    };
  }, []);

  const triggerInstall = useCallback(async () => {
    const promptEvent = deferredPromptRef;
    if (!promptEvent || appInstalledInSession || isStandalone) return;
    // Clear single-use deferred prompt reference before awaiting user choice.
    deferredPromptRef = null;
    notifyPromptSubscribers();
    setOutcome("prompting");
    setErrorMessage(null);

    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice.outcome === "accepted") {
        // Wait for `appinstalled` to confirm actual installation; record prompt acceptance cleanly.
        setOutcome("accepted");
      } else {
        setOutcome("dismissed");
      }
    } catch {
      setOutcome("error");
      setErrorMessage("Installation could not be started. You can continue using SaveDue here.");
    }
  }, [isStandalone]);

  return {
    canPromptInstall: hasDeferredPrompt && !isStandalone && !installed,
    isStandalone,
    isIosSafari: isIosSafari && !isStandalone,
    installed,
    outcome,
    errorMessage,
    triggerInstall,
  };
}

/**
 * Observes waiting service worker updates safely without auto-activating or
 * reloading active clients (protecting unsaved forms, notes, and Quick Save drafts).
 */
export function usePwaUpdate(): PwaUpdateState {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof navigator === "undefined" ||
      !("serviceWorker" in navigator)
    ) {
      return;
    }

    let cancelled = false;
    const cleanups: Array<() => void> = [];

    const markUpdateReady = () => {
      if (!cancelled) {
        setUpdateAvailable(true);
      }
    };

    const watchInstallingWorker = (worker: ServiceWorker | null) => {
      if (!worker) return;
      const onStateChange = () => {
        if (worker.state === "installed" && navigator.serviceWorker.controller) {
          markUpdateReady();
        }
      };
      worker.addEventListener("statechange", onStateChange);
      cleanups.push(() => worker.removeEventListener("statechange", onStateChange));
      onStateChange();
    };

    const attachRegistration = (registration: ServiceWorkerRegistration | undefined) => {
      if (!registration || cancelled) return;
      if (registration.waiting && navigator.serviceWorker.controller) {
        markUpdateReady();
      }
      if (registration.installing) {
        watchInstallingWorker(registration.installing);
      }
      const onUpdateFound = () => {
        watchInstallingWorker(registration.installing);
      };
      registration.addEventListener("updatefound", onUpdateFound);
      cleanups.push(() => registration.removeEventListener("updatefound", onUpdateFound));
    };

    navigator.serviceWorker
      .getRegistration("/")
      .then((reg) => attachRegistration(reg))
      .catch(() => {});

    return () => {
      cancelled = true;
      for (const cleanup of cleanups) {
        cleanup();
      }
    };
  }, []);

  const dismiss = useCallback(() => {
    setDismissed(true);
  }, []);

  return {
    updateAvailable: updateAvailable && !dismissed,
    dismiss,
  };
}
