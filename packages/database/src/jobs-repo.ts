import { performance } from "node:perf_hooks";
import {
  JOB_LIMITS,
  boundedJobPayloadSchema,
  idempotencyKeySchema,
  jobErrorCodeSchema,
  jobTypeSchema,
  serializeCanonicalJobPayload,
  type JobPayload,
  type JobRequestScheduleKind,
  type JobStatus,
  type QueueInspectionStats,
} from "@saved-resources/shared";
import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";
import type { TransactionClient } from "./transactions.js";

export interface JobQueryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<R>>;
}

export class QueueOperationDeadlineError extends Error {
  readonly code = "QUEUE_DEADLINE_EXCEEDED";
  constructor(message = "Queue database operation exceeded its monotonic deadline.") {
    super(message);
    this.name = "QueueOperationDeadlineError";
  }
}

export class QueueCommitOutcomeUncertainError extends Error {
  readonly code = "QUEUE_COMMIT_UNCERTAIN";
  constructor(
    message = "Queue database transaction commit outcome is uncertain.",
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "QueueCommitOutcomeUncertainError";
  }
}

export interface DeadlineOptions {
  /** Absolute monotonic deadline (compared against `nowMs()`). */
  deadlineMs?: number;
  /** Relative timeout (ms) when `deadlineMs` is not supplied. Never inflated above small positive values. */
  timeoutMs?: number;
  /** Injectable monotonic clock source (defaults to `performance.now`). */
  nowMs?: () => number;
  /** Optional cancellation signal aborting connect, SQL wait, and pre-commit steps. */
  signal?: AbortSignal;
}

export interface BackgroundJobRecord {
  id: string;
  jobType: string;
  userId: string;
  resourceId: string | null;
  status: JobStatus;
  runAt: Date;
  requestedRunAt: Date | null;
  requestScheduleKind: JobRequestScheduleKind | null;
  createdAt: Date;
  updatedAt: Date;
  attemptCount: number;
  maxAttempts: number;
  leaseToken: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: Date | null;
  lastAttemptAt: Date | null;
  completedAt: Date | null;
  idempotencyKey: string;
  lastErrorCode: string | null;
  payload: JobPayload;
}

export interface ClaimedBackgroundJob extends BackgroundJobRecord {
  status: "running";
  leaseToken: string;
  leaseOwner: string;
  leaseExpiresAt: Date;
  lastAttemptAt: Date;
}

export interface EnqueueJobInput {
  userId: string;
  jobType: string;
  idempotencyKey: string;
  resourceId?: string | null;
  /** Omit for immediate execution (`requestScheduleKind: 'immediate'`); pass Date for `'scheduled'`. */
  runAt?: Date;
  maxAttempts?: number;
  payload?: JobPayload;
}

export type EnqueueJobResult =
  | { status: "enqueued"; job: BackgroundJobRecord }
  | { status: "duplicate"; job: BackgroundJobRecord };

export class JobIdempotencyConflictError extends Error {
  readonly code = "JOB_IDEMPOTENCY_CONFLICT";
  constructor(message = "An existing job with this idempotency key has conflicting parameters.") {
    super(message);
    this.name = "JobIdempotencyConflictError";
  }
}

interface RawJobRow {
  id: string;
  job_type: string;
  user_id: string;
  resource_id: string | null;
  status: JobStatus;
  run_at: Date;
  requested_run_at: Date | null;
  request_schedule_kind: JobRequestScheduleKind | null;
  created_at: Date;
  updated_at: Date;
  attempt_count: number;
  max_attempts: number;
  lease_token: string | null;
  lease_owner: string | null;
  lease_expires_at: Date | null;
  last_attempt_at: Date | null;
  completed_at: Date | null;
  idempotency_key: string;
  last_error_code: string | null;
  payload: JobPayload;
}

const JOB_COLUMNS = `
  id, job_type, user_id, resource_id, status, run_at, requested_run_at, request_schedule_kind,
  created_at, updated_at, attempt_count, max_attempts, lease_token, lease_owner,
  lease_expires_at, last_attempt_at, completed_at, idempotency_key, last_error_code, payload
`;

function mapRow(row: RawJobRow): BackgroundJobRecord {
  return {
    id: row.id,
    jobType: row.job_type,
    userId: row.user_id,
    resourceId: row.resource_id,
    status: row.status,
    runAt: new Date(row.run_at),
    requestedRunAt: row.requested_run_at ? new Date(row.requested_run_at) : null,
    requestScheduleKind: row.request_schedule_kind ?? null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    leaseToken: row.lease_token,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at ? new Date(row.lease_expires_at) : null,
    lastAttemptAt: row.last_attempt_at ? new Date(row.last_attempt_at) : null,
    completedAt: row.completed_at ? new Date(row.completed_at) : null,
    idempotencyKey: row.idempotency_key,
    lastErrorCode: row.last_error_code,
    payload: row.payload,
  };
}

