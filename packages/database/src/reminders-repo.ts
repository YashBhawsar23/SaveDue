import { randomUUID } from "node:crypto";
import {
  computeSnoozePreset,
  isReminderOverdue,
  resolveLocalDateTimeToUtc,
  validateReminderBounds,
  type AmbiguousTimeCandidate,
  type ReminderDisambiguation,
  type ReminderSnoozeMode,
  type ReminderSource,
  type ReminderStatus,
  type ReminderView,
} from "@saved-resources/shared/reminders";
import { isValidIanaTimezone } from "@saved-resources/shared/auth-validation";
import type { Pool } from "pg";
import { encodeReminderCursor, type DecodedReminderCursor } from "./cursor.js";
import { lockOwner } from "./organisation-repo.js";
import { withUserTransaction, type TransactionClient } from "./transactions.js";

export interface ReminderRecord {
  id: string;
  userId: string;
  resourceId: string;
  dueAt: Date;
  scheduledTimezone: string;
  status: ReminderStatus;
  version: number;
  source: ReminderSource;
  sourceEnrichmentId: string | null;
  sourceExtractionGeneration: number | null;
  sourceDeadlineIndex: number | null;
  sourceDeadlineDecision: "accepted" | "corrected" | null;
  sourceDeadlineDateIso: string | null;
  sourceDeadlineLabel: string | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  isOverdue: boolean;
}

export interface ReminderListRecord extends ReminderRecord {
  resource: {
    id: string;
    title: string | null;
    extractedTitle: string | null;
    originalUrl: string;
    normalisedUrl: string;
    status: "active" | "archived";
    progressStatus: "unreviewed" | "reviewed" | "completed";
    isFavourite: boolean;
    categoryId: string | null;
    version: number;
  };
}

interface RawReminderRow {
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
}

interface RawReminderListRow extends RawReminderRow {
  res_id: string;
  res_title: string | null;
  res_extracted_title: string | null;
  res_original_url: string;
  res_normalised_url: string;
  res_status: "active" | "archived";
  res_progress_status: "unreviewed" | "reviewed" | "completed";
  res_is_favourite: boolean;
  res_category_id: string | null;
  res_version: number;
}

const REMINDER_COLUMNS = `
  id,
  user_id,
  resource_id,
  due_at,
  scheduled_timezone,
  status,
  version,
  source,
  source_enrichment_id,
  source_extraction_generation,
  source_deadline_index,
  source_deadline_decision,
  source_deadline_date_iso,
  source_deadline_label,
  completed_at,
  cancelled_at,
  created_at,
  updated_at
`;

export function mapReminderRow(row: RawReminderRow, nowUtc: Date): ReminderRecord {
  return {
    id: row.id,
    userId: row.user_id,
    resourceId: row.resource_id,
    dueAt: row.due_at,
    scheduledTimezone: row.scheduled_timezone,
    status: row.status,
    version: row.version,
    source: row.source,
    sourceEnrichmentId: row.source_enrichment_id,
    sourceExtractionGeneration: row.source_extraction_generation,
    sourceDeadlineIndex: row.source_deadline_index,
    sourceDeadlineDecision: row.source_deadline_decision,
    sourceDeadlineDateIso: row.source_deadline_date_iso,
    sourceDeadlineLabel: row.source_deadline_label,
    completedAt: row.completed_at,
    cancelledAt: row.cancelled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isOverdue: isReminderOverdue(row.status, row.due_at, nowUtc),
  };
}

export interface ScheduleInput {
  localDate: string;
  localTime: string;
  expectedTimezone?: string | undefined;
  disambiguation?: ReminderDisambiguation | undefined;
  expectedOffsetMinutes?: number | undefined;
}

export interface AiDeadlineProvenance {
  enrichmentId: string;
  extractionGeneration: number;
  deadlineIndex: number;
  expectedDecision: "accepted" | "corrected";
  expectedDateIso: string | null;
}

