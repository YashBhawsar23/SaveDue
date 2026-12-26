import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  AI_LIMITS,
  ENRICHMENT_JOB_TYPE,
  ENRICHMENT_PROMPT_VERSION,
  ENRICHMENT_SCHEMA_VERSION,
  MAX_TAGS_PER_RESOURCE,
  dictionaryName,
  normalizeOrganisationCandidate,
  type AiErrorCode,
  type AiStructuredOutput,
  type DeadlineCandidate,
  type EnrichmentPurpose,
  type EnrichmentStatus,
  type ReviewSuggestionRequest,
  type SuggestionReviewDecision,
  type SuggestionReviews,
} from "@saved-resources/shared";
import type { Pool } from "pg";
import {
  enqueueJob,
  withDeadlineTransaction,
  type DeadlineOptions,
  type LeaseFence,
} from "./jobs-repo.js";
import { lockOwner } from "./organisation-repo.js";
import { withUserTransaction, type TransactionClient } from "./transactions.js";

/**
 * Single authoritative SQL derivation of effective enrichment status.
 * Reconciles active queued/processing rows against live `app.background_jobs`
 * status and lease expiration so stale/dead-lettered/cancelled jobs never
 * appear stuck.
 *
 * Requires aliases `en` (`app.resource_enrichments`) and `ej`
 * (`app.background_jobs` LEFT JOIN on `ej.user_id = en.user_id AND ej.id = en.active_job_id`).
 */
export const EFFECTIVE_ENRICHMENT_STATUS_FROM_JOIN_SQL = `CASE
  WHEN en.resource_id IS NULL THEN 'not_requested'
  WHEN en.enrichment_status IN ('queued', 'processing') THEN
    CASE
      WHEN ej.id IS NULL THEN 'failed'
      WHEN ej.status = 'dead_letter' THEN 'failed'
      WHEN ej.status = 'cancelled' THEN 'failed'
      WHEN ej.status = 'succeeded' THEN 'failed'
      WHEN ej.status = 'queued' THEN 'queued'
      WHEN ej.status = 'running' AND ej.lease_expires_at <= clock_timestamp() THEN 'queued'
      WHEN ej.status = 'running' THEN 'processing'
      ELSE en.enrichment_status
    END
  ELSE en.enrichment_status
END`;

export const EFFECTIVE_ENRICHMENT_ERROR_FROM_JOIN_SQL = `CASE
  WHEN en.resource_id IS NULL THEN NULL
  WHEN en.enrichment_status IN ('queued', 'processing') THEN
    CASE
      WHEN ej.id IS NULL THEN 'RETRIES_EXHAUSTED'
      WHEN ej.status = 'dead_letter' THEN COALESCE(ej.last_error_code, en.last_error_code, 'RETRIES_EXHAUSTED')
      WHEN ej.status = 'cancelled' THEN 'ENRICHMENT_CANCELLED'
      WHEN ej.status = 'succeeded' THEN COALESCE(en.last_error_code, 'INVALID_AI_OUTPUT')
      WHEN ej.status = 'queued' THEN ej.last_error_code
      WHEN ej.status = 'running' AND ej.lease_expires_at <= clock_timestamp() THEN 'PROVIDER_TIMEOUT'
      ELSE en.last_error_code
    END
  ELSE en.last_error_code
END`;

// ============================================================================
// User AI preference (opt-in consent)
// ============================================================================

export interface AiPreferencesRecord {
  userId: string;
  aiEnrichmentEnabled: boolean;
  updatedAt: Date;
}

export async function getUserAiPreferences(
  pool: Pool,
  userId: string,
): Promise<AiPreferencesRecord> {
  return withUserTransaction(pool, userId, async (tx) => {
    await tx.query(
      `INSERT INTO app.user_preferences (user_id, timezone)
       VALUES ($1, 'UTC')
       ON CONFLICT (user_id) DO NOTHING`,
      [userId],
    );
    const res = await tx.query<{
      user_id: string;
      ai_enrichment_enabled: boolean;
      updated_at: Date;
    }>(
      `SELECT user_id, ai_enrichment_enabled, updated_at
       FROM app.user_preferences
       WHERE user_id = $1`,
      [userId],
    );
    const row = res.rows[0];
    if (!row) throw new Error("Failed to read AI preferences.");
    return {
      userId: row.user_id,
      aiEnrichmentEnabled: row.ai_enrichment_enabled,
      updatedAt: row.updated_at,
    };
  });
}

/**
 * Updates owner AI consent preference atomically. When disabling AI (`false`),
 * immediately cancels any pending queued `resource.enrich` jobs for this owner
 * and marks them `disabled` so no future worker dispatch occurs.
 */
export async function updateUserAiPreferences(
  pool: Pool,
  userId: string,
  aiEnrichmentEnabled: boolean,
): Promise<{ preferences: AiPreferencesRecord; cancelledJobs: number }> {
  return withUserTransaction(pool, userId, async (tx) => {
    await tx.query(
      `INSERT INTO app.user_preferences (user_id, timezone, ai_enrichment_enabled)
       VALUES ($1, 'UTC', $2)
       ON CONFLICT (user_id) DO UPDATE
       SET ai_enrichment_enabled = EXCLUDED.ai_enrichment_enabled,
           updated_at = date_trunc('milliseconds', clock_timestamp())
       WHERE app.user_preferences.user_id = $1`,
      [userId, aiEnrichmentEnabled],
    );

    let cancelledJobs = 0;
    if (!aiEnrichmentEnabled) {
      const cancelRes = await tx.query(
        `UPDATE app.background_jobs
         SET status = 'cancelled',
             completed_at = date_trunc('milliseconds', clock_timestamp()),
             updated_at = date_trunc('milliseconds', clock_timestamp())
         WHERE user_id = $1
           AND job_type = $2
           AND status = 'queued'`,
        [userId, ENRICHMENT_JOB_TYPE],
      );
      cancelledJobs = cancelRes.rowCount ?? 0;

      await tx.query(
        `UPDATE app.resource_enrichments
         SET enrichment_status = 'disabled',
             last_error_code = 'AI_DISABLED',
             active_job_id = NULL,
             updated_at = date_trunc('milliseconds', clock_timestamp())
         WHERE user_id = $1
           AND enrichment_status IN ('queued', 'processing')`,
        [userId],
      );
    }

    const res = await tx.query<{
      user_id: string;
      ai_enrichment_enabled: boolean;
      updated_at: Date;
    }>(
      `SELECT user_id, ai_enrichment_enabled, updated_at
       FROM app.user_preferences
       WHERE user_id = $1`,
      [userId],
    );
    const row = res.rows[0];
    if (!row) throw new Error("Failed to update AI preferences.");
    return {
      preferences: {
        userId: row.user_id,
        aiEnrichmentEnabled: row.ai_enrichment_enabled,
        updatedAt: row.updated_at,
      },
      cancelledJobs,
    };
  });
}

// ============================================================================
// Invalidation helper invoked on Stage 09 URL edit / re-extraction
// ============================================================================

/**
 * Cancels any pending queued `resource.enrich` job and deletes the obsolete
 * enrichment row when the resource URL changes (called inside the owner tx).
 */
export async function invalidateResourceEnrichmentTx(
  tx: TransactionClient,
  userId: string,
  resourceId: string,
): Promise<void> {
  await tx.query(
    `UPDATE app.background_jobs
     SET status = 'cancelled',
         completed_at = date_trunc('milliseconds', clock_timestamp()),
         updated_at = date_trunc('milliseconds', clock_timestamp())
     WHERE user_id = $1
       AND resource_id = $2
       AND job_type = $3
       AND status = 'queued'`,
    [userId, resourceId, ENRICHMENT_JOB_TYPE],
  );
  await tx.query(`DELETE FROM app.resource_enrichments WHERE user_id = $1 AND resource_id = $2`, [
    userId,
    resourceId,
  ]);
}

// ============================================================================
// Owner read with local category/tag matching (zero dictionary data sent to AI)
// ============================================================================

