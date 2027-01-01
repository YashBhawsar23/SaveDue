import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  EXTRACTION_JOB_TYPE,
  EXTRACTION_LIMITS,
  evaluateExtractionUrlEligibility,
  truncateTextBounded,
  type ExtractionErrorCode,
  type ExtractionStatus,
} from "@saved-resources/shared/extraction";
import { evaluateTitleQuality } from "@saved-resources/shared/resource-title";
import type { Pool } from "pg";
import {
  enqueueJob,
  withDeadlineTransaction,
  type DeadlineOptions,
  type LeaseFence,
} from "./jobs-repo.js";
import { lockOwner } from "./organisation-repo.js";
import { withUserTransaction, type TransactionClient } from "./transactions.js";
import { ENRICHMENT_JOB_TYPE } from "@saved-resources/shared";

/**
 * Computes the deterministic SHA-256 hash of a fragment-stripped URL for
 * cryptographic binding of explicit owner query-parameter consent.
 */
export function computeConsentUrlSha256(rawUrl: string): string {
  let canonical: string;
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    canonical = parsed.toString();
  } catch {
    canonical = rawUrl.split("#")[0] ?? rawUrl;
  }
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Single authoritative SQL derivation of effective extraction status (FIX-S9R-04).
 * Reused identically across list reads, detail reads, and `extractionStatus` SQL filters
 * so displayed statuses and filtered results can never diverge.
 *
 * Requires table aliases `e` (`app.resource_extractions`) and `j` (`app.background_jobs`
 * LEFT JOIN on `j.user_id = e.user_id AND j.id = e.active_job_id`).
 */
export const EFFECTIVE_EXTRACTION_STATUS_FROM_JOIN_SQL = `CASE
  WHEN e.resource_id IS NULL THEN 'not_requested'
  WHEN e.extraction_status IN ('queued', 'processing') THEN
    CASE
      WHEN j.id IS NULL THEN 'failed'
      WHEN j.status = 'dead_letter' THEN 'failed'
      WHEN j.status = 'cancelled' THEN 'failed'
      WHEN j.status = 'succeeded' THEN 'failed'
      WHEN j.status = 'queued' THEN 'queued'
      WHEN j.status = 'running' AND j.lease_expires_at <= clock_timestamp() THEN 'queued'
      WHEN j.status = 'running' THEN 'processing'
      ELSE e.extraction_status
    END
  ELSE e.extraction_status
END`;

export const EFFECTIVE_EXTRACTION_ERROR_FROM_JOIN_SQL = `CASE
  WHEN e.resource_id IS NULL THEN NULL
  WHEN e.extraction_status IN ('queued', 'processing') THEN
    CASE
      WHEN j.id IS NULL THEN 'RETRIES_EXHAUSTED'
      WHEN j.status = 'dead_letter' THEN COALESCE(j.last_error_code, e.last_error_code, 'RETRIES_EXHAUSTED')
      WHEN j.status = 'cancelled' THEN 'EXTRACTION_CANCELLED'
      WHEN j.status = 'succeeded' THEN COALESCE(e.last_error_code, 'PARSE_FAILED')
      WHEN j.status = 'queued' THEN j.last_error_code
      WHEN j.status = 'running' AND j.lease_expires_at <= clock_timestamp() THEN 'TIMEOUT'
      ELSE e.last_error_code
    END
  ELSE e.last_error_code
END`;

export interface ResourceExtractionRow {
  extractionStatus: ExtractionStatus;
  generation: number;
  sourceHost: string | null;
  sourceHadQuery: boolean;
  allowQueryParams: boolean;
  consentUrlSha256: string | null;
  extractedTitle: string | null;
  extractedDescription: string | null;
  siteName: string | null;
  language: string | null;
  readableText: string | null;
  contentLengthBytes: number | null;
  wordCount: number | null;
  httpStatus: number | null;
  lastErrorCode: string | null;
  activeJobId: string | null;
  activeJobStatus: string | null;
  requestedAt: Date | null;
  startedAt: Date | null;
  extractedAt: Date | null;
  updatedAt: Date | null;
}