export type ReminderMutationError =
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "resource_archived" }
  | { ok: false; reason: "already_exists"; existingReminderId: string }
  | { ok: false; reason: "already_terminal"; status: "completed" | "cancelled" }
  | { ok: false; reason: "version_conflict" }
  | { ok: false; reason: "timezone_changed"; accountTimezone: string }
  | {
      ok: false;
      reason: "invalid_schedule";
      code: string;
      message: string;
      candidates?: AmbiguousTimeCandidate[];
    }
  | { ok: false; reason: "stale_ai_deadline"; message: string }
  | { ok: false; reason: "invalid_ai_provenance"; message: string };

export type ReminderMutationResult =
  { ok: true; reminder: ReminderRecord; accountTimezone: string } | ReminderMutationError;

async function readAuthoritativeNowTx(tx: TransactionClient): Promise<Date> {
  // Always read wall-clock `clock_timestamp()` (never transaction-start `now()`)
  // so scheduling bounds and relative snoozes remain accurate even after waiting on row locks.
  const res = await tx.query<{ now_ts: Date }>(
    `SELECT date_trunc('milliseconds', clock_timestamp()) AS now_ts`,
  );
  return res.rows[0]!.now_ts;
}

async function readAccountTimezoneTx(tx: TransactionClient, userId: string): Promise<string> {
  const res = await tx.query<{ timezone: string }>(
    `SELECT timezone FROM app.user_preferences WHERE user_id = $1`,
    [userId],
  );
  const tz = res.rows[0]?.timezone ?? "UTC";
  return isValidIanaTimezone(tz) ? tz : "UTC";
}

function resolveScheduleOrError(
  input: ScheduleInput,
  accountTimezone: string,
  nowUtc: Date,
): { ok: true; dueAt: Date } | ReminderMutationError {
  if (input.expectedTimezone !== undefined && input.expectedTimezone !== accountTimezone) {
    return { ok: false, reason: "timezone_changed", accountTimezone };
  }

  const resolved = resolveLocalDateTimeToUtc(input.localDate, input.localTime, accountTimezone, {
    disambiguation: input.disambiguation,
    expectedOffsetMinutes: input.expectedOffsetMinutes,
  });

  if (!resolved.ok) {
    return {
      ok: false,
      reason: "invalid_schedule",
      code: resolved.reason.toUpperCase(),
      message: resolved.message,
      ...(resolved.candidates ? { candidates: resolved.candidates } : {}),
    };
  }

  const bounds = validateReminderBounds(resolved.utc, nowUtc);
  if (!bounds.valid) {
    return {
      ok: false,
      reason: "invalid_schedule",
      code: bounds.reason === "in_past" ? "REMINDER_IN_PAST" : "REMINDER_TOO_FAR",
      message: bounds.message,
    };
  }

  return { ok: true, dueAt: resolved.utc };
}

interface ValidatedAiSnapshot {
  enrichmentId: string;
  extractionGeneration: number;
  deadlineIndex: number;
  decision: "accepted" | "corrected";
  confirmedDateIso: string | null;
  label: string | null;
}