export interface EnrichmentDetailView {
  enrichmentId: string | null;
  status: EnrichmentStatus;
  errorCode: string | null;
  canRequestEnrichment: boolean;
  serverAiAvailable: boolean;
  userAiEnabled: boolean;
  extractionGeneration: number | null;
  provider: string | null;
  model: string | null;
  promptVersion: string | null;
  schemaVersion: string | null;
  isSynthetic: boolean;
  suggestedTitle: string | null;
  summary: string | null;
  purpose: EnrichmentPurpose | null;
  purposeDetail: string | null;
  categorySuggestions: Array<{
    name: string;
    matchedCategoryId: string | null;
    matchedCategoryName: string | null;
    reviewStatus: SuggestionReviewDecision;
  }>;
  tagSuggestions: Array<{
    name: string;
    matchedTagId: string | null;
    matchedTagName: string | null;
    reviewStatus: SuggestionReviewDecision;
  }>;
  nextActions: string[];
  deadlineCandidates: Array<
    DeadlineCandidate & {
      reviewStatus: SuggestionReviewDecision;
      correctedDateIso: string | null;
      correctedNote: string | null;
      reviewedAt: string | null;
    }
  >;
  uncertaintyNotes: string[];
  titleReviewStatus: SuggestionReviewDecision;
  descriptionReviewStatus: SuggestionReviewDecision;
  requestedAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  updatedAt: Date | null;
}

export async function getResourceEnrichment(
  pool: Pool,
  userId: string,
  resourceId: string,
  options: { serverAiAvailable: boolean },
): Promise<EnrichmentDetailView | null> {
  return withUserTransaction(pool, userId, async (tx) => {
    const resCheck = await tx.query<{ id: string }>(
      `SELECT id FROM app.resources WHERE user_id = $1 AND id = $2`,
      [userId, resourceId],
    );
    if ((resCheck.rowCount ?? 0) !== 1) return null;

    const prefRes = await tx.query<{ ai_enrichment_enabled: boolean }>(
      `SELECT ai_enrichment_enabled FROM app.user_preferences WHERE user_id = $1`,
      [userId],
    );
    const userAiEnabled = prefRes.rows[0]?.ai_enrichment_enabled ?? false;

    const extRes = await tx.query<{
      generation: number;
      extraction_status: string;
      readable_text: string | null;
    }>(
      `SELECT generation, extraction_status, readable_text
       FROM app.resource_extractions
       WHERE user_id = $1 AND resource_id = $2`,
      [userId, resourceId],
    );
    const ext = extRes.rows[0];
    const extractionReady = Boolean(
      ext &&
      (ext.extraction_status === "extracted" || ext.extraction_status === "limited") &&
      ext.readable_text &&
      ext.readable_text.trim().length > 0,
    );

    const enrRes = await tx.query<{
      enrichment_id: string;
      effective_status: EnrichmentStatus;
      effective_error_code: string | null;
      source_extraction_generation: number;
      provider: string | null;
      model: string | null;
      prompt_version: string | null;
      schema_version: string | null;
      is_synthetic: boolean;
      suggested_title: string | null;
      summary: string | null;
      purpose: EnrichmentPurpose | null;
      purpose_detail: string | null;
      category_suggestions: string[];
      tag_suggestions: string[];
      next_actions: string[];
      deadline_candidates: DeadlineCandidate[];
      uncertainty_notes: string[];
      suggestion_reviews: SuggestionReviews;
      requested_at: Date | null;
      started_at: Date | null;
      completed_at: Date | null;
      updated_at: Date | null;
    }>(
      `SELECT
         en.enrichment_id,
         ${EFFECTIVE_ENRICHMENT_STATUS_FROM_JOIN_SQL} AS effective_status,
         ${EFFECTIVE_ENRICHMENT_ERROR_FROM_JOIN_SQL} AS effective_error_code,
         en.source_extraction_generation,
         en.provider,
         en.model,
         en.prompt_version,
         en.schema_version,
         en.is_synthetic,
         en.suggested_title,
         en.summary,
         en.purpose,
         en.purpose_detail,
         en.category_suggestions,
         en.tag_suggestions,
         en.next_actions,
         en.deadline_candidates,
         en.uncertainty_notes,
         en.suggestion_reviews,
         en.requested_at,
         en.started_at,
         en.completed_at,
         en.updated_at
       FROM app.resource_enrichments en
       LEFT JOIN app.background_jobs ej
         ON ej.user_id = en.user_id AND ej.id = en.active_job_id
       WHERE en.user_id = $1 AND en.resource_id = $2`,
      [userId, resourceId],
    );
    const enr = enrRes.rows[0];

    const isStaleExtraction = Boolean(
      enr && ext && enr.source_extraction_generation !== ext.generation,
    );
    const rawStatus: EnrichmentStatus = !options.serverAiAvailable
      ? "disabled"
      : !enr
        ? userAiEnabled
          ? "not_requested"
          : "disabled"
        : isStaleExtraction
          ? "not_requested"
          : enr.effective_status;
    const errorCode = !options.serverAiAvailable
      ? "AI_DISABLED"
      : !enr
        ? userAiEnabled
          ? extractionReady
            ? null
            : "EXTRACTION_NOT_READY"
          : "AI_CONSENT_REQUIRED"
        : isStaleExtraction
          ? "STALE_GENERATION"
          : enr.effective_error_code;

    const canRequestEnrichment =
      options.serverAiAvailable &&
      userAiEnabled &&
      extractionReady &&
      rawStatus !== "queued" &&
      rawStatus !== "processing";

    // Only expose generated AI content & provenance when the CURRENT non-stale generation is completed.
    // Never associate obsolete AI output with queued, processing, failed, quota_limited, or disabled states.
    const showCompletedOutput = Boolean(enr && !isStaleExtraction && rawStatus === "completed");

    // Local owner-scoped matching against existing categories and tags (zero exposure to AI).
    const catList = (showCompletedOutput ? enr!.category_suggestions : []) ?? [];
    const tagList = (showCompletedOutput ? enr!.tag_suggestions : []) ?? [];
    const reviews = (showCompletedOutput ? enr!.suggestion_reviews : {}) ?? {};

    const catByNorm = new Map<string, { id: string; name: string }>();
    if (catList.length > 0) {
      const cats = await tx.query<{ id: string; name: string }>(
        `SELECT id, name FROM app.categories WHERE user_id = $1`,
        [userId],
      );
      for (const c of cats.rows) {
        catByNorm.set(normalizeOrganisationCandidate(c.name), c);
      }
    }

    const tagByNorm = new Map<string, { id: string; name: string }>();
    if (tagList.length > 0) {
      const tags = await tx.query<{ id: string; name: string }>(
        `SELECT id, name FROM app.tags WHERE user_id = $1`,
        [userId],
      );
      for (const t of tags.rows) {
        tagByNorm.set(normalizeOrganisationCandidate(t.name), t);
      }
    }

    return {
      enrichmentId: enr && !isStaleExtraction ? enr.enrichment_id : null,
      status: rawStatus,
      errorCode,
      canRequestEnrichment,
      serverAiAvailable: options.serverAiAvailable,
      userAiEnabled,
      extractionGeneration: ext?.generation ?? null,
      provider: showCompletedOutput ? enr!.provider : null,
      model: showCompletedOutput ? enr!.model : null,
      promptVersion: showCompletedOutput ? enr!.prompt_version : null,
      schemaVersion: showCompletedOutput ? enr!.schema_version : null,
      isSynthetic: showCompletedOutput ? enr!.is_synthetic : false,
      suggestedTitle: showCompletedOutput ? enr!.suggested_title : null,
      summary: showCompletedOutput ? enr!.summary : null,
      purpose: showCompletedOutput ? enr!.purpose : null,
      purposeDetail: showCompletedOutput ? enr!.purpose_detail : null,
      categorySuggestions: catList.map((name, idx) => {
        const matched = catByNorm.get(normalizeOrganisationCandidate(name));
        return {
          name,
          matchedCategoryId: matched?.id ?? null,
          matchedCategoryName: matched?.name ?? null,
          reviewStatus: reviews.categories?.[String(idx)] ?? "pending",
        };
      }),
      tagSuggestions: tagList.map((name, idx) => {
        const matched = tagByNorm.get(normalizeOrganisationCandidate(name));
        return {
          name,
          matchedTagId: matched?.id ?? null,
          matchedTagName: matched?.name ?? null,
          reviewStatus: reviews.tags?.[String(idx)] ?? "pending",
        };
      }),
      nextActions: (showCompletedOutput ? enr!.next_actions : []) ?? [],
      deadlineCandidates: ((showCompletedOutput ? enr!.deadline_candidates : []) ?? []).map(
        (d, idx) => {
          const rev = reviews.deadlines?.[String(idx)];
          return {
            ...d,
            reviewStatus: rev?.decision ?? "pending",
            correctedDateIso: rev?.correctedDateIso ?? null,
            correctedNote: rev?.correctedNote ?? null,
            reviewedAt: rev?.reviewedAt ?? null,
          };
        },
      ),
      uncertaintyNotes: (showCompletedOutput ? enr!.uncertainty_notes : []) ?? [],
      titleReviewStatus: showCompletedOutput ? (reviews.title ?? "pending") : "pending",
      descriptionReviewStatus: showCompletedOutput ? (reviews.description ?? "pending") : "pending",
      requestedAt: enr && !isStaleExtraction ? enr.requested_at : null,
      startedAt: enr && !isStaleExtraction ? enr.started_at : null,
      completedAt: showCompletedOutput ? enr!.completed_at : null,
      updatedAt: enr && !isStaleExtraction ? enr.updated_at : null,
    };
  });
}

