import type {
  DashboardResponseDto,
  EnrichmentStatus,
  ExtractionStatus,
  NotificationKind,
  ResourceProgressStatus,
} from "@saved-resources/shared";
import {
  DASHBOARD_PREVIEW_LIMIT,
  NOTIFICATION_LIMITS,
  resolveResourceDisplayTitle,
  truncateTitleCodePoints,
} from "@saved-resources/shared";
import type { Pool } from "pg";
import {
  EFFECTIVE_ENRICHMENT_ERROR_FROM_JOIN_SQL,
  EFFECTIVE_ENRICHMENT_STATUS_FROM_JOIN_SQL,
} from "./enrichments-repo.js";
import {
  EFFECTIVE_EXTRACTION_ERROR_FROM_JOIN_SQL,
  EFFECTIVE_EXTRACTION_STATUS_FROM_JOIN_SQL,
} from "./extractions-repo.js";
import { withUserTransaction } from "./transactions.js";

export interface DashboardReadOptions {
  serverAiAvailable: boolean;
}

interface RawSummaryRow {
  server_time: Date;
  account_timezone: string;
  user_ai_enabled: boolean;
  active_resources: number;
  archived_resources: number;
  unreviewed_resources: number;
  reviewed_resources: number;
  completed_resources: number;
  favourites: number;
  upcoming_reminders: number;
  overdue_reminders: number;
  processing_active: number;
  unread_notifications: number;
  extraction_waiting: number;
  extraction_completed: number;
  extraction_failed_or_limited: number;
  enrichment_waiting: number;
  enrichment_completed: number;
  enrichment_failed: number;
  enrichment_quota_limited: number;
  enrichment_disabled: number;
  pending_auto_enrichment: number;
  manual_resources: number;
}

interface RawResourcePreviewRow {
  section: "recent" | "favourites" | "inbox";
  id: string;
  original_url: string;
  normalised_url: string;
  user_title: string | null;
  extracted_title: string | null;
  category_id: string | null;
  category_name: string | null;
  is_favourite: boolean;
  status: "active" | "archived";
  progress_status: ResourceProgressStatus;
  version: number;
  created_at: Date;
  updated_at: Date;
  extraction_status: ExtractionStatus;
  enrichment_status: EnrichmentStatus;
  rem_id: string | null;
  rem_due_at: Date | null;
  rem_scheduled_timezone: string | null;
  rem_is_overdue: boolean | null;
  rem_version: number | null;
}

interface RawProcessingRow {
  id: string;
  original_url: string;
  normalised_url: string;
  user_title: string | null;
  extracted_title: string | null;
  category_name: string | null;
  extraction_status: ExtractionStatus;
  extraction_error_code: string | null;
  enrichment_status: EnrichmentStatus;
  enrichment_error_code: string | null;
  auto_enrichment_pending: boolean;
  updated_at: Date;
}

interface RawReminderPreviewRow {
  section: "overdue" | "upcoming";
  id: string;
  resource_id: string;
  due_at: Date;
  scheduled_timezone: string;
  is_overdue: boolean;
  version: number;
  source: "manual" | "ai_deadline";
  res_id: string;
  res_title: string | null;
  res_extracted_title: string | null;
  res_original_url: string;
  res_normalised_url: string;
  res_category_name: string | null;
  res_progress_status: ResourceProgressStatus;
  res_is_favourite: boolean;
  res_version: number;
}

interface RawNotificationPreviewRow {
  id: string;
  resource_id: string;
  reminder_id: string;
  kind: NotificationKind;
  title: string;
  due_at: Date;
  scheduled_timezone: string;
  resource_status: "active" | "archived";
  read_at: Date | null;
  created_at: Date;
  res_user_title: string | null;
  res_extracted_title: string | null;
  res_normalised_url: string;
}

function mapResourcePreview(row: RawResourcePreviewRow) {
  return {
    id: row.id,
    originalUrl: row.original_url,
    normalisedUrl: row.normalised_url,
    title: row.user_title,
    extractedTitle: row.extracted_title ?? null,
    categoryId: row.category_id,
    categoryName: row.category_name,
    isFavourite: row.is_favourite,
    status: row.status,
    progressStatus: row.progress_status,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    extractionStatus: row.extraction_status,
    enrichmentStatus: row.enrichment_status,
    activeReminder:
      row.rem_id &&
      row.rem_due_at &&
      row.rem_scheduled_timezone &&
      row.rem_is_overdue !== null &&
      row.rem_version !== null
        ? {
            id: row.rem_id,
            dueAt: row.rem_due_at.toISOString(),
            scheduledTimezone: row.rem_scheduled_timezone,
            isOverdue: row.rem_is_overdue,
            version: row.rem_version,
          }
        : null,
  };
}

