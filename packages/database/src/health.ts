import { performance } from "node:perf_hooks";
import type { Pool, PoolClient } from "pg";

export type ReadinessFailureReason =
  "not_configured" | "connection_failed" | "timeout" | "migrations_missing";

export type DatabaseReadinessResult =
  { ready: true } | { ready: false; reason: ReadinessFailureReason };

export interface ReadinessCheckOptions {
  timeoutMs?: number;
  requiredStageVersion?: string;
}

interface ActiveProbe {
  work: Promise<DatabaseReadinessResult>;
  expired: boolean;
  deadlineMs: number;
  ownerTimer: NodeJS.Timeout | undefined;
}

function isProbeExpired(probe: ActiveProbe): boolean {
  return probe.expired || performance.now() >= probe.deadlineMs;
}

function clearOwnerTimer(probe: ActiveProbe): void {
  if (probe.ownerTimer) {
    clearTimeout(probe.ownerTimer);
    probe.ownerTimer = undefined;
  }
}

// Single-in-flight readiness probes keyed by pool and requiredStageVersion.
// Entries stay registered until the UNDERLYING acquisition, SQL, rollback,
// and client cleanup have fully settled — NOT merely when an HTTP caller times out.
const inFlightProbes = new WeakMap<Pool, Map<string, ActiveProbe>>();
const pendingBackgroundWork = new WeakMap<Pool, Set<Promise<void>>>();

function getProbeMap(pool: Pool): Map<string, ActiveProbe> {
  let map = inFlightProbes.get(pool);
  if (!map) {
    map = new Map();
    inFlightProbes.set(pool, map);
  }
  return map;
}

function trackBackground(pool: Pool, work: Promise<void>): void {
  let set = pendingBackgroundWork.get(pool);
  if (!set) {
    set = new Set();
    pendingBackgroundWork.set(pool, set);
  }
  set.add(work);
  void work.finally(() => {
    set?.delete(work);
  });
}

/**
 * Waits (up to `maxWaitMs`) for any active/abandoned readiness probe cleanup on
 * this pool to finish before closing the pool during graceful shutdown.
 */