function mapClaimedRow(row: RawJobRow): ClaimedBackgroundJob {
  const job = mapRow(row);
  if (
    job.status !== "running" ||
    !job.leaseToken ||
    !job.leaseOwner ||
    !job.leaseExpiresAt ||
    !job.lastAttemptAt
  ) {
    throw new Error("Claimed job row violated expected running lease invariants.");
  }
  return job as ClaimedBackgroundJob;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertValidUuid(value: string, label: string): void {
  if (!UUID_REGEX.test(value)) {
    throw new Error(`Invalid ${label}: expected UUID.`);
  }
}

function isPool(value: JobQueryable): value is Pool {
  return typeof (value as Pool).connect === "function";
}

function resolveDeadline(
  options: DeadlineOptions = {},
  fallbackMs = 5000,
): {
  deadlineMs: number;
  nowMs: () => number;
} {
  const nowMs = options.nowMs ?? (() => performance.now());
  if (options.deadlineMs !== undefined) {
    return { deadlineMs: options.deadlineMs, nowMs };
  }
  const raw = options.timeoutMs ?? fallbackMs;
  // Never inflate a small remaining timeout upward to 250ms!
  const bounded = Math.min(30_000, Math.floor(raw));
  return { deadlineMs: nowMs() + bounded, nowMs };
}

/**
 * Queue-specific deadline-aware transaction helper (FIX-S8R3-01).
 *
 * Guarantees:
 * - Never calls `pool.connect()` if the monotonic deadline has already expired.
 * - Bounds `pool.connect()` acquisition and releases any late-arriving client
 *   safely and **exactly once** with **zero SQL executed**.
 * - Recalculates remaining monotonic budget before `BEGIN`, before every SQL
 *   statement inside `fn(tx)`, and before `COMMIT` (refreshing PostgreSQL
 *   `SET LOCAL statement_timeout` & `lock_timeout` with floor `1 ms`, never `250 ms`).
 * - Once `COMMIT` is attempted:
 *     * If `COMMIT` succeeds (even if ACK arrives after `deadlineMs`), returns the
 *       truthful committed result (never pretends it rolled back).
 *     * If `COMMIT` throws, destroys the client and throws `QueueCommitOutcomeUncertainError`.
 * - Does not alter `withTransaction()` used by unrelated API/auth callers.
 */
export async function withDeadlineTransaction<T>(
  pool: Pool,
  deadlineMs: number,
  fn: (client: TransactionClient) => Promise<T>,
  options: {
    nowMs?: () => number;
    signal?: AbortSignal;
    onRollbackError?: (error: unknown) => void;
  } = {},
): Promise<T> {
  const nowMs = options.nowMs ?? (() => performance.now());
  const signal = options.signal;
  const remainingMs = () => Math.floor(deadlineMs - nowMs());

  const throwIfAborted = (phase: string) => {
    if (signal?.aborted) {
      throw new QueueOperationDeadlineError(`Queue operation cancelled ${phase}.`);
    }
  };

  throwIfAborted("before connection acquisition");
  const initialRemaining = remainingMs();
  if (initialRemaining <= 0) {
    throw new QueueOperationDeadlineError(
      "Queue operation deadline expired before connection acquisition.",
    );
  }

  let client: PoolClient | undefined;
  let released = false;
  let destroyClient = false;
  let transactionStarted = false;
  let commitAttempted = false;
  let queryTimedOut = false;
  let connectAbandoned = false;

  const releaseOnce = (destroy: boolean) => {
    if (client && !released) {
      released = true;
      client.release(destroy ? true : undefined);
    }
  };

  const runClientQueryWithTimeout = async <R extends QueryResultRow = QueryResultRow>(
    text: string,
    values: readonly unknown[] | undefined,
    timeoutMs: number,
    onTimeout: () => Error,
  ): Promise<QueryResult<R>> => {
    const waitMs = Math.floor(timeoutMs);
    if (waitMs <= 0 || signal?.aborted) {
      queryTimedOut = true;
      destroyClient = true;
      throw onTimeout();
    }
    const queryPromise =
      values !== undefined ? client!.query<R>(text, [...values]) : client!.query<R>(text);
    let timer: NodeJS.Timeout | undefined;
    let abandoned = false;
    let onAbort: (() => void) | undefined;
    try {
      return await new Promise<QueryResult<R>>((resolve, reject) => {
        onAbort = () => {
          if (abandoned) return;
          abandoned = true;
          queryTimedOut = true;
          destroyClient = true;
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
          reject(new QueueOperationDeadlineError("Queue operation cancelled during SQL wait."));
        };
        signal?.addEventListener("abort", onAbort, { once: true });

        timer = setTimeout(() => {
          if (abandoned) return;
          abandoned = true;
          queryTimedOut = true;
          destroyClient = true;
          if (onAbort) signal?.removeEventListener("abort", onAbort);
          reject(onTimeout());
        }, waitMs);

        queryPromise.then(
          (res) => {
            if (timer) {
              clearTimeout(timer);
              timer = undefined;
            }
            if (onAbort) signal?.removeEventListener("abort", onAbort);
            if (!abandoned) resolve(res);
          },
          (err) => {
            if (timer) {
              clearTimeout(timer);
              timer = undefined;
            }
            if (onAbort) signal?.removeEventListener("abort", onAbort);
            if (!abandoned) reject(err);
          },
        );
      });
    } finally {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  };

  // Bounded, cancellable connection acquisition — late client is released safely with zero SQL.
  const connectPromise = pool.connect();
  let connectTimer: NodeJS.Timeout | undefined;
  let onConnectAbort: (() => void) | undefined;
  try {
    client = await new Promise<PoolClient>((resolve, reject) => {
      onConnectAbort = () => {
        if (connectAbandoned) return;
        connectAbandoned = true;
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = undefined;
        }
        reject(
          new QueueOperationDeadlineError(
            "Queue operation cancelled while acquiring database connection.",
          ),
        );
      };
      signal?.addEventListener("abort", onConnectAbort, { once: true });

      connectTimer = setTimeout(() => {
        if (connectAbandoned) return;
        connectAbandoned = true;
        if (onConnectAbort) signal?.removeEventListener("abort", onConnectAbort);
        reject(
          new QueueOperationDeadlineError(
            "Queue operation deadline expired while acquiring database connection.",
          ),
        );
      }, initialRemaining);

      connectPromise.then(
        (acquired) => {
          if (connectTimer) {
            clearTimeout(connectTimer);
            connectTimer = undefined;
          }
          if (onConnectAbort) signal?.removeEventListener("abort", onConnectAbort);
          if (connectAbandoned) {
            acquired.release();
            return;
          }
          resolve(acquired);
        },
        (err) => {
          if (connectTimer) {
            clearTimeout(connectTimer);
            connectTimer = undefined;
          }
          if (onConnectAbort) signal?.removeEventListener("abort", onConnectAbort);
          if (!connectAbandoned) {
            reject(err);
          }
        },
      );
    });
  } finally {
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = undefined;
    }
    if (onConnectAbort) signal?.removeEventListener("abort", onConnectAbort);
  }

  // Re-verify deadline & cancellation immediately after acquisition before sending ANY SQL.
  if (signal?.aborted || remainingMs() <= 0) {
    releaseOnce(false);
    throw new QueueOperationDeadlineError(
      "Queue operation deadline expired or cancelled immediately after connection acquisition.",
    );
  }

  const refreshServerTimeouts = async (): Promise<number> => {
    const rem = remainingMs();
    if (rem <= 0) {
      throw new QueueOperationDeadlineError(
        "Queue operation deadline expired before executing statement.",
      );
    }
    const stmtMs = Math.max(1, Math.min(30_000, rem));
    await runClientQueryWithTimeout(
      `SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)`,
      [`${stmtMs}ms`],
      remainingMs(),
      () =>
        new QueueOperationDeadlineError(
          "Queue deadline expired setting statement_timeout and lock_timeout.",
        ),
    );
    return stmtMs;
  };

  const wrappedClient: TransactionClient = {
    async query<R extends QueryResultRow = QueryResultRow>(
      text: string,
      values?: readonly unknown[],
    ): Promise<QueryResult<R>> {
      if (released) {
        throw new Error("Cannot execute query: transaction client has already been released.");
      }
      if (queryTimedOut) {
        throw new QueueOperationDeadlineError(
          "Queue operation deadline already expired on this transaction.",
        );
      }
      // Recalculate remaining budget BEFORE every statement so sequential queries
      // share the single deadline rather than each receiving the original full timeout.
      await refreshServerTimeouts();
      return runClientQueryWithTimeout<R>(
        text,
        values,
        remainingMs(),
        () => new QueueOperationDeadlineError("Queue deadline expired during SQL execution."),
      );
    },
  };

  try {
    try {
      await runClientQueryWithTimeout(
        "BEGIN",
        undefined,
        remainingMs(),
        () => new QueueOperationDeadlineError("Queue deadline expired during BEGIN."),
      );
      transactionStarted = true;
    } catch (beginError) {
      destroyClient = true;
      throw beginError;
    }

    if (remainingMs() <= 0) {
      throw new QueueOperationDeadlineError(
        "Queue operation deadline expired immediately after BEGIN.",
      );
    }

    const result = await fn(wrappedClient);

    // Check remaining budget & cancellation before initiating COMMIT (guaranteed rollback if triggered here).
    throwIfAborted("before COMMIT");
    if (remainingMs() <= 0) {
      throw new QueueOperationDeadlineError("Queue operation deadline expired before COMMIT.");
    }
    await refreshServerTimeouts();
    throwIfAborted("before COMMIT");

    try {
      commitAttempted = true;
      await runClientQueryWithTimeout(
        "COMMIT",
        undefined,
        remainingMs(),
        () =>
          new QueueCommitOutcomeUncertainError(
            "Queue database transaction COMMIT timed out; outcome is uncertain.",
          ),
      );
    } catch (commitError) {
      destroyClient = true;
      if (commitError instanceof QueueCommitOutcomeUncertainError) {
        throw commitError;
      }
      throw new QueueCommitOutcomeUncertainError(
        "Queue database transaction COMMIT outcome is uncertain.",
        commitError,
      );
    }

    // Truthfully return committed result even if ACK arrived slightly after deadlineMs.
    return result;
  } catch (error) {
    if (transactionStarted && !commitAttempted && !queryTimedOut) {
      try {
        const rollbackWaitMs = Math.min(500, Math.max(25, remainingMs()));
        await runClientQueryWithTimeout(
          "ROLLBACK",
          undefined,
          rollbackWaitMs,
          () => new QueueOperationDeadlineError("Queue ROLLBACK exceeded bounded cleanup wait."),
        );
      } catch (rollbackError) {
        destroyClient = true;
        try {
          options.onRollbackError?.(rollbackError);
        } catch {
          // Diagnostic callback must never mask original error or prevent release.
        }
      }
    } else if (commitAttempted || queryTimedOut) {
      destroyClient = true;
    }
    throw error;
  } finally {
    releaseOnce(destroyClient);
  }
}