// ============================================================================
// Enqueueing AI enrichment (owner-initiated or post-extraction automatic)
// ============================================================================

export interface RequestEnrichmentInput {
  userId: string;
  resourceId: string;
  serverAiAvailable: boolean;
  expectedExtractionGeneration?: number;
  expectedVersion?: number;
  userMaxPendingJobs?: number;
  globalMaxPendingJobs?: number;
  cooldownSeconds?: number;
}

export type RequestEnrichmentResult =
  | {
      ok: true;
      outcome: "queued" | "already_active";
      generation: number;
      enrichmentId: string;
      jobId?: string;
    }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "disabled" | "consent_required" }
  | { ok: false; reason: "extraction_not_ready" | "extraction_empty" }
  | { ok: false; reason: "stale_version"; message: string }
  | { ok: false; reason: "quota_exceeded" | "queue_full" }
  | { ok: false; reason: "cooldown"; retryAfterSeconds: number };

export async function requestResourceEnrichment(
  pool: Pool,
  input: RequestEnrichmentInput,
): Promise<RequestEnrichmentResult> {
  if (!input.serverAiAvailable) {
    return { ok: false, reason: "disabled" };
  }

  const userMaxPending = input.userMaxPendingJobs ?? AI_LIMITS.USER_MAX_PENDING_JOBS;
  const globalMaxPending = input.globalMaxPendingJobs ?? AI_LIMITS.GLOBAL_MAX_PENDING_JOBS;
  const cooldownSeconds = input.cooldownSeconds ?? AI_LIMITS.PER_RESOURCE_RETRY_COOLDOWN_SECONDS;

  return withUserTransaction(pool, input.userId, async (tx) => {
    if (!(await lockOwner(tx, input.userId))) {
      return { ok: false, reason: "not_found" };
    }

    const prefRes = await tx.query<{ ai_enrichment_enabled: boolean }>(
      `SELECT ai_enrichment_enabled FROM app.user_preferences WHERE user_id = $1`,
      [input.userId],
    );
    if (prefRes.rows[0]?.ai_enrichment_enabled !== true) {
      return { ok: false, reason: "consent_required" };
    }

    const resRow = await tx.query<{ version: number }>(
      `SELECT version FROM app.resources WHERE user_id = $1 AND id = $2 FOR UPDATE`,
      [input.userId, input.resourceId],
    );
    const resource = resRow.rows[0];
    if (!resource) {
      return { ok: false, reason: "not_found" };
    }
    if (input.expectedVersion !== undefined && resource.version !== input.expectedVersion) {
      return {
        ok: false,
        reason: "stale_version",
        message: "This link was updated in another tab. Reload and try again.",
      };
    }

    const extRes = await tx.query<{
      generation: number;
      extraction_status: string;
      readable_text: string | null;
    }>(
      `SELECT generation, extraction_status, readable_text
       FROM app.resource_extractions
       WHERE user_id = $1 AND resource_id = $2`,
      [input.userId, input.resourceId],
    );
    const ext = extRes.rows[0];
    if (!ext || (ext.extraction_status !== "extracted" && ext.extraction_status !== "limited")) {
      return { ok: false, reason: "extraction_not_ready" };
    }
    if (
      input.expectedExtractionGeneration !== undefined &&
      ext.generation !== input.expectedExtractionGeneration
    ) {
      return {
        ok: false,
        reason: "stale_version",
        message: "Extracted content changed in another tab. Reload and try again.",
      };
    }
    if (!ext.readable_text || ext.readable_text.trim().length < 20) {
      return { ok: false, reason: "extraction_empty" };
    }

    const enrRes = await tx.query<{
      enrichment_id: string;
      generation: number;
      source_extraction_generation: number;
      enrichment_status: EnrichmentStatus;
      requested_at: Date | null;
      active_job_id: string | null;
      job_status: string | null;
    }>(
      `SELECT
         en.enrichment_id,
         en.generation,
         en.source_extraction_generation,
         en.enrichment_status,
         en.requested_at,
         en.active_job_id,
         ej.status AS job_status
       FROM app.resource_enrichments en
       LEFT JOIN app.background_jobs ej
         ON ej.user_id = en.user_id AND ej.id = en.active_job_id
       WHERE en.user_id = $1 AND en.resource_id = $2
       FOR UPDATE OF en`,
      [input.userId, input.resourceId],
    );
    const existing = enrRes.rows[0];
    const sameExtractionGen = Boolean(
      existing && existing.source_extraction_generation === ext.generation,
    );

    if (
      sameExtractionGen &&
      existing &&
      (existing.enrichment_status === "queued" || existing.enrichment_status === "processing") &&
      (existing.job_status === "queued" || existing.job_status === "running")
    ) {
      return {
        ok: true,
        outcome: "already_active",
        generation: existing.generation,
        enrichmentId: existing.enrichment_id,
        ...(existing.active_job_id ? { jobId: existing.active_job_id } : {}),
      };
    }

    if (sameExtractionGen && existing?.requested_at && cooldownSeconds > 0) {
      const elapsedSec = (Date.now() - new Date(existing.requested_at).getTime()) / 1000;
      if (elapsedSec < cooldownSeconds) {
        return {
          ok: false,
          reason: "cooldown",
          retryAfterSeconds: Math.max(1, Math.ceil(cooldownSeconds - elapsedSec)),
        };
      }
    }

    const userPending = await tx.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt
       FROM app.background_jobs
       WHERE user_id = $1 AND job_type = $2 AND status IN ('queued', 'running')`,
      [input.userId, ENRICHMENT_JOB_TYPE],
    );
    if ((userPending.rows[0]?.cnt ?? 0) >= userMaxPending) {
      return { ok: false, reason: "quota_exceeded" };
    }

    const globalAdmit = await tx.query<{ admitted: boolean }>(
      `SELECT app.admit_enrichment_capacity($1) AS admitted`,
      [Math.floor(globalMaxPending)],
    );
    if (globalAdmit.rows[0]?.admitted !== true) {
      return { ok: false, reason: "queue_full" };
    }

    const nextGeneration = existing ? existing.generation + 1 : 1;
    const newEnrichmentId = randomUUID();

    // Cancel any leftover queued enrichment job for this resource.
    await tx.query(
      `UPDATE app.background_jobs
       SET status = 'cancelled',
           completed_at = date_trunc('milliseconds', clock_timestamp()),
           updated_at = date_trunc('milliseconds', clock_timestamp())
       WHERE user_id = $1 AND resource_id = $2 AND job_type = $3 AND status = 'queued'`,
      [input.userId, input.resourceId, ENRICHMENT_JOB_TYPE],
    );

    // Key includes authoritative extraction generation AND unique enrichmentId so URL edits,
    // deleted enrichment rows, or historical terminal jobs can never cause idempotency conflicts.
    const enqueued = await enqueueJob(tx, {
      userId: input.userId,
      resourceId: input.resourceId,
      jobType: ENRICHMENT_JOB_TYPE,
      idempotencyKey: `enrich:${input.resourceId}:x${ext.generation}:m:${newEnrichmentId}`,
      maxAttempts: AI_LIMITS.MAX_ATTEMPTS,
      payload: {
        resourceId: input.resourceId,
        generation: nextGeneration,
        sourceExtractionGeneration: ext.generation,
        enrichmentId: newEnrichmentId,
      },
    });

    // Atomically delete & re-insert lifecycle columns ONLY so every AI output, provenance,
    // review state, and execution timestamp resets to NULL/empty defaults WITHOUT granting
    // `app_role` UPDATE privileges on AI result columns (FIX-S10R2-03).
    if (existing) {
      await tx.query(
        `DELETE FROM app.resource_enrichments WHERE user_id = $1 AND resource_id = $2`,
        [input.userId, input.resourceId],
      );
    }

    await tx.query(
      `INSERT INTO app.resource_enrichments (
         resource_id, user_id, enrichment_id, enrichment_status,
         generation, source_extraction_generation, last_error_code,
         active_job_id, requested_at, updated_at
       )
       VALUES (
         $1, $2, $3, 'queued',
         $4, $5, NULL,
         $6, date_trunc('milliseconds', clock_timestamp()), date_trunc('milliseconds', clock_timestamp())
       )`,
      [
        input.resourceId,
        input.userId,
        newEnrichmentId,
        nextGeneration,
        ext.generation,
        enqueued.job.id,
      ],
    );

    return {
      ok: true,
      outcome: "queued",
      generation: nextGeneration,
      enrichmentId: newEnrichmentId,
      jobId: enqueued.job.id,
    };
  });
}

// ============================================================================
// Explicit transactional owner suggestion acceptance / rejection / deadline review
// ============================================================================

export type ReviewSuggestionOutcome =
  | { ok: true; appliedVersion?: number }
  | { ok: false; reason: "not_found" }
  | {
      ok: false;
      reason:
        | "stale_enrichment"
        | "version_conflict"
        | "invalid_suggestion"
        | "tag_limit"
        | "category_limit"
        | "tag_quota";
      message: string;
    };

export interface ReviewSuggestionQuotas {
  categoryQuotaPerUser?: number;
  tagQuotaPerUser?: number;
}

export async function reviewEnrichmentSuggestion(
  pool: Pool,
  userId: string,
  resourceId: string,
  input: ReviewSuggestionRequest,
  quotas: ReviewSuggestionQuotas = {},
): Promise<ReviewSuggestionOutcome> {
  const categoryQuota = quotas.categoryQuotaPerUser ?? 100;
  const tagQuota = quotas.tagQuotaPerUser ?? 500;

  return withUserTransaction(pool, userId, async (tx) => {
    if (!(await lockOwner(tx, userId))) return { ok: false, reason: "not_found" };

    const resRow = await tx.query<{ version: number; category_id: string | null }>(
      `SELECT version, category_id FROM app.resources WHERE user_id = $1 AND id = $2 FOR UPDATE`,
      [userId, resourceId],
    );
    const resource = resRow.rows[0];
    if (!resource) return { ok: false, reason: "not_found" };

    const extRow = await tx.query<{ generation: number; extraction_status: string }>(
      `SELECT generation, extraction_status FROM app.resource_extractions WHERE user_id = $1 AND resource_id = $2`,
      [userId, resourceId],
    );
    const ext = extRow.rows[0];
    const currentExtractionGen = ext?.generation ?? null;
    const extractionValid = Boolean(
      ext && (ext.extraction_status === "extracted" || ext.extraction_status === "limited"),
    );

    const enrRow = await tx.query<{
      enrichment_id: string;
      enrichment_status: EnrichmentStatus;
      source_extraction_generation: number;
      suggested_title: string | null;
      summary: string | null;
      category_suggestions: string[];
      tag_suggestions: string[];
      deadline_candidates: DeadlineCandidate[];
      suggestion_reviews: SuggestionReviews;
    }>(
      `SELECT enrichment_id, enrichment_status, source_extraction_generation, suggested_title, summary,
              category_suggestions, tag_suggestions, deadline_candidates, suggestion_reviews
       FROM app.resource_enrichments
       WHERE user_id = $1 AND resource_id = $2
       FOR UPDATE`,
      [userId, resourceId],
    );
    const enr = enrRow.rows[0];
    if (
      !enr ||
      enr.enrichment_id !== input.expectedEnrichmentId ||
      enr.enrichment_status !== "completed" ||
      currentExtractionGen === null ||
      !extractionValid ||
      enr.source_extraction_generation !== currentExtractionGen
    ) {
      return {
        ok: false,
        reason: "stale_enrichment",
        message:
          "These AI suggestions were replaced or cleared after a link update or re-extraction. Reload and review the latest suggestions.",
      };
    }

    const reviews: SuggestionReviews = {
      ...enr.suggestion_reviews,
      categories: { ...(enr.suggestion_reviews.categories ?? {}) },
      tags: { ...(enr.suggestion_reviews.tags ?? {}) },
      deadlines: { ...(enr.suggestion_reviews.deadlines ?? {}) },
    };

    const saveReviews = async () => {
      await tx.query(
        `UPDATE app.resource_enrichments
         SET suggestion_reviews = $3::jsonb,
             updated_at = date_trunc('milliseconds', clock_timestamp())
         WHERE user_id = $1 AND resource_id = $2 AND enrichment_id = $4`,
        [userId, resourceId, JSON.stringify(reviews), input.expectedEnrichmentId],
      );
    };

    if (input.action === "reject_suggestion") {
      if (input.target === "title") {
        if (input.suggestionIndex !== undefined || !enr.suggested_title) {
          return {
            ok: false,
            reason: "invalid_suggestion",
            message: "Invalid title rejection target.",
          };
        }
        reviews.title = "rejected";
      } else if (input.target === "description") {
        if (input.suggestionIndex !== undefined || !enr.summary) {
          return {
            ok: false,
            reason: "invalid_suggestion",
            message: "Invalid description rejection target.",
          };
        }
        reviews.description = "rejected";
      } else if (input.target === "category") {
        if (
          input.suggestionIndex === undefined ||
          enr.category_suggestions[input.suggestionIndex] === undefined
        ) {
          return {
            ok: false,
            reason: "invalid_suggestion",
            message: "Category suggestion not found.",
          };
        }
        reviews.categories![String(input.suggestionIndex)] = "rejected";
      } else if (input.target === "tag") {
        if (
          input.suggestionIndex === undefined ||
          enr.tag_suggestions[input.suggestionIndex] === undefined
        ) {
          return {
            ok: false,
            reason: "invalid_suggestion",
            message: "Tag suggestion not found.",
          };
        }
        reviews.tags![String(input.suggestionIndex)] = "rejected";
      } else if (input.target === "deadline") {
        if (
          input.suggestionIndex === undefined ||
          enr.deadline_candidates[input.suggestionIndex] === undefined
        ) {
          return {
            ok: false,
            reason: "invalid_suggestion",
            message: "Deadline suggestion not found.",
          };
        }
        reviews.deadlines![String(input.suggestionIndex)] = {
          decision: "rejected",
          reviewedAt: new Date().toISOString(),
        };
      } else {
        return {
          ok: false,
          reason: "invalid_suggestion",
          message: "Suggestion index is required for this rejection target.",
        };
      }
      await saveReviews();
      return { ok: true };
    }

    if (input.action === "review_deadline") {
      const candidate = enr.deadline_candidates[input.suggestionIndex];
      if (!candidate) {
        return {
          ok: false,
          reason: "invalid_suggestion",
          message: "Deadline suggestion not found.",
        };
      }
      if (input.decision === "corrected") {
        const hasDate = typeof input.correctedDateIso === "string";
        if (!hasDate && input.clearDate !== true) {
          return {
            ok: false,
            reason: "invalid_suggestion",
            message: "Provide a valid YYYY-MM-DD date or explicitly confirm clearing the date.",
          };
        }
        if (hasDate && input.clearDate === true) {
          return {
            ok: false,
            reason: "invalid_suggestion",
            message: "Cannot specify both a corrected date and clearDate.",
          };
        }
      }
      // Stage 10 records owner review ONLY — zero reminders created here (Stage 11 handover).
      reviews.deadlines![String(input.suggestionIndex)] = {
        decision: input.decision,
        ...(input.decision === "corrected" && input.clearDate === true
          ? { correctedDateIso: null }
          : input.correctedDateIso !== undefined
            ? { correctedDateIso: input.correctedDateIso }
            : {}),
        ...(input.correctedNote !== undefined ? { correctedNote: input.correctedNote } : {}),
        reviewedAt: new Date().toISOString(),
      };
      await saveReviews();
      return { ok: true };
    }

    // Mutating app.resources requires matching expectedVersion (optimistic concurrency).
    if (resource.version !== input.expectedVersion) {
      return {
        ok: false,
        reason: "version_conflict",
        message: "This link was edited in another tab. Reload and confirm again.",
      };
    }

    if (input.action === "apply_title") {
      if (!enr.suggested_title) {
        return {
          ok: false,
          reason: "invalid_suggestion",
          message: "No suggested title is available.",
        };
      }
      const upd = await tx.query<{ version: number }>(
        `UPDATE app.resources
         SET user_title = $3, version = version + 1, updated_at = statement_timestamp()
         WHERE user_id = $1 AND id = $2 AND version = $4
         RETURNING version`,
        [userId, resourceId, enr.suggested_title, input.expectedVersion],
      );
      if (!upd.rows[0]) {
        return { ok: false, reason: "version_conflict", message: "Link version conflict." };
      }
      reviews.title = "accepted";
      await saveReviews();
      return { ok: true, appliedVersion: upd.rows[0].version };
    }

    if (input.action === "apply_description") {
      if (!enr.summary) {
        return {
          ok: false,
          reason: "invalid_suggestion",
          message: "No summary suggestion is available.",
        };
      }
      const upd = await tx.query<{ version: number }>(
        `UPDATE app.resources
         SET user_description = $3, version = version + 1, updated_at = statement_timestamp()
         WHERE user_id = $1 AND id = $2 AND version = $4
         RETURNING version`,
        [userId, resourceId, enr.summary, input.expectedVersion],
      );
      if (!upd.rows[0]) {
        return { ok: false, reason: "version_conflict", message: "Link version conflict." };
      }
      reviews.description = "accepted";
      await saveReviews();
      return { ok: true, appliedVersion: upd.rows[0].version };
    }

    if (input.action === "accept_category") {
      const candidateName = enr.category_suggestions[input.suggestionIndex];
      if (!candidateName) {
        return {
          ok: false,
          reason: "invalid_suggestion",
          message: "Category suggestion not found.",
        };
      }
      let targetCatId: string;
      if (input.existingCategoryId) {
        const check = await tx.query<{ id: string }>(
          `SELECT id FROM app.categories WHERE user_id = $1 AND id = $2`,
          [userId, input.existingCategoryId],
        );
        if (!check.rows[0]) {
          return {
            ok: false,
            reason: "invalid_suggestion",
            message: "Selected category was not found.",
          };
        }
        targetCatId = check.rows[0].id;
      } else {
        const normalized = dictionaryName(candidateName, "categories");
        if (!normalized) {
          return {
            ok: false,
            reason: "invalid_suggestion",
            message: "Category suggestion contains invalid or invisible characters.",
          };
        }
        const match = await tx.query<{ id: string }>(
          `SELECT id FROM app.categories WHERE user_id = $1 AND normalised_name = $2 LIMIT 1`,
          [userId, normalized.key],
        );
        if (match.rows[0]) {
          targetCatId = match.rows[0].id;
        } else if (input.createIfMissing) {
          const cntRes = await tx.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM app.categories WHERE user_id = $1`,
            [userId],
          );
          if ((cntRes.rows[0]?.cnt ?? 0) >= categoryQuota) {
            return {
              ok: false,
              reason: "category_limit",
              message: "Category quota limit reached.",
            };
          }
          const created = await tx.query<{ id: string }>(
            `INSERT INTO app.categories (id, user_id, name, normalised_name)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (user_id, normalised_name) DO UPDATE SET name = app.categories.name
             RETURNING id`,
            [randomUUID(), userId, normalized.name, normalized.key],
          );
          targetCatId = created.rows[0]!.id;
        } else {
          return {
            ok: false,
            reason: "invalid_suggestion",
            message: "No matching category exists. Confirm creating a new category first.",
          };
        }
      }

      const upd = await tx.query<{ version: number }>(
        `UPDATE app.resources
         SET category_id = $3, version = version + 1, updated_at = statement_timestamp()
         WHERE user_id = $1 AND id = $2 AND version = $4
         RETURNING version`,
        [userId, resourceId, targetCatId, input.expectedVersion],
      );
      if (!upd.rows[0]) {
        return { ok: false, reason: "version_conflict", message: "Link version conflict." };
      }
      reviews.categories![String(input.suggestionIndex)] = "accepted";
      await saveReviews();
      return { ok: true, appliedVersion: upd.rows[0].version };
    }

    // accept_tag — validate resource tag capacity & canonical NFC name BEFORE creating any dictionary row!
    const tagCandidate = enr.tag_suggestions[input.suggestionIndex];
    if (!tagCandidate) {
      return { ok: false, reason: "invalid_suggestion", message: "Tag suggestion not found." };
    }
    const existingTagCount = await tx.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM app.resource_tags WHERE user_id = $1 AND resource_id = $2`,
      [userId, resourceId],
    );
    const currentTagCount = existingTagCount.rows[0]?.cnt ?? 0;

    let targetTagId: string;
    if (input.existingTagId) {
      const check = await tx.query<{ id: string }>(
        `SELECT id FROM app.tags WHERE user_id = $1 AND id = $2`,
        [userId, input.existingTagId],
      );
      if (!check.rows[0]) {
        return { ok: false, reason: "invalid_suggestion", message: "Selected tag was not found." };
      }
      targetTagId = check.rows[0].id;
      const alreadyAssigned = await tx.query(
        `SELECT 1 FROM app.resource_tags WHERE user_id = $1 AND resource_id = $2 AND tag_id = $3`,
        [userId, resourceId, targetTagId],
      );
      if ((alreadyAssigned.rowCount ?? 0) === 0 && currentTagCount >= MAX_TAGS_PER_RESOURCE) {
        return {
          ok: false,
          reason: "tag_limit",
          message: `This link already has the maximum of ${MAX_TAGS_PER_RESOURCE} tags.`,
        };
      }
    } else {
      const normalized = dictionaryName(tagCandidate, "tags");
      if (!normalized) {
        return {
          ok: false,
          reason: "invalid_suggestion",
          message: "Tag suggestion contains invalid or invisible characters.",
        };
      }
      const match = await tx.query<{ id: string }>(
        `SELECT id FROM app.tags WHERE user_id = $1 AND normalised_name = $2 LIMIT 1`,
        [userId, normalized.key],
      );
      if (match.rows[0]) {
        targetTagId = match.rows[0].id;
        const alreadyAssigned = await tx.query(
          `SELECT 1 FROM app.resource_tags WHERE user_id = $1 AND resource_id = $2 AND tag_id = $3`,
          [userId, resourceId, targetTagId],
        );
        if ((alreadyAssigned.rowCount ?? 0) === 0 && currentTagCount >= MAX_TAGS_PER_RESOURCE) {
          return {
            ok: false,
            reason: "tag_limit",
            message: `This link already has the maximum of ${MAX_TAGS_PER_RESOURCE} tags.`,
          };
        }
      } else if (input.createIfMissing) {
        // Check per-resource tag limit BEFORE inserting a new dictionary tag so rejection leaves zero orphans!
        if (currentTagCount >= MAX_TAGS_PER_RESOURCE) {
          return {
            ok: false,
            reason: "tag_limit",
            message: `This link already has the maximum of ${MAX_TAGS_PER_RESOURCE} tags.`,
          };
        }
        const cntRes = await tx.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM app.tags WHERE user_id = $1`,
          [userId],
        );
        if ((cntRes.rows[0]?.cnt ?? 0) >= tagQuota) {
          return { ok: false, reason: "tag_quota", message: "Tag quota limit reached." };
        }
        const created = await tx.query<{ id: string }>(
          `INSERT INTO app.tags (id, user_id, name, normalised_name)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id, normalised_name) DO UPDATE SET name = app.tags.name
           RETURNING id`,
          [randomUUID(), userId, normalized.name, normalized.key],
        );
        targetTagId = created.rows[0]!.id;
      } else {
        return {
          ok: false,
          reason: "invalid_suggestion",
          message: "No matching tag exists. Confirm creating a new tag first.",
        };
      }
    }

    const upd = await tx.query<{ version: number }>(
      `UPDATE app.resources
       SET version = version + 1, updated_at = statement_timestamp()
       WHERE user_id = $1 AND id = $2 AND version = $3
       RETURNING version`,
      [userId, resourceId, input.expectedVersion],
    );
    if (!upd.rows[0]) {
      return { ok: false, reason: "version_conflict", message: "Link version conflict." };
    }
    await tx.query(
      `INSERT INTO app.resource_tags (user_id, resource_id, tag_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, resource_id, tag_id) DO NOTHING`,
      [userId, resourceId, targetTagId],
    );
    reviews.tags![String(input.suggestionIndex)] = "accepted";
    await saveReviews();
    return { ok: true, appliedVersion: upd.rows[0].version };
  });
}