async function verifyAiDeadlineProvenanceTx(
  tx: TransactionClient,
  userId: string,
  resourceId: string,
  provenance: AiDeadlineProvenance,
): Promise<{ ok: true; snapshot: ValidatedAiSnapshot } | ReminderMutationError> {
  const extRes = await tx.query<{ generation: number }>(
    `SELECT generation
     FROM app.resource_extractions
     WHERE user_id = $1 AND resource_id = $2`,
    [userId, resourceId],
  );
  const ext = extRes.rows[0];
  if (!ext || ext.generation !== provenance.extractionGeneration) {
    return {
      ok: false,
      reason: "stale_ai_deadline",
      message:
        "The extracted page changed since you opened this deadline suggestion. Please review the latest suggestions.",
    };
  }

  const enrRes = await tx.query<{
    enrichment_id: string;
    source_extraction_generation: number;
    enrichment_status: string;
    deadline_candidates: unknown;
    suggestion_reviews: unknown;
  }>(
    `SELECT enrichment_id, source_extraction_generation, enrichment_status, deadline_candidates, suggestion_reviews
     FROM app.resource_enrichments
     WHERE user_id = $1 AND resource_id = $2`,
    [userId, resourceId],
  );
  const enr = enrRes.rows[0];
  if (
    !enr ||
    enr.enrichment_id !== provenance.enrichmentId ||
    enr.source_extraction_generation !== provenance.extractionGeneration ||
    enr.enrichment_status !== "completed"
  ) {
    return {
      ok: false,
      reason: "stale_ai_deadline",
      message:
        "These AI deadline suggestions are no longer current. Please review the updated suggestions before scheduling.",
    };
  }

  const candidates = Array.isArray(enr.deadline_candidates) ? enr.deadline_candidates : [];
  const candidate = candidates[provenance.deadlineIndex] as
    { label?: unknown; dateIso?: unknown } | undefined;
  if (!candidate || typeof candidate !== "object") {
    return {
      ok: false,
      reason: "invalid_ai_provenance",
      message: "The referenced AI deadline suggestion no longer exists.",
    };
  }

  const reviewsObj =
    enr.suggestion_reviews &&
    typeof enr.suggestion_reviews === "object" &&
    !Array.isArray(enr.suggestion_reviews)
      ? (enr.suggestion_reviews as { deadlines?: Record<string, unknown> })
      : null;
  const deadlineReview = reviewsObj?.deadlines?.[String(provenance.deadlineIndex)] as
    { decision?: unknown; correctedDateIso?: unknown } | undefined;

  if (
    !deadlineReview ||
    typeof deadlineReview !== "object" ||
    (deadlineReview.decision !== "accepted" && deadlineReview.decision !== "corrected")
  ) {
    return {
      ok: false,
      reason: "invalid_ai_provenance",
      message:
        "Only explicitly confirmed or corrected AI deadline suggestions can be used to prefill a reminder.",
    };
  }

  if (deadlineReview.decision !== provenance.expectedDecision) {
    return {
      ok: false,
      reason: "stale_ai_deadline",
      message:
        "This deadline review decision changed while the editor was open. Please review and try again.",
    };
  }

  // Never fall back to the original AI date when the owner explicitly cleared it on correction.
  const authoritativeDateIso =
    deadlineReview.decision === "corrected"
      ? typeof deadlineReview.correctedDateIso === "string"
        ? deadlineReview.correctedDateIso
        : null
      : typeof candidate.dateIso === "string"
        ? candidate.dateIso
        : null;

  if (authoritativeDateIso !== provenance.expectedDateIso) {
    return {
      ok: false,
      reason: "stale_ai_deadline",
      message:
        "The confirmed deadline date changed while the editor was open. Please review and confirm again.",
    };
  }

  const label =
    typeof candidate.label === "string" && candidate.label.trim().length > 0
      ? candidate.label.trim().slice(0, 120)
      : null;

  return {
    ok: true,
    snapshot: {
      enrichmentId: enr.enrichment_id,
      extractionGeneration: enr.source_extraction_generation,
      deadlineIndex: provenance.deadlineIndex,
      decision: deadlineReview.decision,
      confirmedDateIso: authoritativeDateIso,
      label,
    },
  };
}

/**
 * Creates a manual reminder inside an already-locked `createResource` transaction.
 * Caller MUST already hold the `app.users` row lock and own the newly inserted resource.
 */
export async function createReminderForNewResourceTx(
  tx: TransactionClient,
  userId: string,
  resourceId: string,
  schedule: ScheduleInput,
): Promise<ReminderMutationResult> {
  const nowUtc = await readAuthoritativeNowTx(tx);
  const accountTimezone = await readAccountTimezoneTx(tx, userId);
  const resolved = resolveScheduleOrError(schedule, accountTimezone, nowUtc);
  if (!resolved.ok) return resolved;

  const id = randomUUID();
  const insertRes = await tx.query<RawReminderRow>(
    `INSERT INTO app.reminders (
       id, user_id, resource_id, due_at, scheduled_timezone, status, version, source,
       created_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, 'scheduled', 1, 'manual', $6, $6)
     RETURNING ${REMINDER_COLUMNS}`,
    [id, userId, resourceId, resolved.dueAt.toISOString(), accountTimezone, nowUtc.toISOString()],
  );
  return {
    ok: true,
    reminder: mapReminderRow(insertRes.rows[0]!, nowUtc),
    accountTimezone,
  };
}

