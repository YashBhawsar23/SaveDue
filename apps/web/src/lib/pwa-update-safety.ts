import { useEffect } from "react";

export interface LocalUpdateSafetySnapshot {
  safe: boolean;
  dirty: boolean;
  busy: boolean;
  dirtySources: readonly string[];
  busySources: readonly string[];
  draftRevision: number;
}

export interface DiscardConfirmationSnapshot {
  dirtySources: readonly string[];
  draftRevision: number;
  targetVersion: string;
}

export interface CancelReservationContext {
  requestId: string;
  targetVersion: string;
  sourceWorker: ServiceWorker | null;
}

type SafetyListener = (snapshot: LocalUpdateSafetySnapshot) => void;
type CancelReservationHandler = (context: CancelReservationContext) => void;

const dirtySources = new Set<string>();
const busyCounts = new Map<string, number>();
const listeners = new Set<SafetyListener>();

interface ActiveReservation {
  key: string;
  requestId: string;
  targetVersion: string;
  sourceWorker: ServiceWorker | null;
  discardSnapshot: DiscardConfirmationSnapshot | null;
  committed: boolean;
  expiresAt: number;
  timerId: ReturnType<typeof setTimeout> | null;
}

const RESERVATION_TTL_MS = 4_000;
const COMMIT_HOLD_TTL_MS = 1_500;
const MAX_ACTIVE_RESERVATIONS = 16;

const activeReservations = new Map<string, ActiveReservation>();
let cancelHandler: CancelReservationHandler | null = null;
let draftRevision = 0;

function reservationKey(targetVersion: string, requestId: string): string {
  return `${targetVersion}\0${requestId}`;
}

function listBusySources(): string[] {
  return Array.from(busyCounts.keys());
}

function isLocallyBusy(): boolean {
  return busyCounts.size > 0;
}

function isLocallyDirty(): boolean {
  return dirtySources.size > 0;
}

function buildSnapshot(): LocalUpdateSafetySnapshot {
  return {
    safe: !isLocallyDirty() && !isLocallyBusy(),
    dirty: isLocallyDirty(),
    busy: isLocallyBusy(),
    dirtySources: Array.from(dirtySources),
    busySources: listBusySources(),
    draftRevision,
  };
}

function notifyListeners() {
  const snap = buildSnapshot();
  for (const listener of listeners) {
    listener(snap);
  }
}

function clearReservationTimer(reservation: ActiveReservation) {
  if (reservation.timerId !== null) {
    clearTimeout(reservation.timerId);
    reservation.timerId = null;
  }
}

function removeReservation(key: string): ActiveReservation | null {
  const existing = activeReservations.get(key);
  if (!existing) return null;
  clearReservationTimer(existing);
  activeReservations.delete(key);
  return existing;
}

/**
 * Checks whether a captured manual discard confirmation still authorises
 * discarding the current tab's local drafts without interrupting any newly
 * started operation, newer draft, or different worker version.
 */
export function matchesDiscardConfirmationSnapshot(
  snapshot: DiscardConfirmationSnapshot | null | undefined,
  targetVersion?: string,
): boolean {
  if (!snapshot) return false;
  if (isLocallyBusy()) return false;
  if (targetVersion !== undefined && snapshot.targetVersion !== targetVersion) return false;
  if (snapshot.draftRevision !== draftRevision) return false;
  const allowed = new Set(snapshot.dirtySources);
  for (const src of dirtySources) {
    if (!allowed.has(src)) return false;
  }
  return true;
}

function isReservationStillSafe(reservation: ActiveReservation): boolean {
  if (isLocallyBusy()) return false;
  if (!isLocallyDirty()) return true;
  if (reservation.discardSnapshot) {
    return matchesDiscardConfirmationSnapshot(
      reservation.discardSnapshot,
      reservation.targetVersion,
    );
  }
  return false;
}