export async function awaitPendingReadinessChecks(pool: Pool, maxWaitMs = 1500): Promise<void> {
  const set = pendingBackgroundWork.get(pool);
  if (!set || set.size === 0) {
    return;
  }

  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      Promise.allSettled([...set]),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, maxWaitMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function waitForProbeWithTimeout(
  probe: ActiveProbe,
  callerTimeoutMs: number,
  isOwner: boolean,
): Promise<DatabaseReadinessResult> {
  if (isProbeExpired(probe)) {
    return Promise.resolve({ ready: false, reason: "timeout" });
  }

  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<DatabaseReadinessResult>((resolve) => {
    timer = setTimeout(() => {
      if (isOwner) {
        // The underlying probe's own deadline timer has fired: expire the probe
        // unconditionally without relying on a second wall-clock comparison.
        probe.expired = true;
        probe.ownerTimer = undefined;
      }
      resolve({ ready: false, reason: "timeout" });
    }, callerTimeoutMs);
    if (isOwner) {
      probe.ownerTimer = timer;
    }
  });

  return Promise.race([probe.work, timeoutPromise]).finally(() => {
    if (isOwner) {
      clearOwnerTimer(probe);
    } else if (timer) {
      clearTimeout(timer);
    }
  });
}

/**
 * Executes a lightweight, true single-in-flight, deadline-aware readiness check
 * against PostgreSQL:
 * - While a probe for `(pool, requiredStageVersion)` is active or cleaning up,
 *   NO replacement probe or extra `pool.connect()` is started.
 * - The underlying probe owns a single monotonic deadline timer; firing that
 *   timer marks `probe.expired = true` unconditionally (immune to wall-clock
 *   jitter or timer firing 1 ms early relative to `Date.now()`).
 * - Joining callers with shorter timeouts resolve their own timeout result
 *   without prematurely expiring the shared underlying probe.
 * - An older probe removes only its own registration (`probeMap.get(key) === activeProbe`).
 * - Delayed acquisitions resolving after expiration release immediately with ZERO SQL.
 * - Active queries run inside `BEGIN READ ONLY` with server-side `SET LOCAL statement_timeout`.
 * - Expiry is checked after every async SQL step including metadata retrieval
 *   and after COMMIT (never running unsafe duplicate ROLLBACK after COMMIT).
 * - Clients with uncertain transaction/query state are destroyed (`release(true)`).
 */
export async function checkDatabaseReadiness(
  pool: Pool | undefined,
  options: ReadinessCheckOptions = {},
): Promise<DatabaseReadinessResult> {
  if (!pool) {
    return { ready: false, reason: "not_configured" };
  }

  const timeoutMs = Math.max(50, Math.floor(options.timeoutMs ?? 2000));
  const requiredStageVersion = options.requiredStageVersion ?? "stage-08";

  const probeMap = getProbeMap(pool);
  const existing = probeMap.get(requiredStageVersion);
  if (existing) {
    return waitForProbeWithTimeout(existing, timeoutMs, false);
  }

  const activeProbe: ActiveProbe = {
    work: Promise.resolve({ ready: false, reason: "connection_failed" }),
    expired: false,
    deadlineMs: performance.now() + timeoutMs,
    ownerTimer: undefined,
  };

  const runProbe = async (): Promise<DatabaseReadinessResult> => {
    let client: PoolClient | undefined;
    let destroyClient = false;
    let inTx = false;

    try {
      client = await pool.connect();

      // If deadline expired while waiting for acquisition, release immediately with zero SQL.
      const remainingBeforeSql = Math.floor(activeProbe.deadlineMs - performance.now());
      if (activeProbe.expired || remainingBeforeSql <= 0) {
        return { ready: false, reason: "timeout" };
      }

      const stmtTimeoutMs = Math.max(50, Math.min(timeoutMs, remainingBeforeSql));
      await client.query("BEGIN READ ONLY");
      inTx = true;

      if (isProbeExpired(activeProbe)) {
        return { ready: false, reason: "timeout" };
      }

      await client.query(`SET LOCAL statement_timeout = ${stmtTimeoutMs}`);

      if (isProbeExpired(activeProbe)) {
        return { ready: false, reason: "timeout" };
      }

      await client.query("SELECT 1 AS ok");

      if (isProbeExpired(activeProbe)) {
        return { ready: false, reason: "timeout" };
      }

      const meta = await client.query<{ stage_version: string }>(
        "SELECT stage_version FROM app.foundation_metadata WHERE id = 1",
      );

      // Do not initiate COMMIT if the deadline expired during metadata retrieval.
      if (isProbeExpired(activeProbe)) {
        return { ready: false, reason: "timeout" };
      }

      await client.query("COMMIT");
      inTx = false;

      // COMMIT already completed safely (do not attempt ROLLBACK), but never
      // report an expired probe as ready.
      if (isProbeExpired(activeProbe)) {
        return { ready: false, reason: "timeout" };
      }

      if (meta.rows[0]?.stage_version !== requiredStageVersion) {
        return { ready: false, reason: "migrations_missing" };
      }

      return { ready: true };
    } catch (queryError) {
      const code =
        typeof queryError === "object" && queryError !== null && "code" in queryError
          ? queryError.code
          : undefined;

      // 57014 = query_canceled (e.g. statement_timeout)
      if (code === "57014") {
        destroyClient = false;
        return { ready: false, reason: "timeout" };
      }
      // 42P01 = undefined_table, 3F000 = invalid_schema_name
      if (code === "42P01" || code === "3F000") {
        return { ready: false, reason: "migrations_missing" };
      }

      destroyClient = true;
      return { ready: false, reason: "connection_failed" };
    } finally {
      if (client) {
        if (inTx && !destroyClient) {
          try {
            await client.query("ROLLBACK");
          } catch {
            destroyClient = true;
          }
        }
        client.release(destroyClient ? true : undefined);
      }
    }
  };

  // Never reject probe work; guarantee registration and owner timer are cleared
  // ONLY after full cleanup settles.
  const probeWork = runProbe().finally(() => {
    clearOwnerTimer(activeProbe);
    activeProbe.expired = true;
    if (probeMap.get(requiredStageVersion) === activeProbe) {
      probeMap.delete(requiredStageVersion);
    }
  });

  activeProbe.work = probeWork;
  probeMap.set(requiredStageVersion, activeProbe);

  const background = probeWork.then(
    () => undefined,
    () => undefined,
  );
  trackBackground(pool, background);

  return waitForProbeWithTimeout(activeProbe, timeoutMs, true);
}