/**
 * Cancels any active (`scheduled`) reminder for a single resource inside an already-locked
 * transaction (used when archiving a resource).
 */
export async function cancelActiveReminderForResourceTx(
  tx: TransactionClient,
  userId: string,
  resourceId: string,
): Promise<number> {
  const res = await tx.query(
    `UPDATE app.reminders
     SET status = 'cancelled',
         cancelled_at = date_trunc('milliseconds', statement_timestamp()),
         version = version + 1,
         updated_at = date_trunc('milliseconds', statement_timestamp())
     WHERE user_id = $1 AND resource_id = $2 AND status = 'scheduled'`,
    [userId, resourceId],
  );
  return res.rowCount ?? 0;
}

/**
 * Cancels active reminders across multiple resources inside an already-locked bulk transaction.
 */
export async function cancelActiveRemindersForResourcesTx(
  tx: TransactionClient,
  userId: string,
  resourceIds: readonly string[],
): Promise<number> {
  if (resourceIds.length === 0) return 0;
  const res = await tx.query(
    `UPDATE app.reminders
     SET status = 'cancelled',
         cancelled_at = date_trunc('milliseconds', statement_timestamp()),
         version = version + 1,
         updated_at = date_trunc('milliseconds', statement_timestamp())
     WHERE user_id = $1 AND resource_id = ANY($2::uuid[]) AND status = 'scheduled'`,
    [userId, resourceIds],
  );
  return res.rowCount ?? 0;
}

/**
 * Completes any active (`scheduled`) reminder for a single resource inside an already-locked
 * transaction (used when marking a resource as completed).
 */
export async function completeActiveReminderForResourceTx(
  tx: TransactionClient,
  userId: string,
  resourceId: string,
): Promise<number> {
  const res = await tx.query(
    `UPDATE app.reminders
     SET status = 'completed',
         completed_at = date_trunc('milliseconds', statement_timestamp()),
         version = version + 1,
         updated_at = date_trunc('milliseconds', statement_timestamp())
     WHERE user_id = $1 AND resource_id = $2 AND status = 'scheduled'`,
    [userId, resourceId],
  );
  return res.rowCount ?? 0;
}

/**
 * Retrieves the currently active (`scheduled`) reminder for an owned resource, or `null`.
 * Returns `null` for `resourceExists = false` when the resource does not exist or belongs
 * to another user (non-disclosing 404).
 */
export async function getActiveReminderForResource(
  pool: Pool,
  userId: string,
  resourceId: string,
): Promise<
  | { found: false }
  | { found: true; reminder: ReminderRecord | null; accountTimezone: string; serverTime: Date }
> {
  return withUserTransaction(pool, userId, async (tx) => {
    const resCheck = await tx.query<{ id: string }>(
      `SELECT id FROM app.resources WHERE user_id = $1 AND id = $2`,
      [userId, resourceId],
    );
    if ((resCheck.rowCount ?? 0) === 0) return { found: false };

    const nowUtc = await readAuthoritativeNowTx(tx);
    const accountTimezone = await readAccountTimezoneTx(tx, userId);
    const remRes = await tx.query<RawReminderRow>(
      `SELECT ${REMINDER_COLUMNS}
       FROM app.reminders
       WHERE user_id = $1 AND resource_id = $2 AND status = 'scheduled'
       LIMIT 1`,
      [userId, resourceId],
    );
    const row = remRes.rows[0];
    return {
      found: true,
      reminder: row ? mapReminderRow(row, nowUtc) : null,
      accountTimezone,
      serverTime: nowUtc,
    };
  });
}

/**
 * Atomically schedules a new active one-time revisit reminder for an existing owned resource.
 * Canonical lock order: `app.users` -> `app.resources` -> `app.reminders`.
 * Enforces unique active reminder via DB partial unique index (`uq_reminders_resource_active`).
 */