function breakUnsafeReservations() {
  if (activeReservations.size === 0) return;
  const broken: CancelReservationContext[] = [];
  for (const [key, reservation] of Array.from(activeReservations.entries())) {
    if (Date.now() > reservation.expiresAt) {
      removeReservation(key);
      continue;
    }
    if (!isReservationStillSafe(reservation)) {
      removeReservation(key);
      broken.push({
        requestId: reservation.requestId,
        targetVersion: reservation.targetVersion,
        sourceWorker: reservation.sourceWorker,
      });
    }
  }
  // Notify synchronously after removing broken entries so re-entrant callers see clean state.
  for (const ctx of broken) {
    cancelHandler?.(ctx);
  }
}

function pruneExpiredReservations() {
  const now = Date.now();
  for (const [key, reservation] of Array.from(activeReservations.entries())) {
    if (now > reservation.expiresAt) {
      removeReservation(key);
    }
  }
}

/**
 * Registers a handler invoked synchronously if a local form becomes dirty or
 * an operation begins while one or more update activation reservations exist.
 */
export function setUpdateReservationCancelHandler(handler: CancelReservationHandler | null): void {
  cancelHandler = handler;
}

/**
 * Records a bounded, version- and request-scoped local safety reservation while
 * a waiting service worker performs its two-phase activation check.
 * Never stores private form content.
 */
export function reserveLocalUpdateActivation(
  requestId: string,
  targetVersion: string,
  options?: {
    sourceWorker?: ServiceWorker | null;
    discardSnapshot?: DiscardConfirmationSnapshot | null;
  },
): boolean {
  if (!requestId || !targetVersion) return false;
  pruneExpiredReservations();

  const key = reservationKey(targetVersion, requestId);
  const existing = activeReservations.get(key);
  if (existing) {
    // Reject replacing an already-recorded reservation for a conflicting discard mode.
    if (Boolean(existing.discardSnapshot) !== Boolean(options?.discardSnapshot)) {
      return false;
    }
    clearReservationTimer(existing);
    activeReservations.delete(key);
  } else if (activeReservations.size >= MAX_ACTIVE_RESERVATIONS) {
    const oldestKey = activeReservations.keys().next().value;
    if (oldestKey !== undefined) removeReservation(oldestKey);
  }

  const candidate: ActiveReservation = {
    key,
    requestId,
    targetVersion,
    sourceWorker: options?.sourceWorker ?? null,
    discardSnapshot: options?.discardSnapshot ?? null,
    committed: false,
    expiresAt: Date.now() + RESERVATION_TTL_MS,
    timerId: null,
  };

  if (!isReservationStillSafe(candidate)) {
    return false;
  }

  candidate.timerId = setTimeout(() => {
    removeReservation(key);
  }, RESERVATION_TTL_MS);
  activeReservations.set(key, candidate);
  return true;
}

/**
 * Confirms a Phase 2 commit check for the exact `(requestId, targetVersion)`
 * reservation. Returns the failure reason when the reservation was lost,
 * expired, or invalidated by local dirty/busy state.
 */
export function commitLocalUpdateReservation(
  requestId: string,
  targetVersion: string,
): { ok: true } | { ok: false; reason: "busy" | "dirty" | "reservation_lost" } {
  pruneExpiredReservations();
  const key = reservationKey(targetVersion, requestId);
  const reservation = activeReservations.get(key);
  if (!reservation) {
    if (isLocallyBusy()) return { ok: false, reason: "busy" };
    if (isLocallyDirty()) return { ok: false, reason: "dirty" };
    return { ok: false, reason: "reservation_lost" };
  }
  if (!isReservationStillSafe(reservation)) {
    removeReservation(key);
    return { ok: false, reason: isLocallyBusy() ? "busy" : "dirty" };
  }

  clearReservationTimer(reservation);
  reservation.committed = true;
  reservation.expiresAt = Date.now() + COMMIT_HOLD_TTL_MS;
  reservation.timerId = setTimeout(() => {
    removeReservation(key);
  }, COMMIT_HOLD_TTL_MS);
  return { ok: true };
}

