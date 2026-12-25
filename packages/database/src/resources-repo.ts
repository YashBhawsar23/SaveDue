import {
  computeSearchContextFingerprint,
  encodeResourceCursor,
  type DecodedResourceCursor,
} from "./cursor.js";
export * from "./cursor.js";
import {
  escapeLikeLiteral,
  hasSearchableLexeme,
  isUrlLikeSearchTerm,
  type ResourceSort,
} from "@saved-resources/shared/search-validation";
import type { ExtractionStatus } from "@saved-resources/shared/extraction";
import {
  EFFECTIVE_EXTRACTION_ERROR_FROM_JOIN_SQL,
  EFFECTIVE_EXTRACTION_STATUS_FROM_JOIN_SQL,
  scheduleResourceExtractionTx,
} from "./extractions-repo.js";
import {
  isReminderOverdue,
  resolveLocalDateTimeToUtc,
  validateReminderBounds,
  type AmbiguousTimeCandidate,
  type ReminderSource,
  type ReminderStatus,
} from "@saved-resources/shared/reminders";
import { isValidIanaTimezone } from "@saved-resources/shared/auth-validation";
import {
  cancelActiveReminderForResourceTx,
  completeActiveReminderForResourceTx,
  mapReminderRow,
  type ReminderRecord,
  type ScheduleInput,
} from "./reminders-repo.js";
import {
  checkReferences,
  lockOwner,
  writeChildren,
  type OrganisationInput,
} from "./organisation-repo.js";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { withUserTransaction } from "./transactions.js";

export type ResourceLifecycleStatus = "active" | "archived";
export type ResourceProgressStatus = "unreviewed" | "reviewed" | "completed";
export type ResourceProcessingLifecycleStatus = "manual";

export interface ResourceExtractionView {
  status: ExtractionStatus;
  errorCode: string | null;
  sourceHost: string | null;
  sourceHadQuery: boolean;
  extractedTitle: string | null;
  extractedDescription: string | null;
  siteName: string | null;
  language: string | null;
  readableText: string | null;
  wordCount: number | null;
  httpStatus: number | null;
  requestedAt: Date | null;
  startedAt: Date | null;
  extractedAt: Date | null;
  updatedAt: Date | null;
}

export interface ResourceRecord {
  categoryId: string | null;
  tagIds: string[];
  hasNote: boolean;
  note: string | null;
  id: string;
  userId: string;
  originalUrl: string;
  normalisedUrl: string;
  userTitle: string | null;
  userDescription: string | null;
  isFavourite: boolean;
  status: ResourceLifecycleStatus;
  progressStatus: ResourceProgressStatus;
  reviewedAt: Date | null;
  completedAt: Date | null;
  processingStatus: ResourceProcessingLifecycleStatus;
  archivedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  extraction: ResourceExtractionView;
  activeReminder: ReminderRecord | null;
}

interface RawResourceRow {
  category_id: string | null;
  tag_ids?: string[];
  has_note?: boolean;
  note?: string | null;
  id: string;
  user_id: string;
  original_url: string;
  normalised_url: string;
  user_title: string | null;
  user_description: string | null;
  is_favourite: boolean;
  status: ResourceLifecycleStatus;
  progress_status: ResourceProgressStatus;
  reviewed_at: Date | null;
  completed_at: Date | null;
  processing_status: ResourceProcessingLifecycleStatus;
  archived_at: Date | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  rem_id?: string | null;
  rem_due_at?: Date | null;
  rem_scheduled_timezone?: string | null;
  rem_status?: ReminderStatus | null;
  rem_version?: number | null;
  rem_source?: ReminderSource | null;
  rem_source_enrichment_id?: string | null;
  rem_source_extraction_generation?: number | null;
  rem_source_deadline_index?: number | null;
  rem_source_deadline_decision?: "accepted" | "corrected" | null;
  rem_source_deadline_date_iso?: string | null;
  rem_source_deadline_label?: string | null;
  rem_completed_at?: Date | null;
  rem_cancelled_at?: Date | null;
  rem_created_at?: Date | null;
  rem_updated_at?: Date | null;
  server_now?: Date | null;
  ext_status?: ExtractionStatus | null;
  ext_error_code?: string | null;
  ext_source_host?: string | null;
  ext_source_had_query?: boolean | null;
  ext_title?: string | null;
  ext_description?: string | null;
  ext_site_name?: string | null;
  ext_language?: string | null;
  ext_readable_text?: string | null;
  ext_word_count?: number | null;
  ext_http_status?: number | null;
  ext_requested_at?: Date | null;
  ext_started_at?: Date | null;
  ext_extracted_at?: Date | null;
  ext_updated_at?: Date | null;
  ext_job_status?: string | null;
  ext_job_error_code?: string | null;
}

const RESOURCE_COLUMNS = `
  id,
  user_id,
  original_url,
  normalised_url,
  user_title,
  user_description,
  is_favourite,
  status,
  progress_status,
  reviewed_at,
  completed_at,
  processing_status,
  archived_at,
  version,
  created_at,
  updated_at,category_id
`;
const QUALIFIED_RESOURCE_COLUMNS = `
  resources.id,
  resources.user_id,
  resources.original_url,
  resources.normalised_url,
  resources.user_title,
  resources.user_description,
  resources.is_favourite,
  resources.status,
  resources.progress_status,
  resources.reviewed_at,
  resources.completed_at,
  resources.processing_status,
  resources.archived_at,
  resources.version,
  resources.created_at,
  resources.updated_at,
  resources.category_id
`;
const ACTIVE_REMINDER_JOIN_SQL = `LEFT JOIN app.reminders active_rem
  ON active_rem.user_id = resources.user_id
 AND active_rem.resource_id = resources.id
 AND active_rem.status = 'scheduled'`;
