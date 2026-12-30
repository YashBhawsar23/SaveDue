import { useEffect } from "react";

export interface LocalUpdateSafetySnapshot {
  safe: boolean;
  dirty: boolean;
  busy: boolean;
  dirtySources: readonly string[];
  busySources: readonly string[];
}

type SafetyListener = (snapshot: LocalUpdateSafetySnapshot) => void;
type CancelReservationHandler = (requestId: string) => void;

const dirtySources = new Set<string>();
const busySources = new Set<string>();
const listeners = new Set<SafetyListener>();

interface ActiveReservation {
  requestId: string;
  targetVersion: string;
  expiresAt: number;
  timerId: ReturnType<typeof setTimeout> | null;
}

const RESERVATION_TTL_MS = 3_000;
let activeReservation: ActiveReservation | null = null;
let cancelHandler: CancelReservationHandler | null = null;

function buildSnapshot(): LocalUpdateSafetySnapshot {
  return {
    safe: dirtySources.size === 0 && busySources.size === 0,
    dirty: dirtySources.size > 0,
    busy: busySources.size > 0,
    dirtySources: Array.from(dirtySources),
    busySources: Array.from(busySources),
  };
}

function notifyListeners() {
  const snap = buildSnapshot();
  for (const listener of listeners) {
    listener(snap);
  }
}

function clearReservationTimer() {
  if (activeReservation?.timerId !== null && activeReservation?.timerId !== undefined) {
    clearTimeout(activeReservation.timerId);
  }
}

function breakActiveReservationIfUnsafe() {
  if (!activeReservation) return;
  if (dirtySources.size === 0 && busySources.size === 0) return;
  const brokenId = activeReservation.requestId;
  clearReservationTimer();
  activeReservation = null;
  cancelHandler?.(brokenId);
}

/**
 * Registers a handler invoked synchronously if a local form becomes dirty or
 * a submission begins while an update activation reservation is active.
 */
export function setUpdateReservationCancelHandler(handler: CancelReservationHandler | null): void {
  cancelHandler = handler;
}

/**
 * Records a short-lived local safety reservation while the waiting service worker
 * probes sibling tabs. Never stores private form content.
 */
export function reserveLocalUpdateActivation(requestId: string, targetVersion: string): void {
  clearReservationTimer();
  const timerId = setTimeout(() => {
    if (activeReservation?.requestId === requestId) {
      activeReservation = null;
    }
  }, RESERVATION_TTL_MS);
  activeReservation = {
    requestId,
    targetVersion,
    expiresAt: Date.now() + RESERVATION_TTL_MS,
    timerId,
  };
}

export function releaseLocalUpdateReservation(requestId?: string): void {
  if (!activeReservation) return;
  if (requestId !== undefined && activeReservation.requestId !== requestId) return;
  clearReservationTimer();
  activeReservation = null;
}

export function isUpdateReservationActive(targetVersion?: string): boolean {
  if (!activeReservation) return false;
  if (Date.now() > activeReservation.expiresAt) {
    releaseLocalUpdateReservation(activeReservation.requestId);
    return false;
  }
  if (targetVersion !== undefined && activeReservation.targetVersion !== targetVersion) {
    return false;
  }
  return true;
}

/**
 * Tracks whether a named form or draft holds unsaved user input in memory.
 */
export function setUnsavedWork(sourceId: string, dirty: boolean): void {
  const had = dirtySources.has(sourceId);
  if (dirty === had) return;
  if (dirty) {
    dirtySources.add(sourceId);
    breakActiveReservationIfUnsafe();
  } else {
    dirtySources.delete(sourceId);
  }
  notifyListeners();
}

/**
 * Tracks whether a named submission or mutation request is currently in flight.
 */
export function setActiveOperation(sourceId: string, busy: boolean): void {
  const had = busySources.has(sourceId);
  if (busy === had) return;
  if (busy) {
    busySources.add(sourceId);
    breakActiveReservationIfUnsafe();
  } else {
    busySources.delete(sourceId);
  }
  notifyListeners();
}

export function getLocalUpdateSafety(): LocalUpdateSafetySnapshot {
  return buildSnapshot();
}

export function subscribeUpdateSafety(listener: SafetyListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTrackUnsavedWork(sourceId: string, dirty: boolean): void {
  useEffect(() => {
    setUnsavedWork(sourceId, dirty);
    return () => {
      setUnsavedWork(sourceId, false);
    };
  }, [sourceId, dirty]);
}

export function useTrackActiveOperation(sourceId: string, busy: boolean): void {
  useEffect(() => {
    setActiveOperation(sourceId, busy);
    return () => {
      setActiveOperation(sourceId, false);
    };
  }, [sourceId, busy]);
}

/** Reset helper strictly for unit test isolation. */
export function __resetUpdateSafetyForTests(): void {
  clearReservationTimer();
  activeReservation = null;
  cancelHandler = null;
  dirtySources.clear();
  busySources.clear();
  listeners.clear();
}