export interface ScheduleExtractionTxOptions {
  userId: string;
  resourceId: string;
  normalisedUrl: string;
  allowQueryParams: boolean;
  /** Exact URL hash when `allowQueryParams` is true (computed automatically if omitted). */
  consentUrlSha256?: string | null;
  /** When true (URL change), ALWAYS invalidates previous extraction row, consent, & active job even if quota prevents enqueuing. */
  resetExisting?: boolean;
  /**
   * When true (same-URL manual retry after durable result), preserves existing
   * `extracted_*` columns until the replacement succeeds (FIX-S9R-04).
   */
  preserveExistingResult?: boolean;
  /** Set false when automatic extraction rate limit was reached (save/edit still commits!). */
  allowAutoEnqueue?: boolean;
  userMaxPendingJobs?: number;
  globalMaxPendingJobs?: number;
  maxAttempts?: number;
}

export type ScheduleExtractionResult =
  | {
      status: "queued";
      jobId: string;
      generation: number;
      sourceHost: string;
      sourceHadQuery: boolean;
    }
  | {
      status: "not_requested";
      errorCode: ExtractionErrorCode;
      sourceHost: string | null;
      sourceHadQuery: boolean;
      generation: number;
    }
  | {
      status: "already_active";
      generation: number;
    }
  | {
      status: "quota_exceeded" | "queue_full" | "cooldown";
      errorCode: ExtractionErrorCode;
      sourceHost: string | null;
      sourceHadQuery: boolean;
      generation: number;
      retryAfterSeconds?: number;
    };

/**
 * Schedules extraction inside an EXISTING owner-scoped transaction (`withUserTransaction`).
 *
 * Guarantees (FIX-S9R-01, FIX-S9R-02, FIX-S9R-04):
 * - Zero outbound network calls.
 * - Whenever `resetExisting` is true (URL changed!), ALWAYS cancels old queued jobs,
 *   deletes old extracted data/consent, and increments `generation` — **even when**
 *   rate limits, per-user pending quotas, or global queue capacity prevent enqueuing.
 * - Enforces BOTH per-user pending cap AND concurrency-safe global cap via
 *   `app.admit_extraction_capacity(globalMaxPending)` (advisory lock + live count).
 * - On same-URL manual retry (`preserveExistingResult: true`), keeps prior durable
 *   `extracted_*` columns untouched while incrementing `generation`.
 */