/**
 * Releases strictly the matching `(requestId, targetVersion)` reservation,
 * leaving unrelated concurrent reservations untouched. If no arguments are
 * supplied, clears all reservations (used during test teardown/reset).
 */
export function releaseLocalUpdateReservation(requestId?: string, targetVersion?: string): void {
  if (requestId === undefined && targetVersion === undefined) {
    for (const key of Array.from(activeReservations.keys())) {
      removeReservation(key);
    }
    return;
  }
  if (requestId !== undefined && targetVersion !== undefined) {
    removeReservation(reservationKey(targetVersion, requestId));
    return;
  }
  for (const [key, reservation] of Array.from(activeReservations.entries())) {
    if (
      (requestId === undefined || reservation.requestId === requestId) &&
      (targetVersion === undefined || reservation.targetVersion === targetVersion)
    ) {
      removeReservation(key);
    }
  }
}

export function isUpdateReservationActive(targetVersion?: string, requestId?: string): boolean {
  pruneExpiredReservations();
  if (targetVersion !== undefined && requestId !== undefined) {
    return activeReservations.has(reservationKey(targetVersion, requestId));
  }
  for (const reservation of activeReservations.values()) {
    if (
      (targetVersion === undefined || reservation.targetVersion === targetVersion) &&
      (requestId === undefined || reservation.requestId === requestId)
    ) {
      return true;
    }
  }
  return false;
}

export function hasCommittedUpdateReservation(targetVersion?: string): boolean {
  pruneExpiredReservations();
  for (const reservation of activeReservations.values()) {
    if (!reservation.committed) continue;
    if (targetVersion === undefined || reservation.targetVersion === targetVersion) {
      return true;
    }
  }
  return false;
}

/**
 * Tracks whether a named form or draft holds unsaved user input in memory.
 */
export function setUnsavedWork(sourceId: string, dirty: boolean): void {
  const had = dirtySources.has(sourceId);
  if (dirty === had) return;
  if (dirty) {
    dirtySources.add(sourceId);
    draftRevision += 1;
    breakUnsafeReservations();
  } else {
    dirtySources.delete(sourceId);
    draftRevision += 1;
  }
  notifyListeners();
}

/**
 * Synchronously increments a ref-counted active-operation lock and returns an
 * idempotent release function. Preferred over passive React effects for all
 * submissions and state-changing requests.
 */
export function beginActiveOperation(sourceId: string): () => void {
  const prev = busyCounts.get(sourceId) ?? 0;
  busyCounts.set(sourceId, prev + 1);
  if (prev === 0) {
    breakUnsafeReservations();
    notifyListeners();
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = busyCounts.get(sourceId);
    if (current === undefined) return;
    if (current <= 1) {
      busyCounts.delete(sourceId);
      notifyListeners();
    } else {
      busyCounts.set(sourceId, current - 1);
    }
  };
}

/**
 * Runs an async operation while holding a synchronous ref-counted active-operation lock.
 */
export async function runTrackedOperation<T>(sourceId: string, fn: () => Promise<T>): Promise<T> {
  const release = beginActiveOperation(sourceId);
  try {
    return await fn();
  } finally {
    release();
  }
}

/**
 * Tracks whether a named submission or mutation request is currently in flight.
 */
export function setActiveOperation(sourceId: string, busy: boolean): void {
  const had = busyCounts.has(sourceId);
  if (busy === had) return;
  if (busy) {
    busyCounts.set(sourceId, 1);
    breakUnsafeReservations();
  } else {
    busyCounts.delete(sourceId);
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
    if (!busy) return undefined;
    return beginActiveOperation(sourceId);
  }, [sourceId, busy]);
}

/** Reset helper strictly for unit test isolation. */
export function __resetUpdateSafetyForTests(): void {
  releaseLocalUpdateReservation();
  cancelHandler = null;
  dirtySources.clear();
  busyCounts.clear();
  draftRevision = 0;
  listeners.clear();
}
