import { useCallback, useEffect, useState } from "react";
import {
  commitLocalUpdateReservation,
  getLocalUpdateSafety,
  matchesDiscardConfirmationSnapshot,
  releaseLocalUpdateReservation,
  reserveLocalUpdateActivation,
  setUpdateReservationCancelHandler,
  subscribeUpdateSafety,
  type CancelReservationContext,
  type DiscardConfirmationSnapshot,
} from "./pwa-update-safety.js";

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

export type PwaUpdateBlockedReason =
  | "local_dirty"
  | "local_busy"
  | "clients_blocked"
  | "client_unresponsive"
  | "clients_changed"
  | "already_activating"
  | "cancelled"
  | "unsupported"
  | null;

export type PwaUpdateNowResult =
  | { outcome: "activating" }
  | { outcome: "confirm_discard"; discardSnapshot: DiscardConfirmationSnapshot }
  | { outcome: "busy" }
  | { outcome: "blocked_other_tabs"; reason: PwaUpdateBlockedReason }
  | { outcome: "unavailable" };

export interface PwaUpdateState {
  updateAvailable: boolean;
  blockedReason: PwaUpdateBlockedReason;
  updating: boolean;
  updateMessage: string | null;
  updateNow: (options?: {
    allowDiscardLocal?: boolean;
    discardSnapshot?: DiscardConfirmationSnapshot;
  }) => Promise<PwaUpdateNowResult>;
  dismiss: () => void;
}

export const UPDATE_PROTOCOL_VERSION = 2;
const RELOADED_VERSION_STORAGE_KEY = "savedue-sw-reloaded-version";
const GET_VERSION_TIMEOUT_MS = 1_000;
const ACTIVATE_REQUEST_TIMEOUT_MS = 5_000;
const AUTO_RETRY_DEBOUNCE_MS = 500;