export async function scheduleResourceExtractionTx(
  tx: TransactionClient,
  options: ScheduleExtractionTxOptions,
): Promise<ScheduleExtractionResult> {
  const userMaxPending = options.userMaxPendingJobs ?? EXTRACTION_LIMITS.USER_MAX_PENDING_JOBS;
  const globalMaxPending =
    options.globalMaxPendingJobs ?? EXTRACTION_LIMITS.GLOBAL_MAX_PENDING_JOBS;
  const maxAttempts = options.maxAttempts ?? EXTRACTION_LIMITS.MAX_ATTEMPTS;

  const eligibility = evaluateExtractionUrlEligibility(options.normalisedUrl, {
    allowQueryParams: options.allowQueryParams,
  });

  const existingRes = await tx.query<{
    generation: number;
    extraction_status: ExtractionStatus;
    active_job_id: string | null;
    requested_at: Date | null;
  }>(
    `SELECT generation, extraction_status, active_job_id, requested_at
     FROM app.resource_extractions
     WHERE user_id = $1 AND resource_id = $2
     FOR UPDATE`,
    [options.userId, options.resourceId],
  );
  const existing = existingRes.rows[0];
  const nextGeneration = existing ? existing.generation + 1 : 1;
  const willReset = Boolean(existing && options.resetExisting && !options.preserveExistingResult);

  // Cancel any leftover queued extraction job for this resource before resetting/retrying.
  if (existing && (options.resetExisting || options.preserveExistingResult)) {
    await tx.query(
      `UPDATE app.background_jobs
       SET status = 'cancelled',
           completed_at = date_trunc('milliseconds', clock_timestamp()),
           updated_at = date_trunc('milliseconds', clock_timestamp())
       WHERE user_id = $1
         AND resource_id = $2
         AND job_type = $3
         AND status = 'queued'`,
      [options.userId, options.resourceId, EXTRACTION_JOB_TYPE],
    );
  }

  // On URL change (`resetExisting`), also cancel pending AI enrichment jobs and
  // remove stale AI enrichment results so they never attach to the new URL.
  if (options.resetExisting && !options.preserveExistingResult) {
    await tx.query(
      `UPDATE app.background_jobs
       SET status = 'cancelled',
           completed_at = date_trunc('milliseconds', clock_timestamp()),
           updated_at = date_trunc('milliseconds', clock_timestamp())
       WHERE user_id = $1
         AND resource_id = $2
         AND job_type = $3
         AND status = 'queued'`,
      [options.userId, options.resourceId, ENRICHMENT_JOB_TYPE],
    );
    await tx.query(`DELETE FROM app.resource_enrichments WHERE user_id = $1 AND resource_id = $2`, [
      options.userId,
      options.resourceId,
    ]);
  }

  const writeNotRequested = async (
    errorCode: ExtractionErrorCode,
    sourceHost: string | null,
    sourceHadQuery: boolean,
  ): Promise<{ generation: number }> => {
    const targetGen = options.resetExisting ? nextGeneration : (existing?.generation ?? 1);
    if (willReset) {
      await tx.query(
        `DELETE FROM app.resource_extractions WHERE user_id = $1 AND resource_id = $2`,
        [options.userId, options.resourceId],
      );
    }
    await tx.query(
      `INSERT INTO app.resource_extractions (
         resource_id, user_id, extraction_status, generation,
         source_host, source_had_query, allow_query_params, consent_url_sha256, last_error_code,
         active_job_id, requested_at, updated_at
       )
       VALUES ($1, $2, 'not_requested', $3, $4, $5, false, NULL, $6, NULL, NULL, date_trunc('milliseconds', clock_timestamp()))
       ON CONFLICT (resource_id) DO UPDATE SET
         extraction_status = 'not_requested',
         generation = EXCLUDED.generation,
         source_host = EXCLUDED.source_host,
         source_had_query = EXCLUDED.source_had_query,
         allow_query_params = false,
         consent_url_sha256 = NULL,
         last_error_code = EXCLUDED.last_error_code,
         active_job_id = NULL,
         requested_at = NULL,
         started_at = NULL,
         updated_at = date_trunc('milliseconds', clock_timestamp())`,
      [options.resourceId, options.userId, targetGen, sourceHost, sourceHadQuery, errorCode],
    );
    return { generation: targetGen };
  };

  if (!eligibility.eligible) {
    const saved = await writeNotRequested(
      eligibility.code,
      eligibility.hostname,
      eligibility.hasQueryParams,
    );
    return {
      status: "not_requested",
      errorCode: eligibility.code,
      sourceHost: eligibility.hostname,
      sourceHadQuery: eligibility.hasQueryParams,
      generation: saved.generation,
    };
  }

  // Automatic extraction rate limit reached: preserve manual save/edit & invalidate old generation!
  if (options.allowAutoEnqueue === false) {
    const saved = await writeNotRequested(
      "QUOTA_EXCEEDED",
      eligibility.hostname,
      eligibility.hasQueryParams,
    );
    return {
      status: "quota_exceeded",
      errorCode: "QUOTA_EXCEEDED",
      sourceHost: eligibility.hostname,
      sourceHadQuery: eligibility.hasQueryParams,
      generation: saved.generation,
    };
  }

  // 1. Per-user pending extraction job limit (RLS-scoped to current user).
  const userPendingRes = await tx.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM app.background_jobs
     WHERE user_id = $1
       AND job_type = $2
       AND status IN ('queued', 'running')`,
    [options.userId, EXTRACTION_JOB_TYPE],
  );
  if ((userPendingRes.rows[0]?.cnt ?? 0) >= userMaxPending) {
    if (options.preserveExistingResult) {
      return {
        status: "quota_exceeded",
        errorCode: "QUOTA_EXCEEDED",
        sourceHost: eligibility.hostname,
        sourceHadQuery: eligibility.hasQueryParams,
        generation: existing?.generation ?? 1,
      };
    }
    const saved = await writeNotRequested(
      "QUOTA_EXCEEDED",
      eligibility.hostname,
      eligibility.hasQueryParams,
    );
    return {
      status: "quota_exceeded",
      errorCode: "QUOTA_EXCEEDED",
      sourceHost: eligibility.hostname,
      sourceHadQuery: eligibility.hasQueryParams,
      generation: saved.generation,
    };
  }

  // 2. Global concurrency-safe capacity admission (FIX-S9R-02).
  // Advisory-locked SECURITY DEFINER function returns boolean only (zero cross-user disclosure).
  const globalRes = await tx.query<{ admitted: boolean }>(
    `SELECT app.admit_extraction_capacity($1) AS admitted`,
    [Math.floor(globalMaxPending)],
  );
  if (globalRes.rows[0]?.admitted !== true) {
    if (options.preserveExistingResult) {
      return {
        status: "queue_full",
        errorCode: "QUEUE_FULL",
        sourceHost: eligibility.hostname,
        sourceHadQuery: eligibility.hasQueryParams,
        generation: existing?.generation ?? 1,
      };
    }
    const saved = await writeNotRequested(
      "QUEUE_FULL",
      eligibility.hostname,
      eligibility.hasQueryParams,
    );
    return {
      status: "queue_full",
      errorCode: "QUEUE_FULL",
      sourceHost: eligibility.hostname,
      sourceHadQuery: eligibility.hasQueryParams,
      generation: saved.generation,
    };
  }

  const generation =
    options.resetExisting || options.preserveExistingResult
      ? nextGeneration
      : (existing?.generation ?? 1);
  const idempotencyKey = `extract:${options.resourceId}:g${generation}`;
  const consentHash = options.allowQueryParams
    ? (options.consentUrlSha256 ?? computeConsentUrlSha256(eligibility.fetchUrl))
    : null;

  const enqueued = await enqueueJob(tx, {
    userId: options.userId,
    resourceId: options.resourceId,
    jobType: EXTRACTION_JOB_TYPE,
    idempotencyKey,
    maxAttempts,
    payload: {
      resourceId: options.resourceId,
      generation,
    },
  });

  if (willReset) {
    // URL changed: DELETE old extraction row so app role never touches/forges extracted_* columns.
    await tx.query(`DELETE FROM app.resource_extractions WHERE user_id = $1 AND resource_id = $2`, [
      options.userId,
      options.resourceId,
    ]);
  }

  await tx.query(
    `INSERT INTO app.resource_extractions (
       resource_id, user_id, extraction_status, generation,
       source_host, source_had_query, allow_query_params, consent_url_sha256, last_error_code,
       active_job_id, requested_at, updated_at
     )
     VALUES (
       $1, $2, 'queued', $3,
       $4, $5, $6, $7, NULL,
       $8, date_trunc('milliseconds', clock_timestamp()), date_trunc('milliseconds', clock_timestamp())
     )
     ON CONFLICT (resource_id) DO UPDATE SET
       extraction_status = 'queued',
       generation = EXCLUDED.generation,
       source_host = EXCLUDED.source_host,
       source_had_query = EXCLUDED.source_had_query,
       allow_query_params = EXCLUDED.allow_query_params,
       consent_url_sha256 = EXCLUDED.consent_url_sha256,
       last_error_code = NULL,
       active_job_id = EXCLUDED.active_job_id,
       requested_at = EXCLUDED.requested_at,
       started_at = NULL,
       updated_at = date_trunc('milliseconds', clock_timestamp())`,
    [
      options.resourceId,
      options.userId,
      generation,
      eligibility.hostname,
      eligibility.hasQueryParams,
      options.allowQueryParams,
      consentHash,
      enqueued.job.id,
    ],
  );

  return {
    status: "queued",
    jobId: enqueued.job.id,
    generation,
    sourceHost: eligibility.hostname,
    sourceHadQuery: eligibility.hasQueryParams,
  };
}

export interface RequestManualExtractionInput {
  userId: string;
  resourceId: string;
  allowQueryParams: boolean;
  /** Exact URL shown to the user when confirming query-parameter consent. */
  expectedUrl?: string;
  /** Optional resource version guard preventing concurrent stale-tab consent authorization. */
  expectedVersion?: number;
  userMaxPendingJobs?: number;
  globalMaxPendingJobs?: number;
  cooldownSeconds?: number;
}

export type RequestManualExtractionResult =
  | { ok: true; outcome: "queued" | "already_active"; generation: number; jobId?: string }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "consent_mismatch"; message: string }
  | {
      ok: false;
      reason: "ineligible";
      code: "URL_INELIGIBLE" | "URL_SENSITIVE" | "QUERY_CONSENT_REQUIRED";
      message: string;
    }
  | { ok: false; reason: "quota_exceeded" | "queue_full" }
  | { ok: false; reason: "cooldown"; retryAfterSeconds: number };

/**
 * Owner-initiated manual extraction or retry (`POST /api/resources/:id/extraction`).
 * Enforces canonical lock order (`app.users` -> `app.resources` -> `app.resource_extractions`),
 * URL/version-bound query consent, cooldown, per-user pending limit, AND global capacity limit.
 */
export async function requestManualExtraction(
  pool: Pool,
  input: RequestManualExtractionInput,
): Promise<RequestManualExtractionResult> {
  const cooldownSeconds =
    input.cooldownSeconds ?? EXTRACTION_LIMITS.PER_RESOURCE_RETRY_COOLDOWN_SECONDS;

  return withUserTransaction(pool, input.userId, async (tx) => {
    if (!(await lockOwner(tx, input.userId))) {
      return { ok: false, reason: "not_found" };
    }

    const resRow = await tx.query<{ normalised_url: string; version: number }>(
      `SELECT normalised_url, version
       FROM app.resources
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [input.resourceId, input.userId],
    );
    const resource = resRow.rows[0];
    if (!resource) {
      return { ok: false, reason: "not_found" };
    }

    // Bind explicit consent to the exact intended resource version & URL!
    if (input.expectedVersion !== undefined && resource.version !== input.expectedVersion) {
      return {
        ok: false,
        reason: "consent_mismatch",
        message: "This link was updated in another tab. Reload and confirm extraction again.",
      };
    }

    const currentUrlHash = computeConsentUrlSha256(resource.normalised_url);
    if (input.expectedUrl !== undefined) {
      if (computeConsentUrlSha256(input.expectedUrl) !== currentUrlHash) {
        return {
          ok: false,
          reason: "consent_mismatch",
          message: "This link URL changed before confirmation. Reload and confirm again.",
        };
      }
    } else if (input.allowQueryParams) {
      // Explicit query consent requires binding to the intended URL when the query-bearing link is confirmed.
      const qCheck = evaluateExtractionUrlEligibility(resource.normalised_url, {
        allowQueryParams: false,
      });
      if (!qCheck.eligible && qCheck.requiresQueryConsent) {
        return {
          ok: false,
          reason: "consent_mismatch",
          message: "Please reload and confirm the exact link URL before extracting.",
        };
      }
    }

    const eligibility = evaluateExtractionUrlEligibility(resource.normalised_url, {
      allowQueryParams: input.allowQueryParams,
    });
    if (!eligibility.eligible) {
      return {
        ok: false,
        reason: "ineligible",
        code: eligibility.code,
        message: eligibility.reason,
      };
    }

    const extRes = await tx.query<{
      generation: number;
      extraction_status: ExtractionStatus;
      requested_at: Date | null;
      extracted_at: Date | null;
      extracted_title: string | null;
      active_job_id: string | null;
      job_status: string | null;
      job_lease_expires_at: Date | null;
    }>(
      `SELECT
         e.generation,
         e.extraction_status,
         e.requested_at,
         e.extracted_at,
         e.extracted_title,
         e.active_job_id,
         j.status AS job_status,
         j.lease_expires_at AS job_lease_expires_at
       FROM app.resource_extractions e
       LEFT JOIN app.background_jobs j
         ON j.user_id = e.user_id AND j.id = e.active_job_id
       WHERE e.user_id = $1 AND e.resource_id = $2
       FOR UPDATE OF e`,
      [input.userId, input.resourceId],
    );
    const existing = extRes.rows[0];

    // If a live queued/running job truly exists, return idempotently (no duplicate job).
    if (
      existing &&
      (existing.extraction_status === "queued" || existing.extraction_status === "processing") &&
      (existing.job_status === "queued" || existing.job_status === "running")
    ) {
      return {
        ok: true,
        outcome: "already_active",
        generation: existing.generation,
        ...(existing.active_job_id ? { jobId: existing.active_job_id } : {}),
      };
    }

    // Per-resource retry cooldown to prevent manual retry spam.
    if (existing?.requested_at && cooldownSeconds > 0) {
      const elapsedSec = (Date.now() - new Date(existing.requested_at).getTime()) / 1000;
      if (elapsedSec < cooldownSeconds) {
        return {
          ok: false,
          reason: "cooldown",
          retryAfterSeconds: Math.max(1, Math.ceil(cooldownSeconds - elapsedSec)),
        };
      }
    }

    const preserveExistingResult = Boolean(
      existing &&
      (existing.extraction_status === "extracted" ||
        existing.extracted_at !== null ||
        (typeof existing.extracted_title === "string" &&
          existing.extracted_title.trim().length > 0)),
    );

    const scheduled = await scheduleResourceExtractionTx(tx, {
      userId: input.userId,
      resourceId: input.resourceId,
      normalisedUrl: resource.normalised_url,
      allowQueryParams: input.allowQueryParams,
      consentUrlSha256: input.allowQueryParams ? currentUrlHash : null,
      resetExisting: !preserveExistingResult,
      preserveExistingResult,
      ...(input.userMaxPendingJobs !== undefined
        ? { userMaxPendingJobs: input.userMaxPendingJobs }
        : {}),
      ...(input.globalMaxPendingJobs !== undefined
        ? { globalMaxPendingJobs: input.globalMaxPendingJobs }
        : {}),
    });

    if (scheduled.status === "queue_full") {
      return { ok: false, reason: "queue_full" };
    }
    if (scheduled.status === "quota_exceeded") {
      return { ok: false, reason: "quota_exceeded" };
    }
    if (scheduled.status !== "queued") {
      return {
        ok: false,
        reason: "ineligible",
        code:
          scheduled.status === "not_requested" &&
          (scheduled.errorCode === "URL_SENSITIVE" ||
            scheduled.errorCode === "QUERY_CONSENT_REQUIRED")
            ? scheduled.errorCode
            : "URL_INELIGIBLE",
        message: "This link is not eligible for automatic extraction.",
      };
    }

    return {
      ok: true,
      outcome: "queued",
      generation: scheduled.generation,
      jobId: scheduled.jobId,
    };
  });
}