// ============================================================================
// Worker-side fenced enrichment operations (strict least-privilege worker role)
// ============================================================================

export type BeginEnrichmentResult =
  | {
      status: "ready";
      userId: string;
      enrichmentId: string;
      sourceHost: string | null;
      extractedTitle: string | null;
      extractedDescription: string | null;
      siteName: string | null;
      language: string | null;
      readableText: string;
    }
  | {
      status: "already_completed" | "stale" | "consent_revoked" | "extraction_ineligible";
    };

export async function beginEnrichmentAttempt(
  pool: Pool,
  fence: LeaseFence,
  resourceId: string,
  generation: number,
  sourceExtractionGeneration: number,
  options: DeadlineOptions & { expectedEnrichmentId?: string } = {},
): Promise<BeginEnrichmentResult> {
  const nowMs = options.nowMs ?? (() => performance.now());
  const deadlineMs = options.deadlineMs ?? nowMs() + (options.timeoutMs ?? 5000);
  return withDeadlineTransaction(
    pool,
    deadlineMs,
    async (tx) => {
      // Lock order: job FOR UPDATE -> fresh lease check -> enrichment FOR UPDATE -> consent/extraction read.
      const jobRow = await tx.query<{
        user_id: string;
        resource_id: string | null;
        job_type: string;
      }>(
        `SELECT user_id, resource_id, job_type FROM app.background_jobs WHERE id = $1 FOR UPDATE`,
        [fence.jobId],
      );
      const job = jobRow.rows[0];
      if (!job || job.job_type !== ENRICHMENT_JOB_TYPE || job.resource_id !== resourceId) {
        return { status: "stale" };
      }

      const leaseValid = await tx.query<{ valid: boolean }>(
        `SELECT (
           status = 'running'
           AND lease_token = $2
           AND lease_owner = $3
           AND lease_expires_at > date_trunc('milliseconds', clock_timestamp())
         ) AS valid
         FROM app.background_jobs WHERE id = $1`,
        [fence.jobId, fence.leaseToken, fence.workerId],
      );
      if (leaseValid.rows[0]?.valid !== true) {
        return { status: "stale" };
      }

      const enrRes = await tx.query<{
        enrichment_id: string;
        generation: number;
        source_extraction_generation: number;
        active_job_id: string | null;
        enrichment_status: EnrichmentStatus;
        completed_at: Date | null;
      }>(
        `SELECT enrichment_id, generation, source_extraction_generation, active_job_id, enrichment_status, completed_at
         FROM app.resource_enrichments
         WHERE user_id = $1 AND resource_id = $2
         FOR UPDATE`,
        [job.user_id, resourceId],
      );
      const enr = enrRes.rows[0];
      if (
        !enr ||
        enr.generation !== generation ||
        enr.source_extraction_generation !== sourceExtractionGeneration ||
        enr.active_job_id !== fence.jobId ||
        (options.expectedEnrichmentId !== undefined &&
          enr.enrichment_id !== options.expectedEnrichmentId)
      ) {
        return { status: "stale" };
      }

      // Idempotency: if a prior worker crashed AFTER persisting completed results but BEFORE acking job completion,
      // skip calling the external provider a second time!
      if (enr.enrichment_status === "completed" && enr.completed_at !== null) {
        return { status: "already_completed" };
      }

      // Re-verify owner AI consent immediately before dispatch.
      const prefRes = await tx.query<{ ai_enrichment_enabled: boolean }>(
        `SELECT ai_enrichment_enabled FROM app.user_preferences WHERE user_id = $1`,
        [job.user_id],
      );
      if (prefRes.rows[0]?.ai_enrichment_enabled !== true) {
        return { status: "consent_revoked" };
      }

      // Read ONLY public extracted webpage fields (zero notes, zero user fields, zero credentials).
      const extRes = await tx.query<{
        generation: number;
        extraction_status: string;
        source_host: string | null;
        extracted_title: string | null;
        extracted_description: string | null;
        site_name: string | null;
        language: string | null;
        readable_text: string | null;
      }>(
        `SELECT generation, extraction_status, source_host, extracted_title,
                extracted_description, site_name, language, readable_text
         FROM app.resource_extractions
         WHERE user_id = $1 AND resource_id = $2`,
        [job.user_id, resourceId],
      );
      const ext = extRes.rows[0];
      if (
        !ext ||
        ext.generation !== sourceExtractionGeneration ||
        (ext.extraction_status !== "extracted" && ext.extraction_status !== "limited") ||
        !ext.readable_text ||
        ext.readable_text.trim().length < 20
      ) {
        return { status: "extraction_ineligible" };
      }

      if (options.signal?.aborted) {
        return { status: "stale" };
      }

      await tx.query(
        `UPDATE app.resource_enrichments
         SET enrichment_status = 'processing',
             started_at = COALESCE(started_at, date_trunc('milliseconds', clock_timestamp())),
             updated_at = date_trunc('milliseconds', clock_timestamp())
         WHERE user_id = $1 AND resource_id = $2 AND generation = $3 AND enrichment_id = $4`,
        [job.user_id, resourceId, generation, enr.enrichment_id],
      );

      return {
        status: "ready",
        userId: job.user_id,
        enrichmentId: enr.enrichment_id,
        sourceHost: ext.source_host,
        extractedTitle: ext.extracted_title,
        extractedDescription: ext.extracted_description,
        siteName: ext.site_name,
        language: ext.language,
        readableText: ext.readable_text,
      };
    },
    { nowMs, ...(options.signal ? { signal: options.signal } : {}) },
  );
}