const ACTIVE_REMINDER_COLUMNS = `
  active_rem.id AS rem_id,
  active_rem.due_at AS rem_due_at,
  active_rem.scheduled_timezone AS rem_scheduled_timezone,
  active_rem.status AS rem_status,
  active_rem.version AS rem_version,
  active_rem.source AS rem_source,
  active_rem.source_enrichment_id AS rem_source_enrichment_id,
  active_rem.source_extraction_generation AS rem_source_extraction_generation,
  active_rem.source_deadline_index AS rem_source_deadline_index,
  active_rem.source_deadline_decision AS rem_source_deadline_decision,
  active_rem.source_deadline_date_iso AS rem_source_deadline_date_iso,
  active_rem.source_deadline_label AS rem_source_deadline_label,
  active_rem.completed_at AS rem_completed_at,
  active_rem.cancelled_at AS rem_cancelled_at,
  active_rem.created_at AS rem_created_at,
  active_rem.updated_at AS rem_updated_at,
  date_trunc('milliseconds', now()) AS server_now`;
const SUMMARY = `${QUALIFIED_RESOURCE_COLUMNS},
 ARRAY(SELECT tag_id FROM app.resource_tags t WHERE t.user_id=resources.user_id AND t.resource_id=resources.id ORDER BY tag_id) AS tag_ids,
 EXISTS(SELECT 1 FROM app.personal_notes n WHERE n.user_id=resources.user_id AND n.resource_id=resources.id) AS has_note,
 (SELECT ${EFFECTIVE_EXTRACTION_STATUS_FROM_JOIN_SQL}
  FROM app.resource_extractions e
  LEFT JOIN app.background_jobs j ON j.user_id=e.user_id AND j.id=e.active_job_id
  WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_status,
 (SELECT ${EFFECTIVE_EXTRACTION_ERROR_FROM_JOIN_SQL}
  FROM app.resource_extractions e
  LEFT JOIN app.background_jobs j ON j.user_id=e.user_id AND j.id=e.active_job_id
  WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_error_code,
 (SELECT e.source_host FROM app.resource_extractions e WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_source_host,
 (SELECT e.source_had_query FROM app.resource_extractions e WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_source_had_query,
 (SELECT e.site_name FROM app.resource_extractions e WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_site_name,
 (SELECT e.word_count FROM app.resource_extractions e WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_word_count,
 (SELECT e.extracted_at FROM app.resource_extractions e WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_extracted_at,
 (SELECT e.updated_at FROM app.resource_extractions e WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_updated_at,
 ${ACTIVE_REMINDER_COLUMNS}`;
const DETAIL = `${SUMMARY},
 (SELECT body FROM app.personal_notes n WHERE n.user_id=resources.user_id AND n.resource_id=resources.id) AS note,
 (SELECT e.extracted_title FROM app.resource_extractions e WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_title,
 (SELECT e.extracted_description FROM app.resource_extractions e WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_description,
 (SELECT e.language FROM app.resource_extractions e WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_language,
 (SELECT e.readable_text FROM app.resource_extractions e WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_readable_text,
 (SELECT e.http_status FROM app.resource_extractions e WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_http_status,
 (SELECT e.requested_at FROM app.resource_extractions e WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_requested_at,
 (SELECT e.started_at FROM app.resource_extractions e WHERE e.user_id=resources.user_id AND e.resource_id=resources.id) AS ext_started_at`;

function mapRow(row: RawResourceRow, nowUtc: Date = new Date()): ResourceRecord {
  const activeReminder: ReminderRecord | null =
    row.rem_id && row.rem_due_at && row.rem_scheduled_timezone && row.rem_status && row.rem_version
      ? {
          id: row.rem_id,
          userId: row.user_id,
          resourceId: row.id,
          dueAt: row.rem_due_at,
          scheduledTimezone: row.rem_scheduled_timezone,
          status: row.rem_status,
          version: row.rem_version,
          source: row.rem_source ?? "manual",
          sourceEnrichmentId: row.rem_source_enrichment_id ?? null,
          sourceExtractionGeneration: row.rem_source_extraction_generation ?? null,
          sourceDeadlineIndex: row.rem_source_deadline_index ?? null,
          sourceDeadlineDecision: row.rem_source_deadline_decision ?? null,
          sourceDeadlineDateIso: row.rem_source_deadline_date_iso ?? null,
          sourceDeadlineLabel: row.rem_source_deadline_label ?? null,
          completedAt: row.rem_completed_at ?? null,
          cancelledAt: row.rem_cancelled_at ?? null,
          createdAt: row.rem_created_at ?? row.created_at,
          updatedAt: row.rem_updated_at ?? row.updated_at,
          isOverdue: isReminderOverdue(row.rem_status, row.rem_due_at, nowUtc),
        }
      : null;

  return {
    id: row.id,
    categoryId: row.category_id,
    tagIds: row.tag_ids ?? [],
    hasNote: row.has_note ?? false,
    note: row.note ?? null,
    userId: row.user_id,
    originalUrl: row.original_url,
    normalisedUrl: row.normalised_url,
    userTitle: row.user_title,
    userDescription: row.user_description,
    isFavourite: row.is_favourite,
    status: row.status,
    progressStatus: row.progress_status,
    reviewedAt: row.reviewed_at,
    completedAt: row.completed_at,
    processingStatus: row.processing_status,
    archivedAt: row.archived_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    extraction: {
      status: row.ext_status ?? "not_requested",
      errorCode: row.ext_error_code ?? null,
      sourceHost: row.ext_source_host ?? null,
      sourceHadQuery: row.ext_source_had_query ?? false,
      extractedTitle: row.ext_title ?? null,
      extractedDescription: row.ext_description ?? null,
      siteName: row.ext_site_name ?? null,
      language: row.ext_language ?? null,
      readableText: row.ext_readable_text ?? null,
      wordCount: row.ext_word_count ?? null,
      httpStatus: row.ext_http_status ?? null,
      requestedAt: row.ext_requested_at ?? null,
      startedAt: row.ext_started_at ?? null,
      extractedAt: row.ext_extracted_at ?? null,
      updatedAt: row.ext_updated_at ?? null,
    },
    activeReminder,
  };
}