/**
 * Enqueues a durable background job inside an EXISTING owner-scoped transaction
 * (typically `withUserTransaction`).
 */
export async function enqueueJob(
  tx: TransactionClient,
  input: EnqueueJobInput,
): Promise<EnqueueJobResult> {
  if (typeof input.userId !== "string" || input.userId.trim().length === 0) {
    throw new Error("Invalid job enqueue: userId is required.");
  }
  const jobType = jobTypeSchema.parse(input.jobType);
  const idempotencyKey = idempotencyKeySchema.parse(input.idempotencyKey);
  const payload = boundedJobPayloadSchema.parse(input.payload ?? {});
  const resourceId = input.resourceId ?? null;
  if (resourceId !== null) {
    assertValidUuid(resourceId, "resourceId");
  }

  const maxAttempts = input.maxAttempts ?? JOB_LIMITS.DEFAULT_MAX_ATTEMPTS;
  if (
    !Number.isInteger(maxAttempts) ||
    maxAttempts < JOB_LIMITS.MIN_MAX_ATTEMPTS ||
    maxAttempts > JOB_LIMITS.MAX_MAX_ATTEMPTS
  ) {
    throw new Error(
      `Invalid job enqueue: maxAttempts must be an integer between ${JOB_LIMITS.MIN_MAX_ATTEMPTS} and ${JOB_LIMITS.MAX_MAX_ATTEMPTS}.`,
    );
  }

  let scheduleKind: JobRequestScheduleKind = "immediate";
  let requestedRunAt: Date | null = null;
  if (input.runAt !== undefined) {
    if (!(input.runAt instanceof Date) || Number.isNaN(input.runAt.getTime())) {
      throw new Error("Invalid job enqueue: runAt must be a valid Date.");
    }
    scheduleKind = "scheduled";
    requestedRunAt = new Date(Math.trunc(input.runAt.getTime()));
  }

  const serializedPayload = serializeCanonicalJobPayload(payload);
  const requestedRunAtIso = requestedRunAt ? requestedRunAt.toISOString() : null;

  const insertRes = await tx.query<RawJobRow>(
    `INSERT INTO app.background_jobs (
       user_id, job_type, resource_id, status, run_at, requested_run_at,
       request_schedule_kind, max_attempts, idempotency_key, payload
     )
     VALUES (
       $1, $2, $3, 'queued',
       COALESCE($4::timestamptz(3), date_trunc('milliseconds', clock_timestamp())),
       $4::timestamptz(3),
       $5, $6, $7, $8::jsonb
     )
     ON CONFLICT (user_id, idempotency_key) DO NOTHING
     RETURNING ${JOB_COLUMNS}`,
    [
      input.userId,
      jobType,
      resourceId,
      requestedRunAtIso,
      scheduleKind,
      maxAttempts,
      idempotencyKey,
      serializedPayload,
    ],
  );

  if (insertRes.rows[0]) {
    return { status: "enqueued", job: mapRow(insertRes.rows[0]) };
  }

  const existingRes = await tx.query<RawJobRow>(
    `SELECT ${JOB_COLUMNS}
     FROM app.background_jobs
     WHERE user_id = $1 AND idempotency_key = $2`,
    [input.userId, idempotencyKey],
  );

  const existing = existingRes.rows[0];
  if (!existing) {
    throw new JobIdempotencyConflictError();
  }

  if (existing.request_schedule_kind === null) {
    throw new JobIdempotencyConflictError(
      "Existing legacy job lacks original schedule metadata; use a fresh idempotency key.",
    );
  }

  const existingCanonical = serializeCanonicalJobPayload(existing.payload);
  const existingReqMs = existing.requested_run_at
    ? new Date(existing.requested_run_at).getTime()
    : null;
  const newReqMs = requestedRunAt ? requestedRunAt.getTime() : null;

  if (
    existing.job_type !== jobType ||
    (existing.resource_id ?? null) !== resourceId ||
    existing.max_attempts !== maxAttempts ||
    existing.request_schedule_kind !== scheduleKind ||
    existingReqMs !== newReqMs ||
    existingCanonical !== serializedPayload
  ) {
    throw new JobIdempotencyConflictError();
  }

  return { status: "duplicate", job: mapRow(existing) };
}