export function isAuthenticatedWorkspaceRoute(pathname: string): boolean {
  return (
    pathname === "/app" ||
    pathname.startsWith("/app/") ||
    pathname === "/settings" ||
    pathname.startsWith("/settings/")
  );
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

// Update coordinator state (strictly in memory except the non-sensitive 16-hex
// public build version written to sessionStorage solely to prevent reload loops).
let updateCoordinatorInitialized = false;
let hadControllerOnBoot = false;
let runningBuildVersion: string | null = null;
let hasReloadedForUpdate = false;
let deferredReloadPending = false;
let confirmedDiscardReloadSnapshot: DiscardConfirmationSnapshot | null = null;
let reloadTargetVersion: string | null = null;
let waitingWorkerRef: ServiceWorker | null = null;
let waitingWorkerStateCleanup: (() => void) | null = null;
let waitingVersionRef: string | null = null;
let waitingAvailable = false;
let dismissedVersion: string | null = null;
let blockedReasonState: PwaUpdateBlockedReason = null;
let activationRequestInFlight = false;
let autoRetryTimer: ReturnType<typeof setTimeout> | null = null;
let updateRequestCounter = 0;
let lastAutoAttemptAt = 0;
const updateCleanups: Array<() => void> = [];
const updateSubscribers = new Set<() => void>();
let reloadExecutor: () => void = () => {
  if (typeof window !== "undefined") {
    window.location.reload();
  }
};

function notifyUpdateSubscribers() {
  for (const cb of updateSubscribers) {
    cb();
  }
}

function nextRequestId(): string {
  updateRequestCounter += 1;
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${crypto.randomUUID()}-${updateRequestCounter}`;
  }
  return `req-${Date.now()}-${updateRequestCounter}`;
}

function readReloadedVersionGuard(): string | null {
  try {
    return window.sessionStorage.getItem(RELOADED_VERSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeReloadedVersionGuard(version: string): void {
  try {
    window.sessionStorage.setItem(RELOADED_VERSION_STORAGE_KEY, version);
  } catch {
    // Ignore storage access restrictions (e.g. private browsing modes).
  }
}

function mapSwBlockedReason(reason: unknown): PwaUpdateBlockedReason {
  switch (reason) {
    case "clients_blocked":
      return "clients_blocked";
    case "client_unresponsive":
      return "client_unresponsive";
    case "clients_changed":
      return "clients_changed";
    case "already_activating":
      return "already_activating";
    case "cancelled":
      return "cancelled";
    default:
      return "unsupported";
  }
}

function queryWorkerVersion(worker: ServiceWorker): Promise<string | null> {
  if (typeof worker.postMessage !== "function" || typeof MessageChannel === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    let channel: MessageChannel | null = null;
    const finish = (version: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (channel) {
        try {
          channel.port1.onmessage = null;
          channel.port1.close();
        } catch {
          // Ignore close errors.
        }
      }
      resolve(version);
    };
    const timer = setTimeout(() => finish(null), GET_VERSION_TIMEOUT_MS);
    try {
      channel = new MessageChannel();
      channel.port1.onmessage = (ev) => {
        const version =
          ev.data && typeof ev.data === "object" && typeof ev.data.version === "string"
            ? ev.data.version
            : null;
        finish(version && version.length > 0 ? version : null);
      };
      worker.postMessage({ type: "GET_VERSION" }, [channel.port2]);
    } catch {
      finish(null);
    }
  });
}

function clearWaitingWorkerState(options?: {
  clearDismissed?: boolean;
  preserveDeferredReload?: boolean;
}) {
  if (waitingWorkerStateCleanup) {
    waitingWorkerStateCleanup();
    waitingWorkerStateCleanup = null;
  }
  waitingWorkerRef = null;
  waitingVersionRef = null;
  if (!options?.preserveDeferredReload || !deferredReloadPending) {
    waitingAvailable = false;
    blockedReasonState = null;
    deferredReloadPending = false;
  }
  confirmedDiscardReloadSnapshot = null;
  if (autoRetryTimer !== null) {
    clearTimeout(autoRetryTimer);
    autoRetryTimer = null;
  }
  if (options?.clearDismissed) {
    dismissedVersion = null;
  }
  notifyUpdateSubscribers();
}

function sendCancelMessageToWorker(
  worker: ServiceWorker | null | undefined,
  requestId: string,
  targetVersion: string,
): boolean {
  if (!worker || typeof worker.postMessage !== "function") return false;
  try {
    worker.postMessage({
      type: "SAVEDUE_CANCEL_UPDATE_RESERVATION",
      protocolVersion: UPDATE_PROTOCOL_VERSION,
      targetVersion,
      requestId,
    });
    return true;
  } catch {
    return false;
  }
}

function sendCancelReservationToWorker(context: CancelReservationContext): void {
  const { requestId, targetVersion, sourceWorker } = context;
  let sent = sendCancelMessageToWorker(sourceWorker, requestId, targetVersion);

  // Fallback for siblings whose probe event lacked a direct ServiceWorker reference:
  // use waitingWorkerRef only when it matches the reserved targetVersion, and also
  // look up the registration's waiting worker directly without relying on prior discovery.
  if (!sent && waitingWorkerRef && waitingVersionRef === targetVersion) {
    sent = sendCancelMessageToWorker(waitingWorkerRef, requestId, targetVersion);
  }
  if (
    !sent &&
    typeof navigator !== "undefined" &&
    typeof navigator.serviceWorker?.getRegistration === "function"
  ) {
    navigator.serviceWorker
      .getRegistration("/")
      .then((reg) => {
        if (reg?.waiting) {
          sendCancelMessageToWorker(reg.waiting, requestId, targetVersion);
        }
      })
      .catch(() => {});
  }
}

function sendActivationRequest(
  worker: ServiceWorker,
  targetVersion: string,
  requestId: string,
): Promise<{ ok: true } | { ok: false; reason: PwaUpdateBlockedReason }> {
  if (typeof worker.postMessage !== "function" || typeof MessageChannel === "undefined") {
    return Promise.resolve({ ok: false, reason: "unsupported" });
  }
  return new Promise((resolve) => {
    let settled = false;
    let channel: MessageChannel | null = null;
    const finish = (res: { ok: true } | { ok: false; reason: PwaUpdateBlockedReason }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (channel) {
        try {
          channel.port1.onmessage = null;
          channel.port1.close();
        } catch {
          // Ignore close errors.
        }
      }
      resolve(res);
    };
    const timer = setTimeout(
      () => finish({ ok: false, reason: "client_unresponsive" }),
      ACTIVATE_REQUEST_TIMEOUT_MS,
    );
    try {
      channel = new MessageChannel();
      channel.port1.onmessage = (ev) => {
        const reply = ev.data;
        if (
          reply &&
          typeof reply === "object" &&
          reply.protocolVersion === UPDATE_PROTOCOL_VERSION &&
          reply.targetVersion === targetVersion &&
          reply.requestId === requestId &&
          reply.ok === true
        ) {
          finish({ ok: true });
          return;
        }
        finish({
          ok: false,
          reason:
            reply && typeof reply === "object" ? mapSwBlockedReason(reply.reason) : "unsupported",
        });
      };
      worker.postMessage(
        {
          type: "SAVEDUE_ACTIVATE_UPDATE",
          protocolVersion: UPDATE_PROTOCOL_VERSION,
          targetVersion,
          requestId,
        },
        [channel.port2],
      );
    } catch {
      finish({ ok: false, reason: "unsupported" });
    }
  });
}

function executeSafeReloadForVersion(versionKey: string): void {
  if (hasReloadedForUpdate) return;
  if (versionKey !== "unknown" && readReloadedVersionGuard() === versionKey) {
    return;
  }
  hasReloadedForUpdate = true;
  deferredReloadPending = false;
  if (versionKey !== "unknown") {
    writeReloadedVersionGuard(versionKey);
  }
  reloadExecutor();
}

async function attemptActivation(options: {
  mode: "auto" | "manual";
  allowDiscardLocal?: boolean;
  discardSnapshot?: DiscardConfirmationSnapshot;
}): Promise<PwaUpdateNowResult> {
  if (deferredReloadPending) {
    const targetVersion = reloadTargetVersion ?? waitingVersionRef ?? "unknown";
    const safety = getLocalUpdateSafety();
    if (safety.busy) {
      blockedReasonState = "local_busy";
      notifyUpdateSubscribers();
      return { outcome: "busy" };
    }
    const discardOk =
      Boolean(options.allowDiscardLocal) &&
      matchesDiscardConfirmationSnapshot(
        options.discardSnapshot,
        targetVersion === "unknown" ? undefined : targetVersion,
      );
    if (safety.dirty && !discardOk) {
      blockedReasonState = "local_dirty";
      notifyUpdateSubscribers();
      return options.mode === "manual"
        ? {
            outcome: "confirm_discard",
            discardSnapshot: {
              dirtySources: [...safety.dirtySources],
              draftRevision: safety.draftRevision,
              targetVersion,
            },
          }
        : { outcome: "blocked_other_tabs", reason: "local_dirty" };
    }
    executeSafeReloadForVersion(targetVersion);
    return { outcome: "activating" };
  }

  const worker = waitingWorkerRef;
  if (!worker || !waitingAvailable) {
    return { outcome: "unavailable" };
  }
  if (worker.state === "redundant" || worker.state === "activated") {
    clearWaitingWorkerState({ clearDismissed: true, preserveDeferredReload: true });
    return { outcome: "unavailable" };
  }
  if (activationRequestInFlight) {
    return { outcome: "activating" };
  }

  const safetyBefore = getLocalUpdateSafety();
  if (safetyBefore.busy) {
    blockedReasonState = "local_busy";
    notifyUpdateSubscribers();
    return { outcome: "busy" };
  }

  let version = waitingVersionRef;
  if (!version) {
    version = await queryWorkerVersion(worker);
    if (worker === waitingWorkerRef) {
      waitingVersionRef = version;
    }
  }

  const safety = getLocalUpdateSafety();
  if (safety.busy) {
    blockedReasonState = "local_busy";
    notifyUpdateSubscribers();
    return { outcome: "busy" };
  }

  const hasValidDiscardAuth =
    Boolean(options.allowDiscardLocal) &&
    version !== null &&
    matchesDiscardConfirmationSnapshot(options.discardSnapshot, version);

  if (safety.dirty && !hasValidDiscardAuth) {
    blockedReasonState = "local_dirty";
    notifyUpdateSubscribers();
    return options.mode === "manual"
      ? {
          outcome: "confirm_discard",
          discardSnapshot: {
            dirtySources: [...safety.dirtySources],
            draftRevision: safety.draftRevision,
            targetVersion: version ?? "unknown",
          },
        }
      : { outcome: "blocked_other_tabs", reason: "local_dirty" };
  }

  if (!version) {
    blockedReasonState = "unsupported";
    notifyUpdateSubscribers();
    return { outcome: "blocked_other_tabs", reason: "unsupported" };
  }

  const requestId = nextRequestId();
  const reserved = reserveLocalUpdateActivation(requestId, version, {
    sourceWorker: worker,
    discardSnapshot: hasValidDiscardAuth ? (options.discardSnapshot ?? null) : null,
  });
  if (!reserved) {
    const latestSafety = getLocalUpdateSafety();
    if (latestSafety.busy) {
      blockedReasonState = "local_busy";
      notifyUpdateSubscribers();
      return { outcome: "busy" };
    }
    blockedReasonState = "local_dirty";
    notifyUpdateSubscribers();
    return options.mode === "manual"
      ? {
          outcome: "confirm_discard",
          discardSnapshot: {
            dirtySources: [...latestSafety.dirtySources],
            draftRevision: latestSafety.draftRevision,
            targetVersion: version,
          },
        }
      : { outcome: "blocked_other_tabs", reason: "local_dirty" };
  }

  reloadTargetVersion = version;
  confirmedDiscardReloadSnapshot = hasValidDiscardAuth ? (options.discardSnapshot ?? null) : null;

  activationRequestInFlight = true;
  notifyUpdateSubscribers();
  let result: { ok: true } | { ok: false; reason: PwaUpdateBlockedReason };
  try {
    result = await sendActivationRequest(worker, version, requestId);
  } finally {
    activationRequestInFlight = false;
  }

  if (!result.ok) {
    if (hasValidDiscardAuth) confirmedDiscardReloadSnapshot = null;
    releaseLocalUpdateReservation(requestId, version);
    blockedReasonState = result.reason;
    notifyUpdateSubscribers();
    return { outcome: "blocked_other_tabs", reason: result.reason };
  }

  blockedReasonState = null;
  notifyUpdateSubscribers();
  return { outcome: "activating" };
}

function scheduleAutoActivationAttempt(immediate = false) {
  if (!waitingAvailable || !waitingWorkerRef || activationRequestInFlight) return;
  if (autoRetryTimer !== null) {
    clearTimeout(autoRetryTimer);
    autoRetryTimer = null;
  }
  const now = Date.now();
  const minInterval = immediate ? 0 : AUTO_RETRY_DEBOUNCE_MS;
  if (!immediate && now - lastAutoAttemptAt < minInterval) {
    autoRetryTimer = setTimeout(() => {
      autoRetryTimer = null;
      lastAutoAttemptAt = Date.now();
      void attemptActivation({ mode: "auto" });
    }, AUTO_RETRY_DEBOUNCE_MS);
    return;
  }
  lastAutoAttemptAt = now;
  void attemptActivation({ mode: "auto" });
}

function attachWaitingWorkerStateListener(worker: ServiceWorker) {
  if (waitingWorkerStateCleanup) {
    waitingWorkerStateCleanup();
    waitingWorkerStateCleanup = null;
  }
  const onStateChange = () => {
    if (waitingWorkerRef !== worker) return;
    if (worker.state === "redundant") {
      clearWaitingWorkerState({ clearDismissed: true, preserveDeferredReload: false });
    } else if (worker.state === "activated") {
      clearWaitingWorkerState({
        clearDismissed: !deferredReloadPending,
        preserveDeferredReload: true,
      });
    }
  };
  worker.addEventListener?.("statechange", onStateChange);
  waitingWorkerStateCleanup = () => {
    worker.removeEventListener?.("statechange", onStateChange);
  };
}

async function handleWaitingWorkerDetected(worker: ServiceWorker | null) {
  if (!worker) {
    if (waitingAvailable) {
      clearWaitingWorkerState({ clearDismissed: true });
    }
    return;
  }
  if (worker.state === "redundant" || worker.state === "activated") {
    if (waitingWorkerRef === worker) {
      clearWaitingWorkerState({ clearDismissed: true });
    }
    return;
  }
  if (typeof navigator === "undefined" || !navigator.serviceWorker?.controller) {
    return;
  }

  const isNewWorker = waitingWorkerRef !== worker;
  if (isNewWorker) {
    waitingWorkerRef = worker;
    waitingVersionRef = null;
    blockedReasonState = null;
    confirmedDiscardReloadSnapshot = null;
    attachWaitingWorkerStateListener(worker);
  }
  waitingAvailable = true;

  if (isNewWorker) {
    const version = await queryWorkerVersion(worker);
    if (waitingWorkerRef !== worker) return;
    waitingVersionRef = version;
    if (waitingVersionRef && runningBuildVersion && waitingVersionRef === runningBuildVersion) {
      // Redundant waiting worker matching the currently executing build version.
      clearWaitingWorkerState({ clearDismissed: true });
      return;
    }
    // Reset prior dismissal only when a genuinely newer version arrives.
    if (waitingVersionRef && dismissedVersion && dismissedVersion !== waitingVersionRef) {
      dismissedVersion = null;
    }
  }

  notifyUpdateSubscribers();
  scheduleAutoActivationAttempt(true);
}

function handleSwMessage(event: MessageEvent) {
  const data = event.data;
  if (!data || typeof data !== "object") return;

  if (data.type === "SAVEDUE_GET_CLIENT_BUILD") {
    const replyPort = event.ports?.[0];
    if (!replyPort) return;
    replyPort.postMessage({
      protocolVersion: UPDATE_PROTOCOL_VERSION,
      buildVersion: runningBuildVersion,
    });
    return;
  }

  if (data.type === "SAVEDUE_UPDATE_SAFETY_PROBE") {
    const replyPort = event.ports?.[0];
    if (!replyPort) return;
    if (
      data.protocolVersion !== UPDATE_PROTOCOL_VERSION ||
      typeof data.requestId !== "string" ||
      data.requestId.length === 0 ||
      typeof data.targetVersion !== "string" ||
      data.targetVersion.length === 0
    ) {
      replyPort.postMessage({
        protocolVersion: UPDATE_PROTOCOL_VERSION,
        targetVersion: typeof data.targetVersion === "string" ? data.targetVersion : "",
        requestId: typeof data.requestId === "string" ? data.requestId : "",
        safe: false,
        reason: "invalid_probe",
      });
      return;
    }

    const safety = getLocalUpdateSafety();
    if (!safety.safe) {
      replyPort.postMessage({
        protocolVersion: UPDATE_PROTOCOL_VERSION,
        targetVersion: data.targetVersion,
        requestId: data.requestId,
        safe: false,
        reason: safety.busy ? "busy" : "dirty",
      });
      return;
    }

    const sourceWorker =
      event.source && typeof (event.source as ServiceWorker).postMessage === "function"
        ? (event.source as ServiceWorker)
        : null;
    const reserved = reserveLocalUpdateActivation(data.requestId, data.targetVersion, {
      sourceWorker,
    });
    if (!reserved) {
      const latestSafety = getLocalUpdateSafety();
      replyPort.postMessage({
        protocolVersion: UPDATE_PROTOCOL_VERSION,
        targetVersion: data.targetVersion,
        requestId: data.requestId,
        safe: false,
        reason: latestSafety.busy ? "busy" : "dirty",
      });
      return;
    }

    reloadTargetVersion = data.targetVersion;
    replyPort.postMessage({
      protocolVersion: UPDATE_PROTOCOL_VERSION,
      targetVersion: data.targetVersion,
      requestId: data.requestId,
      safe: true,
    });
    return;
  }

  if (data.type === "SAVEDUE_UPDATE_COMMIT_CHECK") {
    const replyPort = event.ports?.[0];
    if (!replyPort) return;
    if (
      data.protocolVersion !== UPDATE_PROTOCOL_VERSION ||
      typeof data.requestId !== "string" ||
      data.requestId.length === 0 ||
      typeof data.targetVersion !== "string" ||
      data.targetVersion.length === 0
    ) {
      replyPort.postMessage({
        protocolVersion: UPDATE_PROTOCOL_VERSION,
        targetVersion: typeof data.targetVersion === "string" ? data.targetVersion : "",
        requestId: typeof data.requestId === "string" ? data.requestId : "",
        commit: false,
        reason: "invalid_commit_check",
      });
      return;
    }

    const commitResult = commitLocalUpdateReservation(data.requestId, data.targetVersion);
    if (!commitResult.ok) {
      replyPort.postMessage({
        protocolVersion: UPDATE_PROTOCOL_VERSION,
        targetVersion: data.targetVersion,
        requestId: data.requestId,
        commit: false,
        reason: commitResult.reason,
      });
      return;
    }

    reloadTargetVersion = data.targetVersion;
    replyPort.postMessage({
      protocolVersion: UPDATE_PROTOCOL_VERSION,
      targetVersion: data.targetVersion,
      requestId: data.requestId,
      commit: true,
    });
    return;
  }

  if (data.type === "SAVEDUE_RELEASE_UPDATE_RESERVATION") {
    if (
      data.protocolVersion === UPDATE_PROTOCOL_VERSION &&
      typeof data.requestId === "string" &&
      typeof data.targetVersion === "string"
    ) {
      releaseLocalUpdateReservation(data.requestId, data.targetVersion);
      if (
        confirmedDiscardReloadSnapshot &&
        confirmedDiscardReloadSnapshot.targetVersion === data.targetVersion
      ) {
        confirmedDiscardReloadSnapshot = null;
      }
    }
  }
}

function handleControllerChange() {
  if (!hadControllerOnBoot || hasReloadedForUpdate) return;
  const safety = getLocalUpdateSafety();
  const targetVersion = reloadTargetVersion ?? waitingVersionRef ?? undefined;
  const discardAllowed =
    !safety.busy &&
    matchesDiscardConfirmationSnapshot(confirmedDiscardReloadSnapshot, targetVersion);

  if (!safety.safe && !discardAllowed) {
    // Stay safe: never discard unsaved user work or interrupt an active request.
    confirmedDiscardReloadSnapshot = null;
    deferredReloadPending = true;
    blockedReasonState = safety.busy ? "local_busy" : "local_dirty";
    waitingAvailable = true;
    notifyUpdateSubscribers();
    return;
  }

  executeSafeReloadForVersion(targetVersion ?? "unknown");
}

function notifyActiveControllerToPruneCaches(controller: ServiceWorker | null | undefined) {
  if (!controller || typeof controller.postMessage !== "function") return;
  try {
    controller.postMessage({
      type: "SAVEDUE_PRUNE_OBSOLETE_CACHES",
      protocolVersion: UPDATE_PROTOCOL_VERSION,
    });
  } catch {
    // Best-effort cleanup ping.
  }
}

/**
 * Idempotently initializes the cross-tab safe PWA update coordinator once per
 * document lifecycle. Safe under React StrictMode and multiple mounts.
 */
export function initPwaUpdateCoordinator(): void {
  if (
    updateCoordinatorInitialized ||
    typeof window === "undefined" ||
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator)
  ) {
    return;
  }
  updateCoordinatorInitialized = true;
  const initialController = navigator.serviceWorker.controller;
  hadControllerOnBoot = Boolean(initialController);

  if (initialController) {
    void queryWorkerVersion(initialController).then((version) => {
      if (runningBuildVersion === null && version) {
        runningBuildVersion = version;
      }
      // Safe cleanup pass: now that this newly loaded document has confirmed its
      // active build version, allow the controller to prune any obsolete older-build
      // caches no longer referenced by any live tab.
      notifyActiveControllerToPruneCaches(initialController);
    });
  }

  setUpdateReservationCancelHandler(sendCancelReservationToWorker);

  const sw = navigator.serviceWorker;
  const onMessage = (event: MessageEvent) => handleSwMessage(event);
  sw.addEventListener?.("message", onMessage);
  updateCleanups.push(() => sw.removeEventListener?.("message", onMessage));

  const onCtrlChange = () => handleControllerChange();
  sw.addEventListener?.("controllerchange", onCtrlChange);
  updateCleanups.push(() => sw.removeEventListener?.("controllerchange", onCtrlChange));

  // Re-evaluate safe silent auto-activation when local drafts clear or submissions complete.
  let prevSafe = getLocalUpdateSafety().safe;
  const unsubscribeSafety = subscribeUpdateSafety((snap) => {
    const transitionedToSafe = !prevSafe && snap.safe;
    prevSafe = snap.safe;
    if (waitingAvailable && transitionedToSafe) {
      if (deferredReloadPending) {
        executeSafeReloadForVersion(reloadTargetVersion ?? waitingVersionRef ?? "unknown");
      } else {
        scheduleAutoActivationAttempt(false);
      }
    } else if (waitingAvailable) {
      blockedReasonState = snap.busy ? "local_busy" : snap.dirty ? "local_dirty" : null;
      notifyUpdateSubscribers();
    }
  });
  updateCleanups.push(unsubscribeSafety);

  const onVisibilityOrFocus = () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (waitingAvailable && getLocalUpdateSafety().safe) {
      scheduleAutoActivationAttempt(false);
    }
    if (typeof navigator !== "undefined" && navigator.serviceWorker?.getRegistration) {
      navigator.serviceWorker
        .getRegistration("/")
        .then((reg) => {
          if (waitingAvailable && !reg?.waiting && !deferredReloadPending) {
            clearWaitingWorkerState({ clearDismissed: true });
          } else if (reg?.waiting && reg.waiting !== waitingWorkerRef) {
            void handleWaitingWorkerDetected(reg.waiting);
          }
        })
        .catch(() => {});
    }
  };
  window.addEventListener("focus", onVisibilityOrFocus);
  document.addEventListener("visibilitychange", onVisibilityOrFocus);
  updateCleanups.push(() => {
    window.removeEventListener("focus", onVisibilityOrFocus);
    document.removeEventListener("visibilitychange", onVisibilityOrFocus);
  });

  const watchInstallingWorker = (worker: ServiceWorker | null) => {
    if (!worker) return;
    const onStateChange = () => {
      if (worker.state === "installed" && navigator.serviceWorker.controller) {
        void handleWaitingWorkerDetected(worker);
      } else if (worker.state === "redundant" && waitingWorkerRef === worker) {
        clearWaitingWorkerState({ clearDismissed: true });
      }
    };
    worker.addEventListener?.("statechange", onStateChange);
    updateCleanups.push(() => worker.removeEventListener?.("statechange", onStateChange));
    onStateChange();
  };

  const attachRegistration = (registration: ServiceWorkerRegistration | undefined) => {
    if (!registration) return;
    if (registration.waiting && navigator.serviceWorker.controller) {
      void handleWaitingWorkerDetected(registration.waiting);
    } else if (waitingAvailable) {
      clearWaitingWorkerState({ clearDismissed: true });
    }
    if (registration.installing) {
      watchInstallingWorker(registration.installing);
    }
    const onUpdateFound = () => {
      watchInstallingWorker(registration.installing);
    };
    registration.addEventListener?.("updatefound", onUpdateFound);
    updateCleanups.push(() => registration.removeEventListener?.("updatefound", onUpdateFound));
  };

  navigator.serviceWorker
    .getRegistration("/")
    .then((reg) => attachRegistration(reg))
    .catch(() => {});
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

function notifyPromptSubscribers() {
  for (const cb of promptSubscribers) {
    cb();
  }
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

  for (const fn of updateCleanups.splice(0, updateCleanups.length)) {
    fn();
  }
  if (autoRetryTimer !== null) {
    clearTimeout(autoRetryTimer);
    autoRetryTimer = null;
  }
  if (waitingWorkerStateCleanup) {
    waitingWorkerStateCleanup();
    waitingWorkerStateCleanup = null;
  }
  setUpdateReservationCancelHandler(null);
  releaseLocalUpdateReservation();
  updateCoordinatorInitialized = false;
  hadControllerOnBoot = false;
  runningBuildVersion = null;
  hasReloadedForUpdate = false;
  deferredReloadPending = false;
  confirmedDiscardReloadSnapshot = null;
  reloadTargetVersion = null;
  waitingWorkerRef = null;
  waitingVersionRef = null;
  waitingAvailable = false;
  dismissedVersion = null;
  blockedReasonState = null;
  activationRequestInFlight = false;
  updateRequestCounter = 0;
  lastAutoAttemptAt = 0;
  updateSubscribers.clear();
  reloadExecutor = () => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };
}

/** Reload hook strictly for unit test isolation. */
export function __setPwaReloadExecutorForTests(fn: () => void): void {
  reloadExecutor = fn;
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

  initPwaUpdateCoordinator();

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
 * Coordinates safe service worker updates with the waiting worker.
 * Only surfaces `updateAvailable` when a waiting update exists AND could not
 * be activated silently without risking unsaved work or active requests.
 */
export function usePwaUpdate(): PwaUpdateState {
  const [available, setAvailable] = useState(
    () =>
      waitingAvailable &&
      blockedReasonState !== null &&
      (waitingVersionRef === null || dismissedVersion !== waitingVersionRef),
  );
  const [blockedReason, setBlockedReason] = useState<PwaUpdateBlockedReason>(
    () => blockedReasonState,
  );
  const [updating, setUpdating] = useState(() => activationRequestInFlight);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);

  useEffect(() => {
    initPwaUpdateCoordinator();

    const sync = () => {
      const isDismissed =
        dismissedVersion !== null &&
        (waitingVersionRef === null
          ? dismissedVersion === "__unknown__"
          : dismissedVersion === waitingVersionRef);
      setAvailable(waitingAvailable && blockedReasonState !== null && !isDismissed);
      setBlockedReason(blockedReasonState);
      setUpdating(activationRequestInFlight);
    };

    updateSubscribers.add(sync);
    sync();
    return () => {
      updateSubscribers.delete(sync);
    };
  }, []);

  const updateNow = useCallback(
    async (options?: {
      allowDiscardLocal?: boolean;
      discardSnapshot?: DiscardConfirmationSnapshot;
    }) => {
      setUpdateMessage(null);
      const result = await attemptActivation({
        mode: "manual",
        ...(options?.allowDiscardLocal !== undefined
          ? { allowDiscardLocal: options.allowDiscardLocal }
          : {}),
        ...(options?.discardSnapshot !== undefined
          ? { discardSnapshot: options.discardSnapshot }
          : {}),
      });
      if (result.outcome === "busy") {
        setUpdateMessage("Please wait for the current action to finish before updating.");
      } else if (result.outcome === "blocked_other_tabs") {
        setUpdateMessage(
          "Another SaveDue tab has unsaved work or is not ready yet. Save or close other tabs, then reopen SaveDue to update.",
        );
      }
      return result;
    },
    [],
  );

  const dismiss = useCallback(() => {
    dismissedVersion = waitingVersionRef ?? "__unknown__";
    setUpdateMessage(null);
    notifyUpdateSubscribers();
  }, []);

  return {
    updateAvailable: available,
    blockedReason,
    updating,
    updateMessage,
    updateNow,
    dismiss,
  };
}