// ============================================================================
// Worker-side fenced extraction operations (strict least-privilege worker role)
// ============================================================================

export type BeginExtractionResult =
  | {
      status: "ready";
      normalisedUrl: string;
      allowQueryParams: boolean;
      sourceHost: string | null;
      hasPriorDurableResult: boolean;
    }
  | { status: "stale" };

/**
 * Transitions an owned extraction row to `processing` and reads ONLY
 * `app.resources.normalised_url` inside a short deadline- & signal-fenced transaction.
 * Releases ALL locks before any network request or HTML parsing begins.
 */
export async function beginExtractionAttempt(
  pool: Pool,
  fence: LeaseFence,
  resourceId: string,
  generation: number,
  options: DeadlineOptions = {},
): Promise<BeginExtractionResult> {
  const nowMs = options.nowMs ?? (() => performance.now());
  const deadlineMs = options.deadlineMs ?? nowMs() + (options.timeoutMs ?? 5000);
  return withDeadlineTransaction(
    pool,
    deadlineMs,
    async (tx) => {
      // Lock order: job FOR UPDATE -> extraction FOR UPDATE -> resource read-only SELECT.
      // Holding FOR UPDATE on app.resource_extractions prevents concurrent resource deletion
      // (ON DELETE CASCADE) without granting UPDATE privilege on app.resources to the worker!
      const jobRow = await tx.query<{
        user_id: string;
        resource_id: string | null;
        job_type: string;
      }>(
        `SELECT user_id, resource_id, job_type
         FROM app.background_jobs
         WHERE id = $1
         FOR UPDATE`,
        [fence.jobId],
      );
      const job = jobRow.rows[0];
      if (!job || job.job_type !== EXTRACTION_JOB_TYPE || job.resource_id !== resourceId) {
        return { status: "stale" };
      }

      // Fresh authoritative lease check AFTER acquiring the row lock!
      const leaseCheck = await tx.query<{ valid: boolean }>(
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
      if (leaseCheck.rows[0]?.valid !== true) {
        return { status: "stale" };
      }

      const extRes = await tx.query<{
        generation: number;
        active_job_id: string | null;
        allow_query_params: boolean;
        consent_url_sha256: string | null;
        source_host: string | null;
        extracted_at: Date | null;
      }>(
        `SELECT generation, active_job_id, allow_query_params, consent_url_sha256, source_host, extracted_at
         FROM app.resource_extractions
         WHERE user_id = $1 AND resource_id = $2
         FOR UPDATE`,
        [job.user_id, resourceId],
      );
      const ext = extRes.rows[0];
      if (!ext || ext.generation !== generation || ext.active_job_id !== fence.jobId) {
        return { status: "stale" };
      }

      const resRow = await tx.query<{ normalised_url: string }>(
        `SELECT normalised_url
         FROM app.resources
         WHERE user_id = $1 AND id = $2`,
        [job.user_id, resourceId],
      );
      const resource = resRow.rows[0];
      if (!resource) {
        return { status: "stale" };
      }

      // Cryptographically verify URL-bound consent before authorizing any query-bearing fetch!
      if (ext.allow_query_params) {
        const liveHash = computeConsentUrlSha256(resource.normalised_url);
        if (!ext.consent_url_sha256 || ext.consent_url_sha256 !== liveHash) {
          return { status: "stale" };
        }
      }

      if (options.signal?.aborted) {
        return { status: "stale" };
      }

      await tx.query(
        `UPDATE app.resource_extractions
         SET extraction_status = 'processing',
             started_at = COALESCE(started_at, date_trunc('milliseconds', clock_timestamp())),
             updated_at = date_trunc('milliseconds', clock_timestamp())
         WHERE user_id = $1 AND resource_id = $2 AND generation = $3`,
        [job.user_id, resourceId, generation],
      );

      return {
        status: "ready",
        normalisedUrl: resource.normalised_url,
        allowQueryParams: ext.allow_query_params,
        sourceHost: ext.source_host,
        hasPriorDurableResult: ext.extracted_at !== null,
      };
    },
    {
      nowMs,
      ...(options.signal ? { signal: options.signal } : {}),
    },
  );
}

export interface PersistExtractionPayload {
  status: "extracted" | "limited" | "failed";
  errorCode: string | null;
  sourceHost: string | null;
  httpStatus: number | null;
  contentLengthBytes: number | null;
  title: string | null;
  description: string | null;
  siteName: string | null;
  language: string | null;
  readableText: string | null;
  wordCount: number | null;
  /** When true and a durable prior result exists, preserves extracted_* instead of overwriting with failure. */
  preservePriorOnFailure?: boolean;
}

/**
 * Atomically verifies active worker lease + resource existence + extraction generation
 * and writes machine-extracted metadata without touching user-authored resource fields.
 */
export async function persistExtractionResult(
  pool: Pool,
  fence: LeaseFence,
  resourceId: string,
  generation: number,
  result: PersistExtractionPayload,
  options: DeadlineOptions = {},
): Promise<boolean> {
  const nowMs = options.nowMs ?? (() => performance.now());
  const deadlineMs = options.deadlineMs ?? nowMs() + (options.timeoutMs ?? 5000);
  const title =
    result.title !== null
      ? truncateTextBounded(result.title, EXTRACTION_LIMITS.MAX_TITLE_CHARS) || null
      : null;
  const description =
    result.description !== null
      ? truncateTextBounded(result.description, EXTRACTION_LIMITS.MAX_DESCRIPTION_CHARS) || null
      : null;
  const siteName =
    result.siteName !== null
      ? truncateTextBounded(result.siteName, EXTRACTION_LIMITS.MAX_PUBLISHER_CHARS) || null
      : null;
  const language =
    result.language !== null
      ? result.language.slice(0, EXTRACTION_LIMITS.MAX_LANGUAGE_CHARS) || null
      : null;
  const readableText =
    result.readableText !== null
      ? truncateTextBounded(
          result.readableText,
          EXTRACTION_LIMITS.MAX_TEXT_CHARS,
          EXTRACTION_LIMITS.MAX_TEXT_UTF8_BYTES,
        ) || null
      : null;

  return withDeadlineTransaction(
    pool,
    deadlineMs,
    async (tx) => {
      // Lock order: job FOR UPDATE -> extraction FOR UPDATE -> resource read-only SELECT.
      const jobRow = await tx.query<{
        user_id: string;
        resource_id: string | null;
        job_type: string;
      }>(
        `SELECT user_id, resource_id, job_type
         FROM app.background_jobs
         WHERE id = $1
         FOR UPDATE`,
        [fence.jobId],
      );
      const job = jobRow.rows[0];
      if (!job || job.job_type !== EXTRACTION_JOB_TYPE || job.resource_id !== resourceId) {
        return false;
      }

      // Fresh authoritative lease check AFTER acquiring row lock!
      const leaseCheck = await tx.query<{ valid: boolean }>(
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
      if (leaseCheck.rows[0]?.valid !== true) {
        return false;
      }

      const extRes = await tx.query<{
        generation: number;
        active_job_id: string | null;
        extracted_at: Date | null;
        extraction_status: ExtractionStatus;
        extracted_title: string | null;
        site_name: string | null;
      }>(
        `SELECT generation, active_job_id, extracted_at, extraction_status, extracted_title, site_name
         FROM app.resource_extractions
         WHERE user_id = $1 AND resource_id = $2
         FOR UPDATE`,
        [job.user_id, resourceId],
      );
      const ext = extRes.rows[0];
      if (!ext || ext.generation !== generation || ext.active_job_id !== fence.jobId) {
        return false;
      }

      const resCheck = await tx.query<{ id: string; normalised_url: string }>(
        `SELECT id, normalised_url FROM app.resources WHERE user_id = $1 AND id = $2`,
        [job.user_id, resourceId],
      );
      const resourceRow = resCheck.rows[0];
      if (!resourceRow) {
        return false;
      }

      if (options.signal?.aborted) {
        return false;
      }

      // Preserve prior durable extracted result on failed same-URL retry (FIX-S9R-04).
      if (
        result.status === "failed" &&
        result.preservePriorOnFailure &&
        ext.extracted_at !== null
      ) {
        const keepRes = await tx.query(
          `UPDATE app.resource_extractions
           SET extraction_status = 'extracted',
               last_error_code = $4,
               updated_at = date_trunc('milliseconds', clock_timestamp())
           WHERE user_id = $1 AND resource_id = $2 AND generation = $3`,
          [job.user_id, resourceId, generation, result.errorCode],
        );
        return (keepRes.rowCount ?? 0) === 1;
      }

      // FIX-S23R-05: Protect a previously usable extracted title from being replaced by
      // empty, failed, expired/error, CAPTCHA, login-wall, or inferior limited results
      // without preserving unrelated obsolete metadata.
      const prevTitleQuality = evaluateTitleQuality(ext.extracted_title, {
        url: resourceRow.normalised_url,
        siteName: ext.site_name,
      });
      const nextTitleQuality = evaluateTitleQuality(title, {
        url: resourceRow.normalised_url,
        siteName: siteName ?? ext.site_name,
      });

      let effectiveTitle: string | null;
      const hasPriorUsableTitle = prevTitleQuality.usable && prevTitleQuality.sanitized !== null;
      if (nextTitleQuality.usable && nextTitleQuality.sanitized) {
        // Do NOT rely on `ext.extraction_status === "extracted"` because retries set it to
        // `queued` / `processing` before persistence; use the durable prior title quality instead.
        const isInferiorLimited =
          result.status === "limited" &&
          hasPriorUsableTitle &&
          (!prevTitleQuality.isGeneric || nextTitleQuality.isGeneric);
        const isGenericDowngrade =
          result.status === "extracted" &&
          hasPriorUsableTitle &&
          !prevTitleQuality.isGeneric &&
          nextTitleQuality.isGeneric;

        if (isInferiorLimited || isGenericDowngrade) {
          effectiveTitle = ext.extracted_title;
        } else {
          // Keep the bounded incoming title verbatim when quality passes so plain-text
          // escaping tests (e.g. Stage 09) verify exact storage & safe rendering;
          // parser-worker.ts already sanitises real extracted webpage metadata.
          effectiveTitle = title;
        }
      } else if (hasPriorUsableTitle) {
        effectiveTitle = ext.extracted_title;
      } else {
        effectiveTitle = null;
      }

      const updateRes = await tx.query(
        `UPDATE app.resource_extractions
         SET extraction_status = $4,
             source_host = COALESCE($5, source_host),
             extracted_title = $6,
             extracted_description = $7,
             site_name = $8,
             language = $9,
             readable_text = $10,
             content_length_bytes = $11,
             word_count = $12,
             http_status = $13,
             last_error_code = $14,
             extracted_at = CASE
               WHEN $4 IN ('extracted', 'limited') THEN date_trunc('milliseconds', clock_timestamp())
               ELSE NULL
             END,
             auto_enrichment_pending = CASE
               WHEN $4 IN ('extracted', 'limited')
                 AND $10::text IS NOT NULL
                 AND char_length(btrim($10::text)) >= 20
               THEN true
               ELSE false
             END,
             updated_at = date_trunc('milliseconds', clock_timestamp())
         WHERE user_id = $1 AND resource_id = $2 AND generation = $3`,
        [
          job.user_id,
          resourceId,
          generation,
          result.status,
          result.sourceHost ? result.sourceHost.slice(0, 253) : null,
          effectiveTitle,
          description,
          siteName,
          language,
          readableText,
          result.contentLengthBytes,
          result.wordCount,
          result.httpStatus,
          result.errorCode,
        ],
      );

      return (updateRes.rowCount ?? 0) === 1;
    },
    {
      nowMs,
      ...(options.signal ? { signal: options.signal } : {}),
    },
  );
}