/**
 * Cancels an owner's `queued` job inside an owner-scoped transaction.
 * Does not mutate `running` or terminal jobs.
 */
export async function cancelQueuedJob(
  tx: TransactionClient,
  userId: string,
  jobId: string,
): Promise<boolean> {
  assertValidUuid(jobId, "jobId");
  const res = await tx.query(
    `UPDATE app.background_jobs
     SET status = 'cancelled',
         completed_at = date_trunc('milliseconds', clock_timestamp()),
         updated_at = date_trunc('milliseconds', clock_timestamp())
     WHERE user_id = $1
       AND id = $2
       AND status = 'queued'`,
    [userId, jobId],
  );
  return (res.rowCount ?? 0) === 1;
}

export async function getJobByIdForUser(
  tx: TransactionClient,
  userId: string,
  jobId: string,
): Promise<BackgroundJobRecord | null> {
  assertValidUuid(jobId, "jobId");
  const res = await tx.query<RawJobRow>(
    `SELECT ${JOB_COLUMNS}
     FROM app.background_jobs
     WHERE user_id = $1 AND id = $2`,
    [userId, jobId],
  );
  return res.rows[0] ? mapRow(res.rows[0]) : null;
}

export async function listJobsForResource(
  tx: TransactionClient,
  userId: string,
  resourceId: string,
): Promise<BackgroundJobRecord[]> {
  assertValidUuid(resourceId, "resourceId");
  const res = await tx.query<RawJobRow>(
    `SELECT ${JOB_COLUMNS}
     FROM app.background_jobs
     WHERE user_id = $1 AND resource_id = $2
     ORDER BY created_at DESC, id DESC
     LIMIT 100`,
    [userId, resourceId],
  );
  return res.rows.map(mapRow);
}