export type PreDispatchRevalidationResult = "authorized" | "stale" | "consent_revoked";

/**
 * Final pre-dispatch authorization check executed AFTER budget reservation and
 * ALL potentially blocking steps, immediately BEFORE initiating external HTTP dispatch.
 * Releases all DB locks before returning; documents the unavoidable micro-window
 * between commit of this transaction and outbound packet departure.
 */
export async function revalidateEnrichmentBeforeDispatch(
  pool: Pool,
  fence: LeaseFence,
  resourceId: string,
  enrichmentId: string,
  generation: number,
  sourceExtractionGeneration: number,
  options: DeadlineOptions = {},
): Promise<PreDispatchRevalidationResult> {
  const nowMs = options.nowMs ?? (() => performance.now());
  const deadlineMs = options.deadlineMs ?? nowMs() + (options.timeoutMs ?? 3000);
  return withDeadlineTransaction(
    pool,
    deadlineMs,
    async (tx) => {
      const jobRow = await tx.query<{
        user_id: string;
        resource_id: string | null;
        job_type: string;
      }>(
        `SELECT user_id, resource_id, job_type FROM app.background_jobs WHERE id = $1 FOR UPDATE`,
        [fence.jobId],
      );
      const job = jobRow.rows[0];
      if (!job || job.job_type !== ENRICHMENT_JOB_TYPE || job.resource_id !== resourceId) {
        return "stale";
      }

      const leaseValid = await tx.query<{ valid: boolean }>(
        `SELECT (
           status = 'running'
           AND lease_token = $2
           AND lease_owner = $3
           AND lease_expires_at > date_trunc('milliseconds', clock_timestamp())
         ) AS valid
         FROM app.background_jobs WHERE id = $1`,
        [fence.jobId, fence.leaseToken, fence.workerId],
      );
      if (leaseValid.rows[0]?.valid !== true) return "stale";

      const enrRes = await tx.query<{
        enrichment_id: string;
        generation: number;
        source_extraction_generation: number;
        active_job_id: string | null;
        enrichment_status: EnrichmentStatus;
      }>(
        `SELECT enrichment_id, generation, source_extraction_generation, active_job_id, enrichment_status
         FROM app.resource_enrichments
         WHERE user_id = $1 AND resource_id = $2
         FOR UPDATE`,
        [job.user_id, resourceId],
      );
      const enr = enrRes.rows[0];
      if (
        !enr ||
        enr.enrichment_id !== enrichmentId ||
        enr.generation !== generation ||
        enr.source_extraction_generation !== sourceExtractionGeneration ||
        enr.active_job_id !== fence.jobId ||
        enr.enrichment_status !== "processing"
      ) {
        return enr?.enrichment_status === "disabled" ? "consent_revoked" : "stale";
      }

      const prefRes = await tx.query<{ ai_enrichment_enabled: boolean }>(
        `SELECT ai_enrichment_enabled FROM app.user_preferences WHERE user_id = $1`,
        [job.user_id],
      );
      if (prefRes.rows[0]?.ai_enrichment_enabled !== true) {
        return "consent_revoked";
      }

      const extRes = await tx.query<{
        generation: number;
        extraction_status: string;
      }>(
        `SELECT generation, extraction_status
         FROM app.resource_extractions
         WHERE user_id = $1 AND resource_id = $2`,
        [job.user_id, resourceId],
      );
      const ext = extRes.rows[0];
      if (
        !ext ||
        ext.generation !== sourceExtractionGeneration ||
        (ext.extraction_status !== "extracted" && ext.extraction_status !== "limited")
      ) {
        return "stale";
      }

      if (options.signal?.aborted) return "stale";
      return "authorized";
    },
    { nowMs, ...(options.signal ? { signal: options.signal } : {}) },
  );
}