export async function createReminderForResource(
  pool: Pool,
  userId: string,
  resourceId: string,
  input: ScheduleInput & { aiProvenance?: AiDeadlineProvenance | undefined },
): Promise<ReminderMutationResult> {
  return withUserTransaction(pool, userId, async (tx) => {
    if (!(await lockOwner(tx, userId))) {
      return { ok: false, reason: "not_found" };
    }

    const resLock = await tx.query<{ id: string; status: "active" | "archived" }>(
      `SELECT id, status FROM app.resources WHERE user_id = $1 AND id = $2 FOR UPDATE`,
      [userId, resourceId],
    );
    const resource = resLock.rows[0];
    if (!resource) {
      return { ok: false, reason: "not_found" };
    }
    if (resource.status === "archived") {
      return { ok: false, reason: "resource_archived" };
    }

    const existingActive = await tx.query<{ id: string }>(
      `SELECT id FROM app.reminders
       WHERE user_id = $1 AND resource_id = $2 AND status = 'scheduled'
       LIMIT 1`,
      [userId, resourceId],
    );
    if (existingActive.rows[0]) {
      return {
        ok: false,
        reason: "already_exists",
        existingReminderId: existingActive.rows[0].id,
      };
    }

    const nowUtc = await readAuthoritativeNowTx(tx);
    const accountTimezone = await readAccountTimezoneTx(tx, userId);
    const resolved = resolveScheduleOrError(input, accountTimezone, nowUtc);
    if (!resolved.ok) return resolved;

    let aiSnapshot: ValidatedAiSnapshot | null = null;
    if (input.aiProvenance) {
      const check = await verifyAiDeadlineProvenanceTx(tx, userId, resourceId, input.aiProvenance);
      if (!check.ok) return check;
      aiSnapshot = check.snapshot;
    }

    // Re-read authoritative clock immediately before insert (covers AI provenance check time too).
    const commitNowUtc = await readAuthoritativeNowTx(tx);
    const commitBounds = validateReminderBounds(resolved.dueAt, commitNowUtc);
    if (!commitBounds.valid) {
      return {
        ok: false,
        reason: "invalid_schedule",
        code: commitBounds.reason === "in_past" ? "REMINDER_IN_PAST" : "REMINDER_TOO_FAR",
        message: commitBounds.message,
      };
    }

    const id = randomUUID();
    await tx.query("SAVEPOINT sp_reminder_insert");
    try {
      const insertRes = await tx.query<RawReminderRow>(
        `INSERT INTO app.reminders (
           id, user_id, resource_id, due_at, scheduled_timezone, status, version, source,
           source_enrichment_id, source_extraction_generation, source_deadline_index,
           source_deadline_decision, source_deadline_date_iso, source_deadline_label,
           created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, 'scheduled', 1, $6, $7, $8, $9, $10, $11, $12, $13, $13)
         RETURNING ${REMINDER_COLUMNS}`,
        [
          id,
          userId,
          resourceId,
          resolved.dueAt.toISOString(),
          accountTimezone,
          aiSnapshot ? "ai_deadline" : "manual",
          aiSnapshot?.enrichmentId ?? null,
          aiSnapshot?.extractionGeneration ?? null,
          aiSnapshot?.deadlineIndex ?? null,
          aiSnapshot?.decision ?? null,
          aiSnapshot?.confirmedDateIso ?? null,
          aiSnapshot?.label ?? null,
          commitNowUtc.toISOString(),
        ],
      );
      await tx.query("RELEASE SAVEPOINT sp_reminder_insert");
      return {
        ok: true,
        reminder: mapReminderRow(insertRes.rows[0]!, commitNowUtc),
        accountTimezone,
      };
    } catch (err) {
      await tx.query("ROLLBACK TO SAVEPOINT sp_reminder_insert");
      const pgErr = err as { code?: string; constraint?: string };
      if (pgErr.code === "23505" && pgErr.constraint === "uq_reminders_resource_active") {
        const dup = await tx.query<{ id: string }>(
          `SELECT id FROM app.reminders
           WHERE user_id = $1 AND resource_id = $2 AND status = 'scheduled'
           LIMIT 1`,
          [userId, resourceId],
        );
        return {
          ok: false,
          reason: "already_exists",
          existingReminderId: dup.rows[0]?.id ?? "",
        };
      }
      throw err;
    }
  });
}