export interface ReclaimExpiredLeasesResult {
  requeued: number;
  deadLettered: number;
}

export async function reclaimExpiredLeases(
  pool: Pool,
  options: { limit?: number } & DeadlineOptions = {},
): Promise<ReclaimExpiredLeasesResult> {
  const limit = Math.min(
    JOB_LIMITS.MAX_BATCH_SIZE,
    Math.max(1, Math.floor(options.limit ?? JOB_LIMITS.MAX_BATCH_SIZE)),
  );
  const { deadlineMs, nowMs } = resolveDeadline(options, 5000);

  return withDeadlineTransaction(
    pool,
    deadlineMs,
    async (tx) => {
      const res = await tx.query<{ status: JobStatus }>(
        `WITH expired AS (
           SELECT id
           FROM app.background_jobs
           WHERE status = 'running'
             AND lease_expires_at <= date_trunc('milliseconds', clock_timestamp())
           ORDER BY lease_expires_at ASC, id ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED
         )
         UPDATE app.background_jobs j
         SET status = CASE
               WHEN j.attempt_count >= j.max_attempts THEN 'dead_letter'
               ELSE 'queued'
             END,
             run_at = CASE
               WHEN j.attempt_count >= j.max_attempts THEN j.run_at
               ELSE date_trunc('milliseconds', clock_timestamp())
             END,
             completed_at = CASE
               WHEN j.attempt_count >= j.max_attempts THEN date_trunc('milliseconds', clock_timestamp())
               ELSE NULL
             END,
             last_error_code = CASE
               WHEN j.attempt_count >= j.max_attempts THEN 'LEASE_EXPIRED_MAX_ATTEMPTS'
               ELSE 'LEASE_EXPIRED'
             END,
             lease_token = NULL,
             lease_owner = NULL,
             lease_expires_at = NULL,
             updated_at = date_trunc('milliseconds', clock_timestamp())
         FROM expired e
         WHERE j.id = e.id
         RETURNING j.status`,
        [limit],
      );

      let requeued = 0;
      let deadLettered = 0;
      for (const row of res.rows) {
        if (row.status === "dead_letter") deadLettered += 1;
        else if (row.status === "queued") requeued += 1;
      }
      return { requeued, deadLettered };
    },
    { nowMs },
  );
}