export interface CreateResourceInput extends OrganisationInput {
  originalUrl: string;
  normalisedUrl: string;
  userTitle: string | null;
  userDescription: string | null;
  quotaPerUser: number;
  allowAutoEnqueue?: boolean;
  userMaxPendingJobs?: number;
  globalMaxPendingJobs?: number;
  reminder?: ScheduleInput | undefined;
}

export type CreateResourceResult =
  | { ok: true; resource: ResourceRecord }
  | { ok: false; reason: "duplicate"; existingResourceId?: string }
  | { ok: false; reason: "quota_exceeded" }
  | { ok: false; reason: "account_missing" }
  | { ok: false; reason: "timezone_changed"; accountTimezone: string }
  | {
      ok: false;
      reason: "invalid_schedule";
      code: string;
      message: string;
      candidates?: AmbiguousTimeCandidate[];
    };

/**
 * Atomically creates a resource strictly scoped to `userId` inside an RLS-enforced
 * transaction (`withUserTransaction`).
 *
 * Lock order compatibility with Stage 03 account deletion (`907c302`):
 * - Acquires `app.users WHERE id = $1 FOR UPDATE` first (never acquiring any
 *   credential-related lock afterwards), so concurrent account deletion either
 *   completes first (returning `account_missing` — never resurrecting data) or
 *   waits for creation and cascades it cleanly on deletion.
 * - Enforces per-user quota (active + archived) atomically under the user row lock.
 * - Enforces uniqueness atomically via `ON CONFLICT (user_id, normalised_url) DO NOTHING`.
 */