async function lockActiveReminderForMutationTx(
  tx: TransactionClient,
  userId: string,
  resourceId: string,
  reminderId: string,
  expectedVersion: number,
): Promise<{ ok: true; current: RawReminderRow } | ReminderMutationError> {
  if (!(await lockOwner(tx, userId))) {
    return { ok: false, reason: "not_found" };
  }
  const resLock = await tx.query<{ id: string; status: "active" | "archived" }>(
    `SELECT id, status FROM app.resources WHERE user_id = $1 AND id = $2 FOR UPDATE`,
    [userId, resourceId],
  );
  if (!resLock.rows[0]) {
    return { ok: false, reason: "not_found" };
  }
  const remLock = await tx.query<RawReminderRow>(
    `SELECT ${REMINDER_COLUMNS}
     FROM app.reminders
     WHERE id = $1 AND user_id = $2 AND resource_id = $3
     FOR UPDATE`,
    [reminderId, userId, resourceId],
  );
  const current = remLock.rows[0];
  if (!current) {
    return { ok: false, reason: "not_found" };
  }
  if (current.status !== "scheduled") {
    return { ok: false, reason: "already_terminal", status: current.status };
  }
  if (current.version !== expectedVersion) {
    return { ok: false, reason: "version_conflict" };
  }
  return { ok: true, current };
}

/**
 * Reschedules an existing active reminder in-place using optimistic concurrency.
 */
export async function rescheduleReminder(
  pool: Pool,
  userId: string,
  resourceId: string,
  input: ScheduleInput & { reminderId: string; expectedVersion: number },
): Promise<ReminderMutationResult> {
  return withUserTransaction(pool, userId, async (tx) => {
    const locked = await lockActiveReminderForMutationTx(
      tx,
      userId,
      resourceId,
      input.reminderId,
      input.expectedVersion,
    );
    if (!locked.ok) return locked;

    const nowUtc = await readAuthoritativeNowTx(tx);
    const accountTimezone = await readAccountTimezoneTx(tx, userId);
    const resolved = resolveScheduleOrError(input, accountTimezone, nowUtc);
    if (!resolved.ok) return resolved;

    const updateRes = await tx.query<RawReminderRow>(
      `UPDATE app.reminders
       SET due_at = $4,
           scheduled_timezone = $5,
           version = version + 1,
           updated_at = $6
       WHERE id = $1 AND user_id = $2 AND resource_id = $3 AND version = $7 AND status = 'scheduled'
       RETURNING ${REMINDER_COLUMNS}`,
      [
        input.reminderId,
        userId,
        resourceId,
        resolved.dueAt.toISOString(),
        accountTimezone,
        nowUtc.toISOString(),
        input.expectedVersion,
      ],
    );
    const updated = updateRes.rows[0];
    if (!updated) return { ok: false, reason: "version_conflict" };
    return { ok: true, reminder: mapReminderRow(updated, nowUtc), accountTimezone };
  });
}

/**
 * Snoozes an existing active reminder (`15m`, `1h`, `tomorrow`, or `custom`) in-place
 * using optimistic concurrency. Never creates duplicate reminder rows.
 */