export interface ClaimJobsOptions extends DeadlineOptions {
  workerId: string;
  batchSize: number;
  leaseDurationMs: number;
  supportedJobTypes?: readonly string[];
}

export async function claimJobs(
  pool: Pool,
  options: ClaimJobsOptions,
): Promise<ClaimedBackgroundJob[]> {
  const workerId = options.workerId.trim().slice(0, JOB_LIMITS.MAX_LEASE_OWNER_LENGTH);
  if (!workerId) {
    throw new Error("workerId is required to claim jobs.");
  }
  const batchSize = Math.min(JOB_LIMITS.MAX_BATCH_SIZE, Math.max(1, Math.floor(options.batchSize)));
  const leaseDurationMs = Math.max(1000, Math.floor(options.leaseDurationMs));
  const hasTypeFilter =
    options.supportedJobTypes !== undefined && options.supportedJobTypes.length > 0;
  const { deadlineMs, nowMs } = resolveDeadline(options, 5000);

  return withDeadlineTransaction(
    pool,
    deadlineMs,
    async (tx) => {
      const res = await tx.query<RawJobRow>(
        `WITH candidate AS (
           SELECT id
           FROM app.background_jobs
           WHERE status = 'queued'
             AND attempt_count < max_attempts
             AND run_at <= date_trunc('milliseconds', clock_timestamp())
             AND ($3::boolean = false OR job_type = ANY($4::text[]))
           ORDER BY run_at ASC, created_at ASC, id ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED
         )
         UPDATE app.background_jobs j
         SET status = 'running',
             attempt_count = j.attempt_count + 1,
             lease_token = gen_random_uuid(),
             lease_owner = $2,
             lease_expires_at = date_trunc('milliseconds', clock_timestamp()) + ($5::double precision * interval '1 millisecond'),
             last_attempt_at = date_trunc('milliseconds', clock_timestamp()),
             updated_at = date_trunc('milliseconds', clock_timestamp())
         FROM candidate c
         WHERE j.id = c.id
         RETURNING ${JOB_COLUMNS.split(",")
           .map((c) => `j.${c.trim()}`)
           .join(", ")}`,
        [
          batchSize,
          workerId,
          hasTypeFilter,
          hasTypeFilter ? [...options.supportedJobTypes!] : [],
          leaseDurationMs,
        ],
      );

      return res.rows.map(mapClaimedRow);
    },
    { nowMs },
  );
}

export interface LeaseFence {
  jobId: string;
  leaseToken: string;
  workerId: string;
}

/**
 * Authoritatively verifies inside an active transaction that a worker STILL
 * holds the valid, unexpired lease for `jobId` (lock-first + `clock_timestamp()`).
 */
export async function verifyLeaseOwnershipTx(
  tx: TransactionClient,
  fence: LeaseFence,
): Promise<boolean> {
  assertValidUuid(fence.jobId, "jobId");
  assertValidUuid(fence.leaseToken, "leaseToken");

  const locked = await tx.query<{ id: string }>(
    `SELECT id FROM app.background_jobs WHERE id = $1 FOR SHARE`,
    [fence.jobId],
  );
  if ((locked.rowCount ?? 0) !== 1) {
    return false;
  }

  const fresh = await tx.query<{ valid: boolean }>(
    `SELECT (
       status = 'running'
       AND lease_token = $2
       AND lease_owner = $3
       AND lease_expires_at > date_trunc('milliseconds', clock_timestamp())
     ) AS valid
     FROM app.background_jobs
     WHERE id = $1`,
    [fence.jobId, fence.leaseToken, fence.workerId],
  );
  return fresh.rows[0]?.valid === true;
}

export async function verifyClaimedJobFenceForStart(
  pool: Pool,
  fence: LeaseFence,
  options: DeadlineOptions = {},
): Promise<{ valid: true; leaseExpiresAt: Date } | { valid: false }> {
  assertValidUuid(fence.jobId, "jobId");
  assertValidUuid(fence.leaseToken, "leaseToken");
  const { deadlineMs, nowMs } = resolveDeadline(options, 3000);

  return withDeadlineTransaction(
    pool,
    deadlineMs,
    async (tx) => {
      const locked = await tx.query<{ id: string }>(
        `SELECT id FROM app.background_jobs WHERE id = $1 FOR SHARE`,
        [fence.jobId],
      );
      if ((locked.rowCount ?? 0) !== 1) {
        return { valid: false };
      }
      const fresh = await tx.query<{ valid: boolean; lease_expires_at: Date | null }>(
        `SELECT
           (status = 'running'
            AND lease_token = $2
            AND lease_owner = $3
            AND lease_expires_at > date_trunc('milliseconds', clock_timestamp())) AS valid,
           lease_expires_at
         FROM app.background_jobs
         WHERE id = $1`,
        [fence.jobId, fence.leaseToken, fence.workerId],
      );
      const row = fresh.rows[0];
      if (!row?.valid || !row.lease_expires_at) {
        return { valid: false };
      }
      return { valid: true, leaseExpiresAt: new Date(row.lease_expires_at) };
    },
    { nowMs },
  );
}

