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

// Keep the latest native deferred install prompt strictly in memory (never persisted)
// and capture browser events at application level so navigating between `/`,
// `/app/dashboard`, `/app`, auth routes, and `/settings` retains install availability.
let deferredPromptRef: BeforeInstallPromptEvent | null = null;
let appInstalledInSession = false;
let installOutcome: PwaInstallOutcome = "idle";
let installErrorMessage: string | null = null;
let promptInFlight = false;
let listenersInitialized = false;
const promptSubscribers = new Set<() => void>();

function notifyPromptSubscribers() {
  for (const cb of promptSubscribers) {
    cb();
  }
}

function handleBeforeInstallPrompt(event: Event) {
  const promptEvent = event as BeforeInstallPromptEvent;
  if (typeof promptEvent.prompt !== "function") return;
  event.preventDefault();
  if (appInstalledInSession) return;
  deferredPromptRef = promptEvent;
  installOutcome = "idle";
  installErrorMessage = null;
  notifyPromptSubscribers();
}

function handleAppInstalled() {
  deferredPromptRef = null;
  appInstalledInSession = true;
  promptInFlight = false;
  installOutcome = "accepted";
  installErrorMessage = null;
  notifyPromptSubscribers();
}

/**
 * Idempotently registers application-level `beforeinstallprompt` and `appinstalled`
 * listeners once per document lifecycle (safe under React StrictMode and multiple mounts).
 */
export function initPwaInstallListeners(): void {
  if (typeof window === "undefined" || listenersInitialized) return;
  listenersInitialized = true;
  window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
  window.addEventListener("appinstalled", handleAppInstalled);
}

/** Reset helper strictly for unit test isolation. */
export function __resetPwaPromptStateForTests(): void {
  if (typeof window !== "undefined" && listenersInitialized) {
    window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.removeEventListener("appinstalled", handleAppInstalled);
  }
  listenersInitialized = false;
  deferredPromptRef = null;
  appInstalledInSession = false;
  installOutcome = "idle";
  installErrorMessage = null;
  promptInFlight = false;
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
  const [outcome, setOutcome] = useState<PwaInstallOutcome>(() => installOutcome);
  const [errorMessage, setErrorMessage] = useState<string | null>(() => installErrorMessage);

  useEffect(() => {
    if (typeof window === "undefined") return;

    // Ensure listeners exist even if a component mounts in isolation (no-op after bootstrap).
    initPwaInstallListeners();

    const syncFromModule = () => {
      setHasDeferredPrompt(deferredPromptRef !== null && !appInstalledInSession);
      setInstalled(appInstalledInSession);
      setOutcome(installOutcome);
      setErrorMessage(installErrorMessage);
    };
    promptSubscribers.add(syncFromModule);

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
      if (mq) {
        mq.removeEventListener("change", onDisplayModeChange);
      }
    };
  }, []);

  const triggerInstall = useCallback(async () => {
    const promptEvent = deferredPromptRef;
    if (!promptEvent || promptInFlight || appInstalledInSession || isStandalone) return;
    // Clear single-use deferred prompt reference and guard against concurrent invocations.
    promptInFlight = true;
    deferredPromptRef = null;
    installOutcome = "prompting";
    installErrorMessage = null;
    notifyPromptSubscribers();

    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice.outcome === "accepted") {
        // Wait for `appinstalled` to confirm actual installation; record prompt acceptance cleanly.
        installOutcome = "accepted";
      } else {
        installOutcome = "dismissed";
      }
    } catch {
      installOutcome = "error";
      installErrorMessage =
        "Installation could not be started. You can continue using SaveDue here.";
    } finally {
      promptInFlight = false;
      notifyPromptSubscribers();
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