export type BudgetReservationDecision =
  | "admitted"
  | "global_rpm_limit"
  | "global_rpd_limit"
  | "user_daily_limit"
  | "global_tpm_limit"
  | "global_tpd_limit";

export async function reserveAiBudget(
  pool: Pool,
  userId: string,
  limits: {
    globalRpm: number;
    globalRpd: number;
    userRpd: number;
    globalTpm?: number;
    globalTpd?: number;
    estimatedTokens?: number;
  },
  options: DeadlineOptions = {},
): Promise<BudgetReservationDecision> {
  const nowMs = options.nowMs ?? (() => performance.now());
  const deadlineMs = options.deadlineMs ?? nowMs() + (options.timeoutMs ?? 3000);
  const globalTpm = limits.globalTpm ?? AI_LIMITS.GLOBAL_TPM_LIMIT;
  const globalTpd = limits.globalTpd ?? AI_LIMITS.GLOBAL_TPD_LIMIT;
  const estimatedTokens = limits.estimatedTokens ?? AI_LIMITS.MAX_COMPLETION_TOKENS;

  return withDeadlineTransaction(
    pool,
    deadlineMs,
    async (tx) => {
      const res = await tx.query<{ decision: BudgetReservationDecision }>(
        `SELECT app.reserve_ai_budget_v2($1, $2, $3, $4, $5, $6, $7) AS decision`,
        [
          userId,
          Math.floor(limits.globalRpm),
          Math.floor(limits.globalRpd),
          Math.floor(limits.userRpd),
          Math.floor(globalTpm),
          Math.floor(globalTpd),
          Math.max(1, Math.floor(estimatedTokens)),
        ],
      );
      return res.rows[0]?.decision ?? "global_rpm_limit";
    },
    { nowMs, ...(options.signal ? { signal: options.signal } : {}) },
  );
}