async function runLockedFencedMutation<T>(
  queryable: JobQueryable,
  jobId: string,
  options: DeadlineOptions,
  fn: (tx: TransactionClient) => Promise<T>,
  notFound: T,
): Promise<T> {
  const exec = async (tx: TransactionClient): Promise<T> => {
    const locked = await tx.query<{ id: string }>(
      `SELECT id FROM app.background_jobs WHERE id = $1 FOR UPDATE`,
      [jobId],
    );
    if ((locked.rowCount ?? 0) !== 1) {
      return notFound;
    }
    return fn(tx);
  };

  if (isPool(queryable)) {
    const { deadlineMs, nowMs } = resolveDeadline(options, 5000);
    return withDeadlineTransaction(queryable, deadlineMs, exec, { nowMs });
  }
  return exec(queryable);
}

export async function renewJobLease(
  queryable: JobQueryable,
  fence: LeaseFence & { leaseDurationMs: number } & DeadlineOptions,
): Promise<boolean> {
  assertValidUuid(fence.jobId, "jobId");
  assertValidUuid(fence.leaseToken, "leaseToken");
  const leaseDurationMs = Math.max(1000, Math.floor(fence.leaseDurationMs));

  return runLockedFencedMutation(
    queryable,
    fence.jobId,
    fence,
    async (tx) => {
      const res = await tx.query(
        `UPDATE app.background_jobs
         SET lease_expires_at = date_trunc('milliseconds', clock_timestamp()) + ($4::double precision * interval '1 millisecond'),
             updated_at = date_trunc('milliseconds', clock_timestamp())
         WHERE id = $1
           AND status = 'running'
           AND lease_token = $2
           AND lease_owner = $3
           AND lease_expires_at > date_trunc('milliseconds', clock_timestamp())`,
        [fence.jobId, fence.leaseToken, fence.workerId, leaseDurationMs],
      );
      return (res.rowCount ?? 0) === 1;
    },
    false,
  );
}

export async function completeJobSucceeded(
  queryable: JobQueryable,
  fence: LeaseFence & DeadlineOptions,
): Promise<boolean> {
  assertValidUuid(fence.jobId, "jobId");
  assertValidUuid(fence.leaseToken, "leaseToken");

  return runLockedFencedMutation(
    queryable,
    fence.jobId,
    fence,
    async (tx) => {
      const res = await tx.query(
        `UPDATE app.background_jobs
         SET status = 'succeeded',
             lease_token = NULL,
             lease_owner = NULL,
             lease_expires_at = NULL,
             completed_at = date_trunc('milliseconds', clock_timestamp()),
             last_error_code = NULL,
             updated_at = date_trunc('milliseconds', clock_timestamp())
         WHERE id = $1
           AND status = 'running'
           AND lease_token = $2
           AND lease_owner = $3
           AND lease_expires_at > date_trunc('milliseconds', clock_timestamp())`,
        [fence.jobId, fence.leaseToken, fence.workerId],
      );
      return (res.rowCount ?? 0) === 1;
    },
    false,
  );
}

export interface FailJobAttemptResult {
  updated: boolean;
  nextStatus?: "queued" | "dead_letter";
}

export async function failJobAttempt(
  queryable: JobQueryable,
  input: LeaseFence & {
    errorCode: string;
    permanent: boolean;
    retryDelayMs: number;
  } & DeadlineOptions,
): Promise<FailJobAttemptResult> {
  assertValidUuid(input.jobId, "jobId");
  assertValidUuid(input.leaseToken, "leaseToken");
  const errorCode = jobErrorCodeSchema.parse(input.errorCode);
  const retryDelayMs = Math.max(0, Math.floor(input.retryDelayMs));

  return runLockedFencedMutation(
    queryable,
    input.jobId,
    input,
    async (tx) => {
      const res = await tx.query<{ status: "queued" | "dead_letter" }>(
        `UPDATE app.background_jobs
         SET status = CASE
               WHEN $5::boolean OR attempt_count >= max_attempts THEN 'dead_letter'
               ELSE 'queued'
             END,
             run_at = CASE
               WHEN $5::boolean OR attempt_count >= max_attempts THEN run_at
               ELSE date_trunc('milliseconds', clock_timestamp()) + ($6::double precision * interval '1 millisecond')
             END,
             completed_at = CASE
               WHEN $5::boolean OR attempt_count >= max_attempts THEN date_trunc('milliseconds', clock_timestamp())
               ELSE NULL
             END,
             last_error_code = $4,
             lease_token = NULL,
             lease_owner = NULL,
             lease_expires_at = NULL,
             updated_at = date_trunc('milliseconds', clock_timestamp())
         WHERE id = $1
           AND status = 'running'
           AND lease_token = $2
           AND lease_owner = $3
           AND lease_expires_at > date_trunc('milliseconds', clock_timestamp())
         RETURNING status`,
        [input.jobId, input.leaseToken, input.workerId, errorCode, input.permanent, retryDelayMs],
      );

      if (!res.rows[0]) {
        return { updated: false };
      }
      return { updated: true, nextStatus: res.rows[0].status };
    },
    { updated: false },
  );
}