export async function snoozeReminder(
  pool: Pool,
  userId: string,
  resourceId: string,
  input: {
    reminderId: string;
    expectedVersion: number;
    mode: ReminderSnoozeMode;
    localDate?: string | undefined;
    localTime?: string | undefined;
    expectedTimezone?: string | undefined;
    disambiguation?: ReminderDisambiguation | undefined;
    expectedOffsetMinutes?: number | undefined;
  },
): Promise<ReminderMutationResult> {
  return withUserTransaction(pool, userId, async (tx) => {
    const locked = await lockActiveReminderForMutationTx(
      tx,
      userId,
      resourceId,
      input.reminderId,
      input.expectedVersion,
    );
    if (!locked.ok) return locked;

    const nowUtc = await readAuthoritativeNowTx(tx);
    const accountTimezone = await readAccountTimezoneTx(tx, userId);

    if (
      (input.mode === "tomorrow" || input.mode === "custom") &&
      (input.expectedTimezone === undefined || input.expectedTimezone !== accountTimezone)
    ) {
      return { ok: false, reason: "timezone_changed", accountTimezone };
    }

    let nextDueAt: Date;
    let nextScheduledTimezone = accountTimezone;
    if (input.mode === "custom") {
      const resolved = resolveScheduleOrError(
        {
          localDate: input.localDate!,
          localTime: input.localTime!,
          expectedTimezone: input.expectedTimezone,
          disambiguation: input.disambiguation,
          expectedOffsetMinutes: input.expectedOffsetMinutes,
        },
        accountTimezone,
        nowUtc,
      );
      if (!resolved.ok) return resolved;
      nextDueAt = resolved.dueAt;
    } else if (input.mode === "15m" || input.mode === "1h") {
      // Relative duration snoozes are strictly timezone-independent and preserve existing provenance.
      const preset = computeSnoozePreset(input.mode, nowUtc, locked.current.scheduled_timezone);
      if (!preset.ok) {
        return {
          ok: false,
          reason: "invalid_schedule",
          code: preset.reason.toUpperCase(),
          message: preset.message,
        };
      }
      const bounds = validateReminderBounds(preset.utc, nowUtc);
      if (!bounds.valid) {
        return {
          ok: false,
          reason: "invalid_schedule",
          code: bounds.reason === "in_past" ? "REMINDER_IN_PAST" : "REMINDER_TOO_FAR",
          message: bounds.message,
        };
      }
      nextDueAt = preset.utc;
      nextScheduledTimezone = locked.current.scheduled_timezone;
    } else {
      const preset = computeSnoozePreset(input.mode, nowUtc, accountTimezone, {
        disambiguation: input.disambiguation,
        expectedOffsetMinutes: input.expectedOffsetMinutes,
      });
      if (!preset.ok) {
        return {
          ok: false,
          reason: "invalid_schedule",
          code: preset.reason.toUpperCase(),
          message: preset.message,
          ...(preset.candidates ? { candidates: preset.candidates } : {}),
        };
      }
      const bounds = validateReminderBounds(preset.utc, nowUtc);
      if (!bounds.valid) {
        return {
          ok: false,
          reason: "invalid_schedule",
          code: bounds.reason === "in_past" ? "REMINDER_IN_PAST" : "REMINDER_TOO_FAR",
          message: bounds.message,
        };
      }
      nextDueAt = preset.utc;
    }

    const updateRes = await tx.query<RawReminderRow>(
      `UPDATE app.reminders
       SET due_at = $4,
           scheduled_timezone = $5,
           version = version + 1,
           updated_at = $6
       WHERE id = $1 AND user_id = $2 AND resource_id = $3 AND version = $7 AND status = 'scheduled'
       RETURNING ${REMINDER_COLUMNS}`,
      [
        input.reminderId,
        userId,
        resourceId,
        nextDueAt.toISOString(),
        nextScheduledTimezone,
        nowUtc.toISOString(),
        input.expectedVersion,
      ],
    );
    const updated = updateRes.rows[0];
    if (!updated) return { ok: false, reason: "version_conflict" };
    return { ok: true, reminder: mapReminderRow(updated, nowUtc), accountTimezone };
  });
}

/**
 * Transitions an active reminder to a terminal status (`completed` or `cancelled`).
 */
export async function transitionReminderTerminal(
  pool: Pool,
  userId: string,
  resourceId: string,
  input: { reminderId: string; expectedVersion: number; targetStatus: "completed" | "cancelled" },
): Promise<ReminderMutationResult> {
  return withUserTransaction(pool, userId, async (tx) => {
    const locked = await lockActiveReminderForMutationTx(
      tx,
      userId,
      resourceId,
      input.reminderId,
      input.expectedVersion,
    );
    if (!locked.ok) return locked;

    const nowUtc = await readAuthoritativeNowTx(tx);
    const accountTimezone = await readAccountTimezoneTx(tx, userId);

    const updateRes = await tx.query<RawReminderRow>(
      input.targetStatus === "completed"
        ? `UPDATE app.reminders
           SET status = 'completed',
               completed_at = $4,
               version = version + 1,
               updated_at = $4
           WHERE id = $1 AND user_id = $2 AND resource_id = $3 AND version = $5 AND status = 'scheduled'
           RETURNING ${REMINDER_COLUMNS}`
        : `UPDATE app.reminders
           SET status = 'cancelled',
               cancelled_at = $4,
               version = version + 1,
               updated_at = $4
           WHERE id = $1 AND user_id = $2 AND resource_id = $3 AND version = $5 AND status = 'scheduled'
           RETURNING ${REMINDER_COLUMNS}`,
      [input.reminderId, userId, resourceId, nowUtc.toISOString(), input.expectedVersion],
    );
    const updated = updateRes.rows[0];
    if (!updated) return { ok: false, reason: "version_conflict" };
    return { ok: true, reminder: mapReminderRow(updated, nowUtc), accountTimezone };
  });
}