export type AutoEnrichmentScheduleOutcome =
  | "queued"
  | "invalid"
  | "not_found"
  | "not_pending"
  | "stale"
  | "already_checked"
  | "ai_disabled"
  | "extraction_empty"
  | "consent_required"
  | "already_active"
  | "already_completed"
  | "already_scheduled"
  | "quota_exceeded"
  | "queue_full";

/**
 * Worker-invoked automatic enrichment scheduling after a successful extraction commit.
 * Runs in its own short canonical-lock-order transaction via SECURITY DEFINER
 * `app.schedule_auto_enrichment()` so enrichment failures never invalidate extraction.
 */
export async function scheduleAutoEnrichment(
  pool: Pool,
  input: {
    resourceId: string;
    extractionGeneration: number;
    serverAiAvailable: boolean;
    userMaxPendingJobs?: number;
    globalMaxPendingJobs?: number;
    maxAttempts?: number;
  },
  options: DeadlineOptions = {},
): Promise<AutoEnrichmentScheduleOutcome> {
  const nowMs = options.nowMs ?? (() => performance.now());
  const deadlineMs = options.deadlineMs ?? nowMs() + (options.timeoutMs ?? 3000);
  return withDeadlineTransaction(
    pool,
    deadlineMs,
    async (tx) => {
      const res = await tx.query<{ outcome: AutoEnrichmentScheduleOutcome }>(
        `SELECT app.schedule_auto_enrichment($1, $2, $3, $4, $5, $6) AS outcome`,
        [
          input.resourceId,
          Math.floor(input.extractionGeneration),
          input.serverAiAvailable,
          Math.floor(input.userMaxPendingJobs ?? AI_LIMITS.USER_MAX_PENDING_JOBS),
          Math.floor(input.globalMaxPendingJobs ?? AI_LIMITS.GLOBAL_MAX_PENDING_JOBS),
          Math.floor(input.maxAttempts ?? AI_LIMITS.MAX_ATTEMPTS),
        ],
      );
      return res.rows[0]?.outcome ?? "stale";
    },
    { nowMs, ...(options.signal ? { signal: options.signal } : {}) },
  );
}

/**
 * Discovers a bounded batch of pending automatic enrichment candidates (read-only).
 * Returns only `(resourceId, generation)` pairs — zero user IDs, URLs, or content.
 */
export async function listPendingAutoEnrichments(
  pool: Pool,
  batchSize = 10,
  options: DeadlineOptions = {},
): Promise<Array<{ resourceId: string; generation: number }>> {
  const nowMs = options.nowMs ?? (() => performance.now());
  const deadlineMs = options.deadlineMs ?? nowMs() + (options.timeoutMs ?? 3000);
  return withDeadlineTransaction(
    pool,
    deadlineMs,
    async (tx) => {
      const res = await tx.query<{ resource_id: string; generation: number }>(
        `SELECT resource_id, generation FROM app.list_pending_auto_enrichments($1)`,
        [Math.floor(Math.max(1, Math.min(50, batchSize)))],
      );
      return res.rows.map((r) => ({ resourceId: r.resource_id, generation: r.generation }));
    },
    { nowMs, ...(options.signal ? { signal: options.signal } : {}) },
  );
}

export interface ReconcileAutoEnrichmentsResult {
  discovered: number;
  scheduled: number;
  deferred: number;
  skipped: number;
  failed: number;
  aborted: boolean;
}

/**
 * Deadlock-safe bounded crash-recovery reconciler (FIX-S10R2-02).
 *
 * Discovers a bounded list of pending candidates in a short read-only transaction,
 * then executes `scheduleAutoEnrichment()` in a SEPARATE bounded transaction per
 * candidate so row locks and advisory lock `910001002` are NEVER held across
 * unrelated users/resources. One candidate failure does not block subsequent items.
 */