export async function cleanupTerminalJobs(
  pool: Pool,
  options: { olderThanMs: number; batchSize?: number } & DeadlineOptions,
): Promise<number> {
  const olderThanMs = Math.max(1000, Math.floor(options.olderThanMs));
  const batchSize = Math.min(
    JOB_LIMITS.MAX_CLEANUP_BATCH_SIZE,
    Math.max(1, Math.floor(options.batchSize ?? JOB_LIMITS.DEFAULT_CLEANUP_BATCH_SIZE)),
  );
  const { deadlineMs, nowMs } = resolveDeadline(options, 5000);

  return withDeadlineTransaction(
    pool,
    deadlineMs,
    async (tx) => {
      const res = await tx.query(
        `WITH doomed AS (
           SELECT id
           FROM app.background_jobs
           WHERE status IN ('succeeded', 'dead_letter', 'cancelled')
             AND completed_at < date_trunc('milliseconds', clock_timestamp()) - ($1::double precision * interval '1 millisecond')
           ORDER BY completed_at ASC, id ASC
           LIMIT $2
           FOR UPDATE SKIP LOCKED
         )
         DELETE FROM app.background_jobs j
         USING doomed d
         WHERE j.id = d.id`,
        [olderThanMs, batchSize],
      );
      return res.rowCount ?? 0;
    },
    { nowMs },
  );
}

export async function inspectQueueStats(pool: Pool): Promise<QueueInspectionStats> {
  const res = await pool.query<{
    queued: string;
    due: string;
    running: string;
    expired_leases: string;
    succeeded: string;
    dead_letter: string;
    cancelled: string;
    oldest_due_age_seconds: string | null;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'queued')::text AS queued,
       COUNT(*) FILTER (WHERE status = 'queued' AND run_at <= clock_timestamp())::text AS due,
       COUNT(*) FILTER (WHERE status = 'running')::text AS running,
       COUNT(*) FILTER (WHERE status = 'running' AND lease_expires_at <= clock_timestamp())::text AS expired_leases,
       COUNT(*) FILTER (WHERE status = 'succeeded')::text AS succeeded,
       COUNT(*) FILTER (WHERE status = 'dead_letter')::text AS dead_letter,
       COUNT(*) FILTER (WHERE status = 'cancelled')::text AS cancelled,
       EXTRACT(EPOCH FROM (clock_timestamp() - MIN(run_at) FILTER (WHERE status = 'queued' AND run_at <= clock_timestamp())))::text AS oldest_due_age_seconds
     FROM app.background_jobs`,
  );

  const row = res.rows[0];
  const dueByTypeRes = await pool.query<{ job_type: string; due_count: string }>(
    `SELECT job_type, COUNT(*)::text AS due_count
     FROM app.background_jobs
     WHERE status = 'queued' AND run_at <= clock_timestamp()
     GROUP BY job_type
     ORDER BY job_type ASC
     LIMIT 20`,
  );
  const dueByType: Record<string, number> = {};
  for (const r of dueByTypeRes.rows) {
    if (/^[a-z0-9._-]{1,64}$/.test(r.job_type)) {
      dueByType[r.job_type] = Number(r.due_count ?? 0);
    }
  }
  return {
    queued: Number(row?.queued ?? 0),
    due: Number(row?.due ?? 0),
    running: Number(row?.running ?? 0),
    expiredLeases: Number(row?.expired_leases ?? 0),
    succeeded: Number(row?.succeeded ?? 0),
    deadLetter: Number(row?.dead_letter ?? 0),
    cancelled: Number(row?.cancelled ?? 0),
    oldestDueAgeSeconds:
      row?.oldest_due_age_seconds !== null && row?.oldest_due_age_seconds !== undefined
        ? Math.max(0, Math.round(Number(row.oldest_due_age_seconds)))
        : null,
    dueByType,
  };
}