/**
 * Loads the complete owner-scoped dashboard snapshot in strictly 5 bounded
 * read-only SQL queries inside a single REPEATABLE READ READ ONLY user
 * transaction (zero N+1 queries, zero row locks, zero writes, zero job
 * enqueues, zero private note / extracted body / raw AI payload / token exposure).
 *
 * Reuses the single authoritative effective-status and effective-error SQL
 * expressions from `extractions-repo` and `enrichments-repo` so dashboard
 * counters, previews, and processing rows always agree with the library and
 * resource detail APIs across queued, running, lease-expired, cancelled,
 * dead-lettered, succeeded-without-result, missing-job, and completed states.
 */
export async function getDashboardSnapshot(
  pool: Pool,
  userId: string,
  options: DashboardReadOptions,
): Promise<DashboardResponseDto> {
  const limit = DASHBOARD_PREVIEW_LIMIT;

  return withUserTransaction(
    pool,
    userId,
    async (tx) => {
      // Query 1: Authoritative server time, preferences, summary counts, and reconciled processing counts.
      const summaryRes = await tx.query<RawSummaryRow>(
        `WITH clock AS (
           SELECT date_trunc('milliseconds', clock_timestamp()) AS now_ts
         ),
         prefs AS (
           SELECT p.timezone, p.ai_enrichment_enabled
           FROM app.user_preferences p
           WHERE p.user_id = $1
         ),
         eff AS (
           SELECT
             r.status,
             r.progress_status,
             r.is_favourite,
             (${EFFECTIVE_EXTRACTION_STATUS_FROM_JOIN_SQL}) AS extraction_status,
             (${EFFECTIVE_ENRICHMENT_STATUS_FROM_JOIN_SQL}) AS enrichment_status,
             (
               r.status = 'active'
               AND e.resource_id IS NOT NULL
               AND e.auto_enrichment_pending = true
               AND e.generation IS NOT NULL
             ) AS raw_pending_auto,
             e.generation AS ext_generation,
             en.source_extraction_generation AS enr_source_ext_gen
           FROM app.resources r
           LEFT JOIN app.resource_extractions e
             ON e.user_id = r.user_id AND e.resource_id = r.id
           LEFT JOIN app.background_jobs j
             ON j.user_id = e.user_id AND j.id = e.active_job_id
           LEFT JOIN app.resource_enrichments en
             ON en.user_id = r.user_id AND en.resource_id = r.id
           LEFT JOIN app.background_jobs ej
             ON ej.user_id = en.user_id AND ej.id = en.active_job_id
           WHERE r.user_id = $1
         ),
         res_agg AS (
           SELECT
             COUNT(*) FILTER (WHERE eff.status = 'active')::int AS active_resources,
             COUNT(*) FILTER (WHERE eff.status = 'archived')::int AS archived_resources,
             COUNT(*) FILTER (WHERE eff.status = 'active' AND eff.progress_status = 'unreviewed')::int AS unreviewed_resources,
             COUNT(*) FILTER (WHERE eff.status = 'active' AND eff.progress_status = 'reviewed')::int AS reviewed_resources,
             COUNT(*) FILTER (WHERE eff.status = 'active' AND eff.progress_status = 'completed')::int AS completed_resources,
             COUNT(*) FILTER (WHERE eff.status = 'active' AND eff.is_favourite = true)::int AS favourites,
             COUNT(*) FILTER (
               WHERE eff.status = 'active'
                 AND (
                   eff.extraction_status IN ('queued', 'processing')
                   OR eff.enrichment_status IN ('queued', 'processing')
                 )
             )::int AS processing_active,
             COUNT(*) FILTER (
               WHERE eff.status = 'active'
                 AND eff.extraction_status IN ('queued', 'processing')
             )::int AS extraction_waiting,
             COUNT(*) FILTER (
               WHERE eff.status = 'active'
                 AND eff.extraction_status = 'extracted'
             )::int AS extraction_completed,
             COUNT(*) FILTER (
               WHERE eff.status = 'active'
                 AND eff.extraction_status IN ('failed', 'limited')
             )::int AS extraction_failed_or_limited,
             COUNT(*) FILTER (
               WHERE eff.status = 'active'
                 AND eff.enrichment_status IN ('queued', 'processing')
             )::int AS enrichment_waiting,
             COUNT(*) FILTER (
               WHERE eff.status = 'active'
                 AND eff.enrichment_status = 'completed'
             )::int AS enrichment_completed,
             COUNT(*) FILTER (
               WHERE eff.status = 'active'
                 AND eff.enrichment_status = 'failed'
             )::int AS enrichment_failed,
             COUNT(*) FILTER (
               WHERE eff.status = 'active'
                 AND eff.enrichment_status = 'quota_limited'
             )::int AS enrichment_quota_limited,
             COUNT(*) FILTER (
               WHERE eff.status = 'active'
                 AND eff.enrichment_status = 'disabled'
             )::int AS enrichment_disabled,
             COUNT(*) FILTER (
               WHERE eff.status = 'active'
                 AND eff.raw_pending_auto = true
                 AND eff.extraction_status IN ('extracted', 'limited')
                 AND $2::boolean = true
                 AND COALESCE(p.ai_enrichment_enabled, false) = true
                 AND COALESCE(
                   eff.enr_source_ext_gen = eff.ext_generation
                     AND eff.enrichment_status IN ('queued', 'processing', 'completed'),
                   false
                 ) = false
             )::int AS pending_auto_enrichment,
             COUNT(*) FILTER (
               WHERE eff.status = 'active'
                 AND eff.extraction_status = 'not_requested'
                 AND eff.enrichment_status IN ('not_requested', 'disabled')
             )::int AS manual_resources
           FROM eff
           LEFT JOIN prefs p ON true
         ),
         rem_agg AS (
           SELECT
             COUNT(*) FILTER (WHERE rm.due_at > c.now_ts)::int AS upcoming_reminders,
             COUNT(*) FILTER (WHERE rm.due_at <= c.now_ts)::int AS overdue_reminders
           FROM app.reminders rm
           JOIN app.resources r
             ON r.user_id = rm.user_id AND r.id = rm.resource_id
           CROSS JOIN clock c
           WHERE rm.user_id = $1
             AND rm.status = 'scheduled'
             AND r.status = 'active'
         ),
         notif_agg AS (
           SELECT COUNT(*)::int AS unread_notifications
           FROM app.notifications n
           WHERE n.user_id = $1 AND n.read_at IS NULL
         )
         SELECT
           c.now_ts AS server_time,
           COALESCE((SELECT timezone FROM prefs), 'UTC') AS account_timezone,
           COALESCE((SELECT ai_enrichment_enabled FROM prefs), false) AS user_ai_enabled,
           ra.active_resources,
           ra.archived_resources,
           ra.unreviewed_resources,
           ra.reviewed_resources,
           ra.completed_resources,
           ra.favourites,
           ma.upcoming_reminders,
           ma.overdue_reminders,
           ra.processing_active,
           na.unread_notifications,
           ra.extraction_waiting,
           ra.extraction_completed,
           ra.extraction_failed_or_limited,
           ra.enrichment_waiting,
           ra.enrichment_completed,
           ra.enrichment_failed,
           ra.enrichment_quota_limited,
           ra.enrichment_disabled,
           ra.pending_auto_enrichment,
           ra.manual_resources
         FROM clock c
         CROSS JOIN res_agg ra
         CROSS JOIN rem_agg ma
         CROSS JOIN notif_agg na`,
        [userId, options.serverAiAvailable],
      );

      const summary = summaryRes.rows[0]!;
      const serverTimeIso = summary.server_time.toISOString();

      // Query 2: Bounded resource previews for recent, favourites, and inbox with reconciled effective statuses.
      const resourceRes = await tx.query<RawResourcePreviewRow>(
        `(
           SELECT
             'recent'::text AS section,
             r.id, r.original_url, r.normalised_url, r.user_title,
             e.extracted_title,
             r.category_id, cat.name AS category_name,
             r.is_favourite, r.status, r.progress_status, r.version,
             r.created_at, r.updated_at,
             (${EFFECTIVE_EXTRACTION_STATUS_FROM_JOIN_SQL}) AS extraction_status,
             (${EFFECTIVE_ENRICHMENT_STATUS_FROM_JOIN_SQL}) AS enrichment_status,
             rm.id AS rem_id, rm.due_at AS rem_due_at,
             rm.scheduled_timezone AS rem_scheduled_timezone,
             CASE WHEN rm.id IS NOT NULL THEN (rm.due_at <= $2::timestamptz(3)) ELSE NULL END AS rem_is_overdue,
             rm.version AS rem_version
           FROM app.resources r
           LEFT JOIN app.categories cat
             ON cat.user_id = r.user_id AND cat.id = r.category_id
           LEFT JOIN app.resource_extractions e
             ON e.user_id = r.user_id AND e.resource_id = r.id
           LEFT JOIN app.background_jobs j
             ON j.user_id = e.user_id AND j.id = e.active_job_id
           LEFT JOIN app.resource_enrichments en
             ON en.user_id = r.user_id AND en.resource_id = r.id
           LEFT JOIN app.background_jobs ej
             ON ej.user_id = en.user_id AND ej.id = en.active_job_id
           LEFT JOIN app.reminders rm
             ON rm.user_id = r.user_id AND rm.resource_id = r.id AND rm.status = 'scheduled'
           WHERE r.user_id = $1 AND r.status = 'active'
           ORDER BY r.created_at DESC, r.id DESC
           LIMIT $3
         )
         UNION ALL
         (
           SELECT
             'favourites'::text AS section,
             r.id, r.original_url, r.normalised_url, r.user_title,
             e.extracted_title,
             r.category_id, cat.name AS category_name,
             r.is_favourite, r.status, r.progress_status, r.version,
             r.created_at, r.updated_at,
             (${EFFECTIVE_EXTRACTION_STATUS_FROM_JOIN_SQL}) AS extraction_status,
             (${EFFECTIVE_ENRICHMENT_STATUS_FROM_JOIN_SQL}) AS enrichment_status,
             rm.id AS rem_id, rm.due_at AS rem_due_at,
             rm.scheduled_timezone AS rem_scheduled_timezone,
             CASE WHEN rm.id IS NOT NULL THEN (rm.due_at <= $2::timestamptz(3)) ELSE NULL END AS rem_is_overdue,
             rm.version AS rem_version
           FROM app.resources r
           LEFT JOIN app.categories cat
             ON cat.user_id = r.user_id AND cat.id = r.category_id
           LEFT JOIN app.resource_extractions e
             ON e.user_id = r.user_id AND e.resource_id = r.id
           LEFT JOIN app.background_jobs j
             ON j.user_id = e.user_id AND j.id = e.active_job_id
           LEFT JOIN app.resource_enrichments en
             ON en.user_id = r.user_id AND en.resource_id = r.id
           LEFT JOIN app.background_jobs ej
             ON ej.user_id = en.user_id AND ej.id = en.active_job_id
           LEFT JOIN app.reminders rm
             ON rm.user_id = r.user_id AND rm.resource_id = r.id AND rm.status = 'scheduled'
           WHERE r.user_id = $1 AND r.status = 'active' AND r.is_favourite = true
           ORDER BY r.created_at DESC, r.id DESC
           LIMIT $3
         )
         UNION ALL
         (
           SELECT
             'inbox'::text AS section,
             r.id, r.original_url, r.normalised_url, r.user_title,
             e.extracted_title,
             r.category_id, cat.name AS category_name,
             r.is_favourite, r.status, r.progress_status, r.version,
             r.created_at, r.updated_at,
             (${EFFECTIVE_EXTRACTION_STATUS_FROM_JOIN_SQL}) AS extraction_status,
             (${EFFECTIVE_ENRICHMENT_STATUS_FROM_JOIN_SQL}) AS enrichment_status,
             rm.id AS rem_id, rm.due_at AS rem_due_at,
             rm.scheduled_timezone AS rem_scheduled_timezone,
             CASE WHEN rm.id IS NOT NULL THEN (rm.due_at <= $2::timestamptz(3)) ELSE NULL END AS rem_is_overdue,
             rm.version AS rem_version
           FROM app.resources r
           LEFT JOIN app.categories cat
             ON cat.user_id = r.user_id AND cat.id = r.category_id
           LEFT JOIN app.resource_extractions e
             ON e.user_id = r.user_id AND e.resource_id = r.id
           LEFT JOIN app.background_jobs j
             ON j.user_id = e.user_id AND j.id = e.active_job_id
           LEFT JOIN app.resource_enrichments en
             ON en.user_id = r.user_id AND en.resource_id = r.id
           LEFT JOIN app.background_jobs ej
             ON ej.user_id = en.user_id AND ej.id = en.active_job_id
           LEFT JOIN app.reminders rm
             ON rm.user_id = r.user_id AND rm.resource_id = r.id AND rm.status = 'scheduled'
           WHERE r.user_id = $1 AND r.status = 'active' AND r.progress_status = 'unreviewed'
           ORDER BY r.created_at DESC, r.id DESC
           LIMIT $3
         )`,
        [userId, serverTimeIso, limit],
      );

      // Query 3: Bounded processing attention previews using reconciled effective statuses/errors
      // and honest pending auto-enrichment reconciliation (never mislabelled as queued).
      const processingRes = await tx.query<RawProcessingRow>(
        `WITH eff AS (
           SELECT
             r.id,
             r.user_id,
             r.status,
             r.original_url,
             r.normalised_url,
             r.user_title,
             e.extracted_title,
             cat.name AS category_name,
             (${EFFECTIVE_EXTRACTION_STATUS_FROM_JOIN_SQL}) AS extraction_status,
             (${EFFECTIVE_EXTRACTION_ERROR_FROM_JOIN_SQL}) AS extraction_error_code,
             (${EFFECTIVE_ENRICHMENT_STATUS_FROM_JOIN_SQL}) AS enrichment_status,
             (${EFFECTIVE_ENRICHMENT_ERROR_FROM_JOIN_SQL}) AS enrichment_error_code,
             e.resource_id AS ext_resource_id,
             e.auto_enrichment_pending AS ext_auto_pending,
             e.generation AS ext_generation,
             en.source_extraction_generation AS enr_source_ext_gen,
             GREATEST(
               COALESCE(e.updated_at, r.updated_at),
               COALESCE(en.updated_at, r.updated_at)
             ) AS updated_at
           FROM app.resources r
           LEFT JOIN app.categories cat
             ON cat.user_id = r.user_id AND cat.id = r.category_id
           LEFT JOIN app.resource_extractions e
             ON e.user_id = r.user_id AND e.resource_id = r.id
           LEFT JOIN app.background_jobs j
             ON j.user_id = e.user_id AND j.id = e.active_job_id
           LEFT JOIN app.resource_enrichments en
             ON en.user_id = r.user_id AND en.resource_id = r.id
           LEFT JOIN app.background_jobs ej
             ON ej.user_id = en.user_id AND ej.id = en.active_job_id
           WHERE r.user_id = $1 AND r.status = 'active'
         ),
         prefs AS (
           SELECT p.ai_enrichment_enabled
           FROM app.user_preferences p
           WHERE p.user_id = $1
         ),
         annotated AS (
           SELECT
             eff.*,
             (
               eff.ext_resource_id IS NOT NULL
               AND eff.ext_auto_pending = true
               AND eff.extraction_status IN ('extracted', 'limited')
               AND $3::boolean = true
               AND COALESCE(p.ai_enrichment_enabled, false) = true
               AND COALESCE(
                 eff.enr_source_ext_gen = eff.ext_generation
                   AND eff.enrichment_status IN ('queued', 'processing', 'completed'),
                 false
               ) = false
             ) AS auto_enrichment_pending
           FROM eff
           LEFT JOIN prefs p ON true
         )
         SELECT
           id,
           original_url,
           normalised_url,
           user_title,
           category_name,
           extraction_status,
           extraction_error_code,
           enrichment_status,
           enrichment_error_code,
           auto_enrichment_pending,
           updated_at
         FROM annotated
         WHERE extraction_status IN ('queued', 'processing', 'failed', 'limited')
           OR enrichment_status IN ('queued', 'processing', 'failed', 'quota_limited')
           OR auto_enrichment_pending = true
         ORDER BY
           CASE
             WHEN extraction_status = 'processing' OR enrichment_status = 'processing' THEN 0
             WHEN extraction_status = 'queued' OR enrichment_status = 'queued' THEN 1
             WHEN auto_enrichment_pending = true THEN 2
             WHEN extraction_status = 'limited' OR enrichment_status = 'quota_limited' THEN 3
             ELSE 4
           END ASC,
           updated_at DESC,
           id DESC
         LIMIT $2`,
        [userId, limit, options.serverAiAvailable],
      );

      // Query 4: Bounded overdue and upcoming reminder previews (exact Stage 11 boundary & sort order).
      const reminderRes = await tx.query<RawReminderPreviewRow>(
        `(
           SELECT
             'overdue'::text AS section,
             rm.id, rm.resource_id, rm.due_at, rm.scheduled_timezone,
             true AS is_overdue, rm.version, rm.source,
             r.id AS res_id, r.user_title AS res_title,
             e.extracted_title AS res_extracted_title,
             r.original_url AS res_original_url, r.normalised_url AS res_normalised_url,
             cat.name AS res_category_name, r.progress_status AS res_progress_status,
             r.is_favourite AS res_is_favourite, r.version AS res_version
           FROM app.reminders rm
           JOIN app.resources r
             ON r.user_id = rm.user_id AND r.id = rm.resource_id
           LEFT JOIN app.resource_extractions e
             ON e.user_id = r.user_id AND e.resource_id = r.id
           LEFT JOIN app.categories cat
             ON cat.user_id = r.user_id AND cat.id = r.category_id
           WHERE rm.user_id = $1
             AND rm.status = 'scheduled'
             AND r.status = 'active'
             AND rm.due_at <= $2::timestamptz(3)
           ORDER BY rm.due_at ASC, rm.id ASC
           LIMIT $3
         )
         UNION ALL
         (
           SELECT
             'upcoming'::text AS section,
             rm.id, rm.resource_id, rm.due_at, rm.scheduled_timezone,
             false AS is_overdue, rm.version, rm.source,
             r.id AS res_id, r.user_title AS res_title,
             e.extracted_title AS res_extracted_title,
             r.original_url AS res_original_url, r.normalised_url AS res_normalised_url,
             cat.name AS res_category_name, r.progress_status AS res_progress_status,
             r.is_favourite AS res_is_favourite, r.version AS res_version
           FROM app.reminders rm
           JOIN app.resources r
             ON r.user_id = rm.user_id AND r.id = rm.resource_id
           LEFT JOIN app.resource_extractions e
             ON e.user_id = r.user_id AND e.resource_id = r.id
           LEFT JOIN app.categories cat
             ON cat.user_id = r.user_id AND cat.id = r.category_id
           WHERE rm.user_id = $1
             AND rm.status = 'scheduled'
             AND r.status = 'active'
             AND rm.due_at > $2::timestamptz(3)
           ORDER BY rm.due_at ASC, rm.id ASC
           LIMIT $3
         )`,
        [userId, serverTimeIso, limit],
      );

      // Query 5: Bounded notification preview (unread first, then most recent).
      // Split into two index-backed UNION ALL branches so PostgreSQL avoids sorting
      // all owned notifications for `(n.read_at IS NOT NULL) ASC`.
      const notifRes = await tx.query<RawNotificationPreviewRow>(
        `SELECT
           id,
           resource_id,
           reminder_id,
           kind,
           title,
           due_at,
           scheduled_timezone,
           resource_status,
           read_at,
           created_at,
           res_user_title,
           res_extracted_title,
           res_normalised_url
         FROM (
           (SELECT
              n.id,
              n.resource_id,
              n.reminder_id,
              n.kind,
              n.title,
              n.due_at,
              n.scheduled_timezone,
              r.status AS resource_status,
              n.read_at,
              n.created_at,
              r.user_title AS res_user_title,
              e.extracted_title AS res_extracted_title,
              r.normalised_url AS res_normalised_url,
              0 AS read_rank
            FROM app.notifications n
            JOIN app.resources r
              ON r.user_id = n.user_id AND r.id = n.resource_id
            LEFT JOIN app.resource_extractions e
              ON e.user_id = r.user_id AND e.resource_id = r.id
            WHERE n.user_id = $1 AND n.read_at IS NULL
            ORDER BY n.created_at DESC, n.id DESC
            LIMIT $2)
           UNION ALL
           (SELECT
              n.id,
              n.resource_id,
              n.reminder_id,
              n.kind,
              n.title,
              n.due_at,
              n.scheduled_timezone,
              r.status AS resource_status,
              n.read_at,
              n.created_at,
              r.user_title AS res_user_title,
              e.extracted_title AS res_extracted_title,
              r.normalised_url AS res_normalised_url,
              1 AS read_rank
            FROM app.notifications n
            JOIN app.resources r
              ON r.user_id = n.user_id AND r.id = n.resource_id
            LEFT JOIN app.resource_extractions e
              ON e.user_id = r.user_id AND e.resource_id = r.id
            WHERE n.user_id = $1 AND n.read_at IS NOT NULL
            ORDER BY n.created_at DESC, n.id DESC
            LIMIT $2)
         ) notif_preview
         ORDER BY read_rank ASC, created_at DESC, id DESC
         LIMIT $2`,
        [userId, limit],
      );

      const recentResources = [];
      const favourites = [];
      const inboxResources = [];
      for (const row of resourceRes.rows) {
        const mapped = mapResourcePreview(row);
        if (row.section === "recent") recentResources.push(mapped);
        else if (row.section === "favourites") favourites.push(mapped);
        else inboxResources.push(mapped);
      }

      const overdueReminders = [];
      const upcomingReminders = [];
      for (const row of reminderRes.rows) {
        const mapped = {
          id: row.id,
          resourceId: row.resource_id,
          dueAt: row.due_at.toISOString(),
          scheduledTimezone: row.scheduled_timezone,
          isOverdue: row.is_overdue,
          version: row.version,
          source: row.source,
          resource: {
            id: row.res_id,
            title: row.res_title,
            extractedTitle: row.res_extracted_title ?? null,
            originalUrl: row.res_original_url,
            normalisedUrl: row.res_normalised_url,
            categoryName: row.res_category_name,
            progressStatus: row.res_progress_status,
            isFavourite: row.res_is_favourite,
            version: row.res_version,
          },
        };
        if (row.section === "overdue") overdueReminders.push(mapped);
        else upcomingReminders.push(mapped);
      }

      return {
        serverTime: serverTimeIso,
        accountTimezone: summary.account_timezone,
        previewLimit: limit,
        summary: {
          activeResources: summary.active_resources,
          archivedResources: summary.archived_resources,
          unreviewedResources: summary.unreviewed_resources,
          reviewedResources: summary.reviewed_resources,
          completedResources: summary.completed_resources,
          favourites: summary.favourites,
          upcomingReminders: summary.upcoming_reminders,
          overdueReminders: summary.overdue_reminders,
          processingActive: summary.processing_active,
          unreadNotifications: summary.unread_notifications,
        },
        processing: {
          activeTotal: summary.processing_active,
          extractionWaiting: summary.extraction_waiting,
          extractionCompleted: summary.extraction_completed,
          extractionFailedOrLimited: summary.extraction_failed_or_limited,
          enrichmentWaiting: summary.enrichment_waiting,
          enrichmentCompleted: summary.enrichment_completed,
          enrichmentFailed: summary.enrichment_failed,
          enrichmentQuotaLimited: summary.enrichment_quota_limited,
          enrichmentDisabled: summary.enrichment_disabled,
          pendingAutoEnrichment: summary.pending_auto_enrichment,
          manualResources: summary.manual_resources,
          serverAiAvailable: options.serverAiAvailable,
          userAiEnabled: summary.user_ai_enabled,
          items: processingRes.rows.map((row) => ({
            id: row.id,
            originalUrl: row.original_url,
            normalisedUrl: row.normalised_url,
            title: row.user_title,
            extractedTitle: row.extracted_title ?? null,
            categoryName: row.category_name,
            extractionStatus: row.extraction_status,
            extractionErrorCode: row.extraction_error_code,
            enrichmentStatus: row.enrichment_status,
            enrichmentErrorCode: row.enrichment_error_code,
            autoEnrichmentPending: row.auto_enrichment_pending,
            updatedAt: row.updated_at.toISOString(),
          })),
        },
        recentResources,
        upcomingReminders,
        overdueReminders,
        favourites,
        inboxResources,
        notifications: notifRes.rows.map((row) => ({
          id: row.id,
          resourceId: row.resource_id,
          reminderId: row.reminder_id,
          kind: row.kind,
          title:
            row.title === "Saved link"
              ? truncateTitleCodePoints(
                  resolveResourceDisplayTitle({
                    userTitle: row.res_user_title,
                    extractedTitle: row.res_extracted_title,
                    url: row.res_normalised_url,
                  }).title,
                  NOTIFICATION_LIMITS.MAX_TITLE_LENGTH,
                )
              : row.title,
          dueAt: row.due_at.toISOString(),
          scheduledTimezone: row.scheduled_timezone,
          resourceStatus: row.resource_status,
          readAt: row.read_at ? row.read_at.toISOString() : null,
          createdAt: row.created_at.toISOString(),
        })),
      };
    },
    { isolationLevel: "REPEATABLE READ", readOnly: true },
  );
}