/**
 * Lists owner-scoped `upcoming` (`due_at > now`) or `overdue` (`due_at <= now`)
 * scheduled reminders joined with safe resource summaries in a single indexed query.
 */
export async function listReminders(
  pool: Pool,
  userId: string,
  input: {
    view: ReminderView;
    limit: number;
    cursor?: DecodedReminderCursor | undefined;
  },
): Promise<{
  items: ReminderListRecord[];
  nextCursor: string | null;
  accountTimezone: string;
  serverTime: Date;
}> {
  const fetchLimit = input.limit + 1;
  return withUserTransaction(pool, userId, async (tx) => {
    const nowUtc = await readAuthoritativeNowTx(tx);
    const accountTimezone = await readAccountTimezoneTx(tx, userId);

    const params: unknown[] = [userId, nowUtc.toISOString()];
    const where: string[] = [
      "rm.user_id = $1",
      "rm.status = 'scheduled'",
      input.view === "upcoming"
        ? "rm.due_at > $2::timestamptz(3)"
        : "rm.due_at <= $2::timestamptz(3)",
    ];

    if (input.cursor) {
      params.push(input.cursor.dueAt.toISOString(), input.cursor.id);
      where.push(
        `(rm.due_at, rm.id) > ($${params.length - 1}::timestamptz(3), $${params.length}::uuid)`,
      );
    }

    params.push(fetchLimit);
    const res = await tx.query<RawReminderListRow>(
      `SELECT
         rm.id, rm.user_id, rm.resource_id, rm.due_at, rm.scheduled_timezone,
         rm.status, rm.version, rm.source, rm.source_enrichment_id,
         rm.source_extraction_generation, rm.source_deadline_index,
         rm.source_deadline_decision, rm.source_deadline_date_iso,
         rm.source_deadline_label, rm.completed_at, rm.cancelled_at,
         rm.created_at, rm.updated_at,
         res.id AS res_id, res.user_title AS res_title,
         e.extracted_title AS res_extracted_title,
         res.original_url AS res_original_url, res.normalised_url AS res_normalised_url,
         res.status AS res_status, res.progress_status AS res_progress_status,
         res.is_favourite AS res_is_favourite, res.category_id AS res_category_id,
         res.version AS res_version
       FROM app.reminders rm
       JOIN app.resources res
         ON res.user_id = rm.user_id AND res.id = rm.resource_id
       LEFT JOIN app.resource_extractions e
         ON e.user_id = res.user_id AND e.resource_id = res.id
       WHERE ${where.join("\n         AND ")}
       ORDER BY rm.due_at ASC, rm.id ASC
       LIMIT $${params.length}`,
      params,
    );

    const hasMore = res.rows.length > input.limit;
    const pageRows = hasMore ? res.rows.slice(0, input.limit) : res.rows;
    const items: ReminderListRecord[] = pageRows.map((row) => ({
      ...mapReminderRow(row, nowUtc),
      resource: {
        id: row.res_id,
        title: row.res_title,
        extractedTitle: row.res_extracted_title ?? null,
        originalUrl: row.res_original_url,
        normalisedUrl: row.res_normalised_url,
        status: row.res_status,
        progressStatus: row.res_progress_status,
        isFavourite: row.res_is_favourite,
        categoryId: row.res_category_id,
        version: row.res_version,
      },
    }));

    const last = hasMore ? items[items.length - 1] : undefined;
    const nextCursor = last
      ? encodeReminderCursor({ view: input.view, dueAt: last.dueAt, id: last.id })
      : null;

    return { items, nextCursor, accountTimezone, serverTime: nowUtc };
  });
}