export async function reconcilePendingAutoEnrichments(
  pool: Pool,
  input: {
    serverAiAvailable: boolean;
    batchSize?: number;
    userMaxPendingJobs?: number;
    globalMaxPendingJobs?: number;
    maxAttempts?: number;
    perItemTimeoutMs?: number;
  },
  options: DeadlineOptions = {},
): Promise<ReconcileAutoEnrichmentsResult> {
  const nowMs = options.nowMs ?? (() => performance.now());
  const deadlineMs = options.deadlineMs ?? nowMs() + (options.timeoutMs ?? 15_000);
  const perItemTimeoutMs = Math.max(250, Math.min(5000, input.perItemTimeoutMs ?? 3000));
  const summary: ReconcileAutoEnrichmentsResult = {
    discovered: 0,
    scheduled: 0,
    deferred: 0,
    skipped: 0,
    failed: 0,
    aborted: false,
  };

  if (options.signal?.aborted || nowMs() >= deadlineMs) {
    summary.aborted = true;
    return summary;
  }

  const candidates = await listPendingAutoEnrichments(pool, input.batchSize ?? 10, {
    deadlineMs: Math.min(deadlineMs, nowMs() + perItemTimeoutMs),
    nowMs,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  summary.discovered = candidates.length;

  for (const candidate of candidates) {
    if (options.signal?.aborted || nowMs() >= deadlineMs) {
      summary.aborted = true;
      break;
    }
    try {
      const outcome = await scheduleAutoEnrichment(
        pool,
        {
          resourceId: candidate.resourceId,
          extractionGeneration: candidate.generation,
          serverAiAvailable: input.serverAiAvailable,
          ...(input.userMaxPendingJobs !== undefined
            ? { userMaxPendingJobs: input.userMaxPendingJobs }
            : {}),
          ...(input.globalMaxPendingJobs !== undefined
            ? { globalMaxPendingJobs: input.globalMaxPendingJobs }
            : {}),
          ...(input.maxAttempts !== undefined ? { maxAttempts: input.maxAttempts } : {}),
        },
        {
          deadlineMs: Math.min(deadlineMs, nowMs() + perItemTimeoutMs),
          nowMs,
          ...(options.signal ? { signal: options.signal } : {}),
        },
      );
      if (outcome === "queued") summary.scheduled += 1;
      else if (outcome === "quota_exceeded" || outcome === "queue_full") summary.deferred += 1;
      else summary.skipped += 1;
    } catch {
      if (options.signal?.aborted || nowMs() >= deadlineMs) {
        summary.aborted = true;
        break;
      }
      summary.failed += 1;
    }
  }

  return summary;
}

export async function cleanupExpiredAiUsageLedger(pool: Pool, batchSize = 500): Promise<number> {
  const res = await pool.query<{ deleted: number }>(
    `SELECT app.cleanup_ai_usage_ledger($1) AS deleted`,
    [Math.floor(Math.max(1, Math.min(5000, batchSize)))],
  );
  return res.rows[0]?.deleted ?? 0;
}

export async function persistEnrichmentSuccess(
  pool: Pool,
  fence: LeaseFence,
  resourceId: string,
  generation: number,
  sourceExtractionGeneration: number,
  data: {
    provider: string;
    model: string;
    isSynthetic: boolean;
    output: AiStructuredOutput;
    expectedEnrichmentId?: string;
  },
  options: DeadlineOptions = {},
): Promise<boolean> {
  const nowMs = options.nowMs ?? (() => performance.now());
  const deadlineMs = options.deadlineMs ?? nowMs() + (options.timeoutMs ?? 5000);
  return withDeadlineTransaction(
    pool,
    deadlineMs,
    async (tx) => {
      const jobRow = await tx.query<{
        user_id: string;
        resource_id: string | null;
        job_type: string;
      }>(
        `SELECT user_id, resource_id, job_type FROM app.background_jobs WHERE id = $1 FOR UPDATE`,
        [fence.jobId],
      );
      const job = jobRow.rows[0];
      if (!job || job.job_type !== ENRICHMENT_JOB_TYPE || job.resource_id !== resourceId) {
        return false;
      }
      const leaseValid = await tx.query<{ valid: boolean }>(
        `SELECT (
           status = 'running'
           AND lease_token = $2
           AND lease_owner = $3
           AND lease_expires_at > date_trunc('milliseconds', clock_timestamp())
         ) AS valid
         FROM app.background_jobs WHERE id = $1`,
        [fence.jobId, fence.leaseToken, fence.workerId],
      );
      if (leaseValid.rows[0]?.valid !== true) return false;

      const enrRes = await tx.query<{
        enrichment_id: string;
        generation: number;
        source_extraction_generation: number;
        active_job_id: string | null;
      }>(
        `SELECT enrichment_id, generation, source_extraction_generation, active_job_id
         FROM app.resource_enrichments
         WHERE user_id = $1 AND resource_id = $2
         FOR UPDATE`,
        [job.user_id, resourceId],
      );
      const enr = enrRes.rows[0];
      if (
        !enr ||
        enr.generation !== generation ||
        enr.source_extraction_generation !== sourceExtractionGeneration ||
        enr.active_job_id !== fence.jobId ||
        (data.expectedEnrichmentId !== undefined && enr.enrichment_id !== data.expectedEnrichmentId)
      ) {
        return false;
      }

      // Check authoritative extraction generation one final time before committing AI output!
      const extRes = await tx.query<{ generation: number; extraction_status: string }>(
        `SELECT generation, extraction_status
         FROM app.resource_extractions
         WHERE user_id = $1 AND resource_id = $2`,
        [job.user_id, resourceId],
      );
      const ext = extRes.rows[0];
      if (
        !ext ||
        ext.generation !== sourceExtractionGeneration ||
        (ext.extraction_status !== "extracted" && ext.extraction_status !== "limited")
      ) {
        return false;
      }

      // Check owner consent one last time before committing AI output!
      const prefRes = await tx.query<{ ai_enrichment_enabled: boolean }>(
        `SELECT ai_enrichment_enabled FROM app.user_preferences WHERE user_id = $1`,
        [job.user_id],
      );
      if (prefRes.rows[0]?.ai_enrichment_enabled !== true) return false;

      if (options.signal?.aborted) return false;

      const upd = await tx.query(
        `UPDATE app.resource_enrichments
         SET enrichment_status = 'completed',
             provider = $4,
             model = $5,
             prompt_version = $6,
             schema_version = $7,
             is_synthetic = $8,
             suggested_title = $9,
             summary = $10,
             purpose = $11,
             purpose_detail = $12,
             category_suggestions = $13::jsonb,
             tag_suggestions = $14::jsonb,
             next_actions = $15::jsonb,
             deadline_candidates = $16::jsonb,
             uncertainty_notes = $17::jsonb,
             last_error_code = NULL,
             completed_at = date_trunc('milliseconds', clock_timestamp()),
             updated_at = date_trunc('milliseconds', clock_timestamp())
         WHERE user_id = $1 AND resource_id = $2 AND generation = $3 AND enrichment_id = $18`,
        [
          job.user_id,
          resourceId,
          generation,
          data.provider.slice(0, AI_LIMITS.MAX_PROVIDER_NAME_CHARS),
          data.model.slice(0, AI_LIMITS.MAX_MODEL_NAME_CHARS),
          ENRICHMENT_PROMPT_VERSION,
          ENRICHMENT_SCHEMA_VERSION,
          data.isSynthetic,
          data.output.suggestedTitle,
          data.output.summary,
          data.output.purpose,
          data.output.purposeDetail,
          JSON.stringify(data.output.categorySuggestions),
          JSON.stringify(data.output.tagSuggestions),
          JSON.stringify(data.output.nextActions),
          JSON.stringify(data.output.deadlineCandidates),
          JSON.stringify(data.output.uncertaintyNotes),
          enr.enrichment_id,
        ],
      );
      return (upd.rowCount ?? 0) === 1;
    },
    { nowMs, ...(options.signal ? { signal: options.signal } : {}) },
  );
}

export async function persistEnrichmentTerminalStatus(
  pool: Pool,
  fence: LeaseFence,
  resourceId: string,
  generation: number,
  status: "disabled" | "failed" | "quota_limited",
  errorCode: AiErrorCode,
  options: DeadlineOptions & { expectedEnrichmentId?: string } = {},
): Promise<boolean> {
  const nowMs = options.nowMs ?? (() => performance.now());
  const deadlineMs = options.deadlineMs ?? nowMs() + (options.timeoutMs ?? 5000);
  return withDeadlineTransaction(
    pool,
    deadlineMs,
    async (tx) => {
      const jobRow = await tx.query<{
        user_id: string;
        resource_id: string | null;
        job_type: string;
      }>(
        `SELECT user_id, resource_id, job_type FROM app.background_jobs WHERE id = $1 FOR UPDATE`,
        [fence.jobId],
      );
      const job = jobRow.rows[0];
      if (!job || job.job_type !== ENRICHMENT_JOB_TYPE || job.resource_id !== resourceId) {
        return false;
      }
      const leaseValid = await tx.query<{ valid: boolean }>(
        `SELECT (
           status = 'running'
           AND lease_token = $2
           AND lease_owner = $3
           AND lease_expires_at > date_trunc('milliseconds', clock_timestamp())
         ) AS valid
         FROM app.background_jobs WHERE id = $1`,
        [fence.jobId, fence.leaseToken, fence.workerId],
      );
      if (leaseValid.rows[0]?.valid !== true) return false;

      const upd = await tx.query(
        `UPDATE app.resource_enrichments
         SET enrichment_status = $4,
             last_error_code = $5,
             updated_at = date_trunc('milliseconds', clock_timestamp())
         WHERE user_id = $1
           AND resource_id = $2
           AND generation = $3
           AND active_job_id = $6
           AND ($7::uuid IS NULL OR enrichment_id = $7::uuid)`,
        [
          job.user_id,
          resourceId,
          generation,
          status,
          errorCode,
          fence.jobId,
          options.expectedEnrichmentId ?? null,
        ],
      );
      return (upd.rowCount ?? 0) === 1;
    },
    { nowMs, ...(options.signal ? { signal: options.signal } : {}) },
  );
}