export async function createResource(
  pool: Pool,
  userId: string,
  input: CreateResourceInput,
): Promise<CreateResourceResult> {
  return withUserTransaction(pool, userId, async (tx) => {
    if (!(await lockOwner(tx, userId))) {
      return { ok: false, reason: "account_missing" };
    }

    // Check duplicate first inside user lock so duplicate requests don't falsely return quota_exceeded.
    const dupCheck = await tx.query<{ id: string }>(
      `SELECT id FROM app.resources WHERE user_id = $1 AND normalised_url = $2 LIMIT 1`,
      [userId, input.normalisedUrl],
    );
    const existingDupId = dupCheck.rows[0]?.id;
    if (existingDupId) {
      return { ok: false, reason: "duplicate", existingResourceId: existingDupId };
    }

    const countRes = await tx.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM app.resources WHERE user_id = $1`,
      [userId],
    );
    const currentCount = countRes.rows[0]?.cnt ?? 0;
    if (currentCount >= input.quotaPerUser) {
      return { ok: false, reason: "quota_exceeded" };
    }

    await checkReferences(tx, userId, input);

    // Validate optional initial reminder BEFORE inserting the resource row so an invalid,
    // past, nonexistent DST, ambiguous, or stale-timezone reminder never leaves partial data.
    let resolvedReminderDueAt: Date | null = null;
    let resolvedReminderTz: string | null = null;
    let authoritativeNow: Date | null = null;
    if (input.reminder) {
      // Always read wall-clock `clock_timestamp()` after lockOwner() so scheduling bounds
      // never rely on a stale transaction-start `now()` timestamp.
      const nowRes = await tx.query<{ now_ts: Date }>(
        `SELECT date_trunc('milliseconds', clock_timestamp()) AS now_ts`,
      );
      authoritativeNow = nowRes.rows[0]!.now_ts;
      const prefRes = await tx.query<{ timezone: string }>(
        `SELECT timezone FROM app.user_preferences WHERE user_id = $1`,
        [userId],
      );
      const rawTz = prefRes.rows[0]?.timezone ?? "UTC";
      const accountTimezone = isValidIanaTimezone(rawTz) ? rawTz : "UTC";
      if (input.reminder.expectedTimezone !== accountTimezone) {
        return { ok: false, reason: "timezone_changed", accountTimezone };
      }
      const resolved = resolveLocalDateTimeToUtc(
        input.reminder.localDate,
        input.reminder.localTime,
        accountTimezone,
        {
          disambiguation: input.reminder.disambiguation,
          expectedOffsetMinutes: input.reminder.expectedOffsetMinutes,
        },
      );
      if (!resolved.ok) {
        return {
          ok: false,
          reason: "invalid_schedule",
          code: resolved.reason.toUpperCase(),
          message: resolved.message,
          ...(resolved.candidates ? { candidates: resolved.candidates } : {}),
        };
      }
      const bounds = validateReminderBounds(resolved.utc, authoritativeNow);
      if (!bounds.valid) {
        return {
          ok: false,
          reason: "invalid_schedule",
          code: bounds.reason === "in_past" ? "REMINDER_IN_PAST" : "REMINDER_TOO_FAR",
          message: bounds.message,
        };
      }
      resolvedReminderDueAt = resolved.utc;
      resolvedReminderTz = accountTimezone;
    }

    const id = randomUUID();
    const insertRes = await tx.query<RawResourceRow>(
      `INSERT INTO app.resources (
         id,
         user_id,
         original_url,
         normalised_url,
         user_title,
         user_description, category_id
       )
       VALUES ($1, $2, $3, $4, $5, $6,$7)
       ON CONFLICT (user_id, normalised_url) DO NOTHING
       RETURNING ${RESOURCE_COLUMNS}`,
      [
        id,
        userId,
        input.originalUrl,
        input.normalisedUrl,
        input.userTitle,
        input.userDescription,
        input.categoryId,
      ],
    );

    const created = insertRes.rows[0];
    if (!created) {
      const existing = await tx.query<{ id: string }>(
        `SELECT id FROM app.resources WHERE user_id = $1 AND normalised_url = $2 LIMIT 1`,
        [userId, input.normalisedUrl],
      );
      const existingId = existing.rows[0]?.id;
      return existingId
        ? { ok: false, reason: "duplicate", existingResourceId: existingId }
        : { ok: false, reason: "duplicate" };
    }

    await writeChildren(tx, userId, id, input.tagIds, input.note ?? undefined);

    let createdReminder: ReminderRecord | null = null;
    if (resolvedReminderDueAt && resolvedReminderTz && authoritativeNow) {
      const remId = randomUUID();
      const remInsert = await tx.query<{
        id: string;
        user_id: string;
        resource_id: string;
        due_at: Date;
        scheduled_timezone: string;
        status: ReminderStatus;
        version: number;
        source: ReminderSource;
        source_enrichment_id: string | null;
        source_extraction_generation: number | null;
        source_deadline_index: number | null;
        source_deadline_decision: "accepted" | "corrected" | null;
        source_deadline_date_iso: string | null;
        source_deadline_label: string | null;
        completed_at: Date | null;
        cancelled_at: Date | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `INSERT INTO app.reminders (
           id, user_id, resource_id, due_at, scheduled_timezone, status, version, source,
           created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, 'scheduled', 1, 'manual', $6, $6)
         RETURNING id, user_id, resource_id, due_at, scheduled_timezone, status, version, source,
                   source_enrichment_id, source_extraction_generation, source_deadline_index,
                   source_deadline_decision, source_deadline_date_iso, source_deadline_label,
                   completed_at, cancelled_at, created_at, updated_at`,
        [
          remId,
          userId,
          id,
          resolvedReminderDueAt.toISOString(),
          resolvedReminderTz,
          authoritativeNow.toISOString(),
        ],
      );
      createdReminder = mapReminderRow(remInsert.rows[0]!, authoritativeNow);
    }

    // Schedule asynchronous extraction inside the SAME owner transaction (save-first:
    // ineligible/sensitive/query-bearing/quota-limited links still commit cleanly!).
    const sched = await scheduleResourceExtractionTx(tx, {
      userId,
      resourceId: id,
      normalisedUrl: input.normalisedUrl,
      allowQueryParams: false,
      resetExisting: false,
      ...(input.allowAutoEnqueue !== undefined ? { allowAutoEnqueue: input.allowAutoEnqueue } : {}),
      ...(input.userMaxPendingJobs !== undefined
        ? { userMaxPendingJobs: input.userMaxPendingJobs }
        : {}),
      ...(input.globalMaxPendingJobs !== undefined
        ? { globalMaxPendingJobs: input.globalMaxPendingJobs }
        : {}),
    });
    const now = new Date();
    return {
      ok: true,
      resource: {
        ...mapRow(
          {
            ...created,
            tag_ids: [...(input.tagIds ?? [])].sort(),
            note: input.note ?? null,
            has_note: !!input.note,
            ext_status: sched.status === "queued" ? "queued" : "not_requested",
            ext_error_code:
              sched.status === "not_requested" ||
              sched.status === "quota_exceeded" ||
              sched.status === "queue_full"
                ? sched.errorCode
                : null,
            ext_source_host:
              sched.status === "queued" ||
              sched.status === "not_requested" ||
              sched.status === "quota_exceeded" ||
              sched.status === "queue_full"
                ? sched.sourceHost
                : null,
            ext_source_had_query:
              sched.status === "queued" ||
              sched.status === "not_requested" ||
              sched.status === "quota_exceeded" ||
              sched.status === "queue_full"
                ? sched.sourceHadQuery
                : false,
            ext_requested_at: sched.status === "queued" ? now : null,
            ext_updated_at: now,
          },
          authoritativeNow ?? now,
        ),
        activeReminder: createdReminder,
      },
    };
  });
}

/**
 * Fetches a single resource strictly scoped to `userId` (RLS + explicit `WHERE user_id = $2`).
 */
export async function getResourceById(
  pool: Pool,
  userId: string,
  resourceId: string,
): Promise<ResourceRecord | null> {
  return withUserTransaction(pool, userId, async (tx) => {
    const res = await tx.query<RawResourceRow>(
      `SELECT ${DETAIL}
       FROM app.resources
       ${ACTIVE_REMINDER_JOIN_SQL}
       WHERE resources.id = $1 AND resources.user_id = $2`,
      [resourceId, userId],
    );
    const row = res.rows[0];
    return row ? mapRow(row, row.server_now ?? new Date()) : null;
  });
}

export interface ListResourcesInput {
  limit: number;
  sort?: ResourceSort;
  fingerprint?: string;
  /** Pre-normalised unique search terms (from `normalizeSearchQuery`). */
  searchTerms?: string[];
  /** False when search input contains only punctuation/whitespace (yields empty result safely). */
  hasSearchableLexemes?: boolean;
  /** Owned category UUID, `"uncategorised"`, or undefined for all categories. */
  categoryId?: string;
  /** Canonical sorted deduplicated tag UUIDs (AND semantics). */
  tagIds?: string[];
  status?: ResourceLifecycleStatus;
  isFavourite?: boolean;
  processingStatus?: ResourceProcessingLifecycleStatus;
  extractionStatus?: ExtractionStatus;
  /** Inclusive UTC instant for local-midnight `savedFrom`. */
  savedFromUtc?: Date;
  /** Exclusive UTC instant for next-day local-midnight `savedTo`. */
  savedToUtc?: Date;
  cursor?: DecodedResourceCursor;
}

export type ListResourcesResult =
  | {
      ok: true;
      items: ResourceRecord[];
      nextCursor: string | null;
    }
  | {
      ok: false;
      reason: "invalid_cursor";
    };

// Fixed internal allowlist of SQL sort expressions (never interpolated from user input).
const TITLE_SORT_EXPR = `lower(COALESCE(NULLIF(btrim(resources.user_title), ''), resources.normalised_url)) COLLATE "C"`;

const SORT_ORDER_BY: Record<ResourceSort, string> = {
  newest: "resources.created_at DESC, resources.id DESC",
  oldest: "resources.created_at ASC, resources.id ASC",
  updated: "resources.updated_at DESC, resources.id DESC",
  "title-asc": `${TITLE_SORT_EXPR} ASC, resources.id ASC`,
  "title-desc": `${TITLE_SORT_EXPR} DESC, resources.id DESC`,
  "reminder-asc":
    "active_rem.due_at ASC NULLS LAST, CASE WHEN active_rem.id IS NOT NULL THEN resources.id END ASC NULLS LAST, resources.created_at DESC, resources.id DESC",
};

const SEARCH_DOC_EXPR = `(
  setweight(to_tsvector('simple', COALESCE(resources.user_title, '')), 'A') ||
  setweight(to_tsvector('simple', COALESCE(resources.user_description, '')), 'B') ||
  setweight(to_tsvector('simple', resources.original_url || ' ' || resources.normalised_url), 'C') ||
  setweight(to_tsvector('simple', COALESCE((
    SELECT string_agg(t.name, ' ')
    FROM app.resource_tags rt
    JOIN app.tags t ON t.user_id = rt.user_id AND t.id = rt.tag_id
    WHERE rt.user_id = resources.user_id AND rt.resource_id = resources.id
  ), '')), 'B') ||
  setweight(to_tsvector('simple', COALESCE((
    SELECT n.body
    FROM app.personal_notes n
    WHERE n.user_id = resources.user_id AND n.resource_id = resources.id
  ), '')), 'C')
)`;

const SEARCH_STATEMENT_TIMEOUT_MS = 3000;

/**
 * Lists owned resources with Stage 07 server-side full-text search, multi-facet
 * filtering, deterministic allowlisted sorting, and keyset pagination.
 *
 * Security & performance guarantees:
 * - Always executes inside `withUserTransaction` (RLS + explicit `user_id = $1`).
 * - Every related-table subquery (`resource_tags`, `tags`, `personal_notes`)
 *   includes explicit owner predicates.
 * - All user values are strictly parameterised; `ORDER BY` comes from a fixed allowlist.
 * - Bounded transaction-local `statement_timeout` prevents runaway queries.
 * - Private note bodies and search vectors are NEVER returned in list summaries.
 * - Never executes an unconditional `COUNT(*)`.
 */
export async function listResources(
  pool: Pool,
  userId: string,
  input: ListResourcesInput,
): Promise<ListResourcesResult> {
  const sort: ResourceSort = input.sort ?? "newest";
  const hasSearch = input.searchTerms !== undefined && input.searchTerms.length > 0;

  // Punctuation-only search input produces no searchable lexemes: return empty safely
  // rather than accidentally matching every resource.
  if (input.hasSearchableLexemes === false && input.searchTerms !== undefined) {
    return { ok: true, items: [], nextCursor: null };
  }

  const fetchLimit = input.limit + 1;

  return withUserTransaction(pool, userId, async (tx) => {
    await tx.query(`SET LOCAL statement_timeout = ${SEARCH_STATEMENT_TIMEOUT_MS}`);

    const params: unknown[] = [userId];
    const push = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    const where: string[] = ["resources.user_id = $1"];

    // 1. Category filter (`uncategorised` or specific UUID; foreign/unknown UUID yields 0 rows).
    if (input.categoryId === "uncategorised") {
      where.push("resources.category_id IS NULL");
    } else if (input.categoryId !== undefined) {
      where.push(`resources.category_id = ${push(input.categoryId)}::uuid`);
    }

    // 2. Multi-tag AND filter (every requested tag must be assigned to the resource for this owner).
    if (input.tagIds && input.tagIds.length > 0) {
      for (const tagId of input.tagIds) {
        const tagParam = push(tagId);
        where.push(
          `EXISTS (
            SELECT 1 FROM app.resource_tags rt
            WHERE rt.user_id = resources.user_id
              AND rt.resource_id = resources.id
              AND rt.tag_id = ${tagParam}::uuid
          )`,
        );
      }
    }

    // 3. Scalar attribute filters.
    if (input.status !== undefined) {
      where.push(`resources.status = ${push(input.status)}`);
    }
    if (input.isFavourite !== undefined) {
      where.push(`resources.is_favourite = ${push(input.isFavourite)}::boolean`);
    }
    if (input.processingStatus !== undefined) {
      where.push(`resources.processing_status = ${push(input.processingStatus)}`);
    }
    if (input.extractionStatus !== undefined) {
      const esParam = push(input.extractionStatus);
      where.push(
        `COALESCE((SELECT ${EFFECTIVE_EXTRACTION_STATUS_FROM_JOIN_SQL}
          FROM app.resource_extractions e
          LEFT JOIN app.background_jobs j ON j.user_id = e.user_id AND j.id = e.active_job_id
          WHERE e.user_id = resources.user_id AND e.resource_id = resources.id), 'not_requested') = ${esParam}`,
      );
    }

    // 4. Saved-date range (inclusive start, exclusive next-day end).
    if (input.savedFromUtc !== undefined) {
      where.push(
        `resources.created_at >= ${push(input.savedFromUtc.toISOString())}::timestamptz(3)`,
      );
    }
    if (input.savedToUtc !== undefined) {
      where.push(`resources.created_at < ${push(input.savedToUtc.toISOString())}::timestamptz(3)`);
    }

    // 5. Cross-field full-text search (explicit 'simple' config) + bounded escaped URL fallback.
    // Standalone pure-punctuation tokens alongside searchable words are skipped for lexical
    // matching so queries like "OWASP ! security" still match valid sibling terms.
    // Pure-lexical terms are combined into ONE `plainto_tsquery('simple', $joined)` so
    // PostgreSQL evaluates `SEARCH_DOC_EXPR` once per row even on max 20-term queries (avoiding
    // 20x duplicate subplan evaluation when LATERAL subqueries are inlined).
    // Literal URL-like terms still support escaped ILIKE substring fallback.
    let fromClause = `FROM app.resources\n       ${ACTIVE_REMINDER_JOIN_SQL}`;
    if (hasSearch) {
      const terms = input.searchTerms!;
      const lexicalTerms: string[] = [];
      const urlFallbackClauses: string[] = [];
      for (const term of terms) {
        if (!hasSearchableLexeme(term)) {
          // Pure punctuation token (e.g. "!", "-", "...") alongside searchable words: skip so
          // it does not produce an empty tsquery that zeroes out valid sibling word matches.
          // Pure-punctuation-only queries are already short-circuited above.
          continue;
        }
        if (isUrlLikeSearchTerm(term)) {
          const termParam = push(term);
          const likeParam = push(`%${escapeLikeLiteral(term)}%`);
          urlFallbackClauses.push(
            `(
              (numnode(plainto_tsquery('simple', ${termParam})) > 0 AND search_doc.doc @@ plainto_tsquery('simple', ${termParam}))
              OR resources.original_url ILIKE ${likeParam} ESCAPE '\\'
              OR resources.normalised_url ILIKE ${likeParam} ESCAPE '\\'
            )`,
          );
        } else {
          lexicalTerms.push(term);
        }
      }
      const docParamClauses: string[] = [];
      if (lexicalTerms.length > 0) {
        const combinedParam = push(lexicalTerms.join(" "));
        docParamClauses.push(
          `(numnode(plainto_tsquery('simple', ${combinedParam})) > 0 AND search_doc.doc @@ plainto_tsquery('simple', ${combinedParam}))`,
        );
      }
      docParamClauses.push(...urlFallbackClauses);
      if (docParamClauses.length > 0) {
        fromClause = `FROM app.resources\n       ${ACTIVE_REMINDER_JOIN_SQL}\n       CROSS JOIN LATERAL (SELECT ${SEARCH_DOC_EXPR} AS doc) AS search_doc`;
        where.push(`(${docParamClauses.join(" AND ")})`);
      }
    }

    // 6. Deterministic keyset cursor predicate.
    if (input.cursor) {
      if (input.cursor.sort === "newest") {
        const cParam = push(input.cursor.createdAt.toISOString());
        const iParam = push(input.cursor.id);
        where.push(
          `(resources.created_at, resources.id) < (${cParam}::timestamptz(3), ${iParam}::uuid)`,
        );
      } else if (input.cursor.sort === "oldest") {
        const cParam = push(input.cursor.createdAt.toISOString());
        const iParam = push(input.cursor.id);
        where.push(
          `(resources.created_at, resources.id) > (${cParam}::timestamptz(3), ${iParam}::uuid)`,
        );
      } else if (input.cursor.sort === "updated") {
        const uParam = push(input.cursor.updatedAt.toISOString());
        const iParam = push(input.cursor.id);
        where.push(
          `(resources.updated_at, resources.id) < (${uParam}::timestamptz(3), ${iParam}::uuid)`,
        );
      } else if (input.cursor.sort === "reminder-asc") {
        // Owner-scoped anchor for upcoming-reminder ordering (reminders first, then unreminded newest-first).
        const anchorRes = await tx.query<{
          rem_due_at: Date | null;
          created_at: Date;
          id: string;
        }>(
          `SELECT active_rem.due_at AS rem_due_at, resources.created_at, resources.id
           FROM app.resources
           ${ACTIVE_REMINDER_JOIN_SQL}
           WHERE resources.user_id = $1 AND resources.id = $2::uuid`,
          [userId, input.cursor.id],
        );
        const anchor = anchorRes.rows[0];
        if (!anchor) {
          return { ok: false, reason: "invalid_cursor" };
        }
        if (anchor.rem_due_at !== null) {
          const dParam = push(anchor.rem_due_at.toISOString());
          const iParam = push(anchor.id);
          where.push(
            `(
              (active_rem.due_at IS NOT NULL AND (active_rem.due_at, resources.id) > (${dParam}::timestamptz(3), ${iParam}::uuid))
              OR active_rem.id IS NULL
            )`,
          );
        } else {
          const cParam = push(anchor.created_at.toISOString());
          const iParam = push(anchor.id);
          where.push(
            `(active_rem.id IS NULL AND (resources.created_at, resources.id) < (${cParam}::timestamptz(3), ${iParam}::uuid))`,
          );
        }
      } else {
        // Owner-scoped server-resolved anchor for lossless title sorting (zero raw title/URL in cursor).
        const anchorRes = await tx.query<{ sort_key: string; id: string }>(
          `SELECT ${TITLE_SORT_EXPR} AS sort_key, resources.id
           FROM app.resources
           WHERE resources.user_id = $1 AND resources.id = $2::uuid`,
          [userId, input.cursor.id],
        );
        const anchor = anchorRes.rows[0];
        if (!anchor) {
          return { ok: false, reason: "invalid_cursor" };
        }
        const keyParam = push(anchor.sort_key);
        const idParam = push(anchor.id);
        const op = input.cursor.sort === "title-asc" ? ">" : "<";
        where.push(
          `(${TITLE_SORT_EXPR}, resources.id) ${op} (${keyParam} COLLATE "C", ${idParam}::uuid)`,
        );
      }
    }

    const limitParam = push(fetchLimit);
    const orderBy = SORT_ORDER_BY[sort];
    const res = await tx.query<RawResourceRow>(
      `SELECT ${SUMMARY}
       ${fromClause}
       WHERE ${where.join("\n         AND ")}
       ORDER BY ${orderBy}
       LIMIT ${limitParam}`,
      params,
    );

    const hasMore = res.rows.length > input.limit;
    const pageRows = hasMore ? res.rows.slice(0, input.limit) : res.rows;
    const fallbackNow = new Date();
    const items = pageRows.map((row) => mapRow(row, row.server_now ?? fallbackNow));
    const last = hasMore ? items[items.length - 1] : undefined;

    let nextCursor: string | null = null;
    if (last) {
      if (input.fingerprint) {
        if (sort === "newest" || sort === "oldest") {
          nextCursor = encodeResourceCursor({
            sort,
            fingerprint: input.fingerprint,
            createdAt: last.createdAt,
            id: last.id,
          });
        } else if (sort === "updated") {
          nextCursor = encodeResourceCursor({
            sort,
            fingerprint: input.fingerprint,
            updatedAt: last.updatedAt,
            id: last.id,
          });
        } else {
          nextCursor = encodeResourceCursor({
            sort,
            fingerprint: input.fingerprint,
            id: last.id,
          });
        }
      } else {
        nextCursor = encodeResourceCursor({ createdAt: last.createdAt, id: last.id });
      }
    }

    return { ok: true, items, nextCursor };
  });
}

export { computeSearchContextFingerprint };

export interface UpdateResourceInput extends OrganisationInput {
  expectedVersion: number;
  originalUrl?: string;
  normalisedUrl?: string;
  userTitle?: string | null;
  userDescription?: string | null;
  isFavourite?: boolean;
  status?: ResourceLifecycleStatus;
  progressStatus?: ResourceProgressStatus;
  allowAutoEnqueue?: boolean;
  userMaxPendingJobs?: number;
  globalMaxPendingJobs?: number;
}

export type UpdateResourceResult =
  | { ok: true; resource: ResourceRecord }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "version_conflict" }
  | { ok: false; reason: "duplicate"; existingResourceId?: string };

/**
 * Updates supported user-authored fields on an owned resource with optimistic
 * concurrency control (`expectedVersion`).
 *
 * - Acquires `app.users WHERE id = $1 FOR UPDATE` first (canonical lock order
 *   matching `createResource`, `deleteResource`, and Stage 03 account deletion)
 *   so same-user resource mutations and account deletion serialize cleanly
 *   without lock-order inversion. Never acquires any credential lock afterwards.
 * - Returns `not_found` for nonexistent or other users' resources (never leaking existence).
 * - Returns `version_conflict` when the owned resource exists with a different version.
 * - Leaves `version` and `updated_at` untouched for true no-op updates (e.g. repeated
 *   archive/restore with the current version).
 * - Uses a savepoint around `UPDATE` to map ONLY unique-index `23505` collisions on
 *   `uq_resources_user_normalised_url` to `duplicate` without aborting the transaction.
 */
export async function updateResource(
  pool: Pool,
  userId: string,
  resourceId: string,
  input: UpdateResourceInput,
): Promise<UpdateResourceResult> {
  return withUserTransaction(pool, userId, async (tx) => {
    if (!(await lockOwner(tx, userId))) {
      return { ok: false, reason: "not_found" };
    }

    const nowRes = await tx.query<{ now_ts: Date }>(
      `SELECT date_trunc('milliseconds', now()) AS now_ts`,
    );
    const nowUtc = nowRes.rows[0]!.now_ts;

    const lockRes = await tx.query<RawResourceRow>(
      `SELECT ${DETAIL}
       FROM app.resources
       ${ACTIVE_REMINDER_JOIN_SQL}
       WHERE resources.id = $1 AND resources.user_id = $2
       FOR UPDATE OF resources`,
      [resourceId, userId],
    );
    const current = lockRes.rows[0];
    if (!current) {
      return { ok: false, reason: "not_found" };
    }
    if (current.version !== input.expectedVersion) {
      return { ok: false, reason: "version_conflict" };
    }

    const nextOriginalUrl = input.originalUrl ?? current.original_url;
    const nextNormalisedUrl = input.normalisedUrl ?? current.normalised_url;
    const nextTitle = input.userTitle !== undefined ? input.userTitle : current.user_title;
    const nextDescription =
      input.userDescription !== undefined ? input.userDescription : current.user_description;
    const nextFavourite =
      input.isFavourite !== undefined ? input.isFavourite : current.is_favourite;
    const nextStatus: ResourceLifecycleStatus =
      input.status !== undefined ? input.status : current.status;
    const nextProgressStatus: ResourceProgressStatus =
      input.progressStatus !== undefined ? input.progressStatus : current.progress_status;

    await checkReferences(tx, userId, input);
    const category = input.categoryId === undefined ? current.category_id : input.categoryId;
    const tags = input.tagIds ? [...input.tagIds].sort() : current.tag_ids!;
    const note = input.note === undefined ? current.note! : input.note;
    const tagsChanged = tags.join() !== current.tag_ids!.join();
    const changed =
      tagsChanged ||
      note !== current.note ||
      category !== current.category_id ||
      nextOriginalUrl !== current.original_url ||
      nextNormalisedUrl !== current.normalised_url ||
      nextTitle !== current.user_title ||
      nextDescription !== current.user_description ||
      nextFavourite !== current.is_favourite ||
      nextStatus !== current.status ||
      nextProgressStatus !== current.progress_status;

    if (!changed) {
      return { ok: true, resource: mapRow(current, nowUtc) };
    }

    await tx.query("SAVEPOINT sp_resource_update");
    try {
      const updateRes = await tx.query<RawResourceRow>(
        `UPDATE app.resources
         SET original_url = $3, category_id=$10,
             normalised_url = $4,
             user_title = $5,
             user_description = $6,
             is_favourite = $7,
             status = $8,
             archived_at = CASE
               WHEN $8 = 'archived' THEN COALESCE(archived_at, date_trunc('milliseconds', now()))
               ELSE NULL
             END,
             progress_status = $11,
             reviewed_at = CASE
               WHEN $11 = 'reviewed' THEN COALESCE(reviewed_at, date_trunc('milliseconds', statement_timestamp()))
               WHEN $11 = 'completed' THEN COALESCE(reviewed_at, date_trunc('milliseconds', statement_timestamp()))
               ELSE NULL
             END,
             completed_at = CASE
               WHEN $11 = 'completed' THEN COALESCE(completed_at, date_trunc('milliseconds', statement_timestamp()))
               ELSE NULL
             END,
             version = version + 1,
             updated_at = statement_timestamp()
         WHERE id = $1 AND user_id = $2 AND version = $9
         RETURNING ${RESOURCE_COLUMNS}`,
        [
          resourceId,
          userId,
          nextOriginalUrl,
          nextNormalisedUrl,
          nextTitle,
          nextDescription,
          nextFavourite,
          nextStatus,
          input.expectedVersion,
          category,
          nextProgressStatus,
        ],
      );

      const updated = updateRes.rows[0];
      if (!updated) {
        return { ok: false, reason: "version_conflict" };
      }

      // Stage 11 atomic lifecycle-to-reminder invariants (canonical lock order: user -> resource -> reminder):
      // - Archiving cancels any active reminder (restoring never resurrects it).
      // - Marking completed completes any active reminder (unreviewing never resurrects it).
      // - Marking reviewed preserves future reminders.
      // - Updating URL preserves manually scheduled reminders untouched.
      let reminderCleared = false;
      if (nextStatus === "archived" && current.status !== "archived") {
        const cancelled = await cancelActiveReminderForResourceTx(tx, userId, resourceId);
        if (cancelled > 0) reminderCleared = true;
      } else if (nextProgressStatus === "completed" && current.progress_status !== "completed") {
        const completed = await completeActiveReminderForResourceTx(tx, userId, resourceId);
        if (completed > 0) reminderCleared = true;
      }
      await writeChildren(
        tx,
        userId,
        resourceId,
        tagsChanged ? tags : undefined,
        note !== current.note ? note : undefined,
      );
      const urlChanged = nextNormalisedUrl !== current.normalised_url;
      let nextExtFields: Partial<RawResourceRow> = {};
      if (urlChanged) {
        const sched = await scheduleResourceExtractionTx(tx, {
          userId,
          resourceId,
          normalisedUrl: nextNormalisedUrl,
          allowQueryParams: false,
          resetExisting: true,
          ...(input.allowAutoEnqueue !== undefined
            ? { allowAutoEnqueue: input.allowAutoEnqueue }
            : {}),
          ...(input.userMaxPendingJobs !== undefined
            ? { userMaxPendingJobs: input.userMaxPendingJobs }
            : {}),
          ...(input.globalMaxPendingJobs !== undefined
            ? { globalMaxPendingJobs: input.globalMaxPendingJobs }
            : {}),
        });
        const now = new Date();
        nextExtFields = {
          ext_status: sched.status === "queued" ? "queued" : "not_requested",
          ext_error_code:
            sched.status === "not_requested" ||
            sched.status === "quota_exceeded" ||
            sched.status === "queue_full"
              ? sched.errorCode
              : null,
          ext_source_host:
            sched.status === "queued" ||
            sched.status === "not_requested" ||
            sched.status === "quota_exceeded" ||
            sched.status === "queue_full"
              ? sched.sourceHost
              : null,
          ext_source_had_query:
            sched.status === "queued" ||
            sched.status === "not_requested" ||
            sched.status === "quota_exceeded" ||
            sched.status === "queue_full"
              ? sched.sourceHadQuery
              : false,
          ext_title: null,
          ext_description: null,
          ext_site_name: null,
          ext_language: null,
          ext_readable_text: null,
          ext_word_count: null,
          ext_http_status: null,
          ext_extracted_at: null,
          ext_started_at: null,
          ext_requested_at: sched.status === "queued" ? now : null,
          ext_updated_at: now,
        };
      }
      await tx.query("RELEASE SAVEPOINT sp_resource_update");
      return {
        ok: true,
        resource: mapRow(
          {
            ...current,
            ...updated,
            ...(reminderCleared
              ? {
                  rem_id: null,
                  rem_due_at: null,
                  rem_scheduled_timezone: null,
                  rem_status: null,
                  rem_version: null,
                }
              : {}),
            tag_ids: tags,
            note,
            has_note: note !== null,
            ...nextExtFields,
          },
          nowUtc,
        ),
      };
    } catch (err) {
      await tx.query("ROLLBACK TO SAVEPOINT sp_resource_update");
      const pgErr = err as { code?: string; constraint?: string };
      if (pgErr.code === "23505" && pgErr.constraint === "uq_resources_user_normalised_url") {
        const dup = await tx.query<{ id: string }>(
          `SELECT id FROM app.resources
           WHERE user_id = $1 AND normalised_url = $2 AND id <> $3
           LIMIT 1`,
          [userId, nextNormalisedUrl, resourceId],
        );
        const existingId = dup.rows[0]?.id;
        return existingId
          ? { ok: false, reason: "duplicate", existingResourceId: existingId }
          : { ok: false, reason: "duplicate" };
      }
      throw err;
    }
  });
}

/**
 * Permanently deletes an owned resource inside an RLS-enforced transaction.
 * Acquires `app.users WHERE id = $1 FOR UPDATE` first (canonical lock order
 * matching `createResource`, `updateResource`, and Stage 03 account deletion).
 * Returns `true` if a row was deleted, `false` if nonexistent or owned by another user.
 */
export async function deleteResource(
  pool: Pool,
  userId: string,
  resourceId: string,
): Promise<boolean> {
  return withUserTransaction(pool, userId, async (tx) => {
    if (!(await lockOwner(tx, userId))) {
      return false;
    }

    const res = await tx.query(`DELETE FROM app.resources WHERE id = $1 AND user_id = $2`, [
      resourceId,
      userId,
    ]);
    return (res.rowCount ?? 0) > 0;
  });
}
