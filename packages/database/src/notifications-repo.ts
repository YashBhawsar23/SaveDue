import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { NotificationKind, NotificationView } from "@saved-resources/shared/notifications";
import { NOTIFICATION_LIMITS } from "@saved-resources/shared/notifications";
import {
  resolveResourceDisplayTitle,
  truncateTitleCodePoints,
} from "@saved-resources/shared/resource-title";
import type { Pool } from "pg";
import { withDeadlineTransaction } from "./jobs-repo.js";
import { lockOwner } from "./organisation-repo.js";
import { withUserTransaction } from "./transactions.js";

export interface NotificationRecord {
  id: string;
  userId: string;
  resourceId: string;
  reminderId: string;
  kind: NotificationKind;
  title: string;
  dueAt: Date;
  scheduledTimezone: string;
  reminderVersion: number;
  resourceStatus: "active" | "archived";
  readAt: Date | null;
  createdAt: Date;
}

export interface NotificationPreferencesRecord {
  userId: string;
  inAppRemindersEnabled: boolean;
  emailRemindersEnabled: boolean;
  emailVerified: boolean;
  updatedAt: Date;
}

export interface DecodedNotificationCursor {
  createdAtIso: string;
  id: string;
  view: NotificationView;
}

interface RawNotificationRow {
  id: string;
  user_id: string;
  resource_id: string;
  reminder_id: string;
  kind: NotificationKind;
  title: string;
  due_at: Date;
  scheduled_timezone: string;
  reminder_version: number;
  resource_status: "active" | "archived";
  read_at: Date | null;
  created_at: Date;
  res_user_title?: string | null;
  res_extracted_title?: string | null;
  res_normalised_url?: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveNotificationTitle(row: {
  title: string;
  res_user_title?: string | null | undefined;
  res_extracted_title?: string | null | undefined;
  res_normalised_url?: string | null | undefined;
}): string {
  if (row.title !== "Saved link" || !row.res_normalised_url) {
    return row.title;
  }
  const resolved = resolveResourceDisplayTitle({
    userTitle: row.res_user_title,
    extractedTitle: row.res_extracted_title,
    url: row.res_normalised_url,
  });
  return truncateTitleCodePoints(resolved.title, NOTIFICATION_LIMITS.MAX_TITLE_LENGTH);
}

function mapNotificationRow(row: RawNotificationRow): NotificationRecord {
  return {
    id: row.id,
    userId: row.user_id,
    resourceId: row.resource_id,
    reminderId: row.reminder_id,
    kind: row.kind,
    title: resolveNotificationTitle(row),
    dueAt: row.due_at,
    scheduledTimezone: row.scheduled_timezone,
    reminderVersion: row.reminder_version,
    resourceStatus: row.resource_status,
    readAt: row.read_at,
    createdAt: row.created_at,
  };
}

export function hashUnsubscribeToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function encodeNotificationCursor(cursor: DecodedNotificationCursor): string {
  return Buffer.from(
    JSON.stringify({ v: 1, c: cursor.createdAtIso, i: cursor.id, w: cursor.view }),
    "utf8",
  ).toString("base64url");
}

export function decodeNotificationCursor(
  raw: string,
  expectedView: NotificationView,
): DecodedNotificationCursor | null {
  if (!raw || raw.length > 256) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    if (
      parsed.v !== 1 ||
      typeof parsed.c !== "string" ||
      typeof parsed.i !== "string" ||
      parsed.w !== expectedView
    ) {
      return null;
    }
    const ts = Date.parse(parsed.c);
    if (!Number.isFinite(ts) || !UUID_RE.test(parsed.i)) return null;
    return { createdAtIso: new Date(ts).toISOString(), id: parsed.i, view: expectedView };
  } catch {
    return null;
  }
}

export async function listNotifications(
  pool: Pool,
  userId: string,
  input: { view: NotificationView; limit: number; cursor?: DecodedNotificationCursor | undefined },
): Promise<{
  items: NotificationRecord[];
  nextCursor: string | null;
  unreadCount: number;
  serverTime: Date;
}> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(input.limit)));
  return withUserTransaction(pool, userId, async (tx) => {
    const nowRes = await tx.query<{ now_ts: Date }>(
      `SELECT date_trunc('milliseconds', clock_timestamp()) AS now_ts`,
    );
    const serverTime = nowRes.rows[0]!.now_ts;

    const params: unknown[] = [userId];
    const conds: string[] = [`n.user_id = $1`];
    if (input.view === "unread") {
      conds.push(`n.read_at IS NULL`);
    }
    if (input.cursor) {
      params.push(input.cursor.createdAtIso, input.cursor.id);
      conds.push(
        `(n.created_at, n.id) < ($${params.length - 1}::timestamptz(3), $${params.length}::uuid)`,
      );
    }
    params.push(safeLimit + 1);

    const rowsRes = await tx.query<RawNotificationRow>(
      `SELECT
         n.id,
         n.user_id,
         n.resource_id,
         n.reminder_id,
         n.kind,
         n.title,
         n.due_at,
         n.scheduled_timezone,
         n.reminder_version,
         r.status AS resource_status,
         r.user_title AS res_user_title,
         r.normalised_url AS res_normalised_url,
         e.extracted_title AS res_extracted_title,
         n.read_at,
         n.created_at
       FROM app.notifications n
       JOIN app.resources r
         ON r.user_id = n.user_id AND r.id = n.resource_id
       LEFT JOIN app.resource_extractions e
         ON e.user_id = r.user_id AND e.resource_id = r.id
       WHERE ${conds.join(" AND ")}
       ORDER BY n.created_at DESC, n.id DESC
       LIMIT $${params.length}`,
      params,
    );

    const hasMore = rowsRes.rows.length > safeLimit;
    const pageRows = hasMore ? rowsRes.rows.slice(0, safeLimit) : rowsRes.rows;
    const last = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeNotificationCursor({
            createdAtIso: last.created_at.toISOString(),
            id: last.id,
            view: input.view,
          })
        : null;

    const countRes = await tx.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt
       FROM app.notifications
       WHERE user_id = $1 AND read_at IS NULL`,
      [userId],
    );

    return {
      items: pageRows.map(mapNotificationRow),
      nextCursor,
      unreadCount: countRes.rows[0]?.cnt ?? 0,
      serverTime,
    };
  });
}

export async function getUnreadNotificationCount(
  pool: Pool,
  userId: string,
): Promise<{ unreadCount: number; serverTime: Date }> {
  return withUserTransaction(pool, userId, async (tx) => {
    const res = await tx.query<{ cnt: number; now_ts: Date }>(
      `SELECT
         (SELECT count(*)::int FROM app.notifications WHERE user_id = $1 AND read_at IS NULL) AS cnt,
         date_trunc('milliseconds', clock_timestamp()) AS now_ts`,
      [userId],
    );
    return {
      unreadCount: res.rows[0]?.cnt ?? 0,
      serverTime: res.rows[0]!.now_ts,
    };
  });
}

export async function getNotificationById(
  pool: Pool,
  userId: string,
  notificationId: string,
): Promise<
  { found: false } | { found: true; notification: NotificationRecord; unreadCount: number }
> {
  return withUserTransaction(pool, userId, async (tx) => {
    const res = await tx.query<RawNotificationRow>(
      `SELECT
         n.id,
         n.user_id,
         n.resource_id,
         n.reminder_id,
         n.kind,
         n.title,
         n.due_at,
         n.scheduled_timezone,
         n.reminder_version,
         r.status AS resource_status,
         r.user_title AS res_user_title,
         r.normalised_url AS res_normalised_url,
         e.extracted_title AS res_extracted_title,
         n.read_at,
         n.created_at
       FROM app.notifications n
       JOIN app.resources r
         ON r.user_id = n.user_id AND r.id = n.resource_id
       LEFT JOIN app.resource_extractions e
         ON e.user_id = r.user_id AND e.resource_id = r.id
       WHERE n.user_id = $1 AND n.id = $2`,
      [userId, notificationId],
    );
    const row = res.rows[0];
    if (!row) return { found: false };
    const countRes = await tx.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM app.notifications WHERE user_id = $1 AND read_at IS NULL`,
      [userId],
    );
    return {
      found: true,
      notification: mapNotificationRow(row),
      unreadCount: countRes.rows[0]?.cnt ?? 0,
    };
  });
}

/**
 * Idempotently marks a single owned notification as read.
 * Never mutates `app.reminders` or completes its reminder.
 */
export async function markNotificationRead(
  pool: Pool,
  userId: string,
  notificationId: string,
): Promise<
  { found: false } | { found: true; notification: NotificationRecord; unreadCount: number }
> {
  return withUserTransaction(pool, userId, async (tx) => {
    const upd = await tx.query(
      `UPDATE app.notifications
       SET read_at = COALESCE(read_at, date_trunc('milliseconds', clock_timestamp()))
       WHERE user_id = $1 AND id = $2
       RETURNING id`,
      [userId, notificationId],
    );
    if ((upd.rowCount ?? 0) === 0) return { found: false };

    const res = await tx.query<RawNotificationRow>(
      `SELECT
         n.id,
         n.user_id,
         n.resource_id,
         n.reminder_id,
         n.kind,
         n.title,
         n.due_at,
         n.scheduled_timezone,
         n.reminder_version,
         r.status AS resource_status,
         r.user_title AS res_user_title,
         r.normalised_url AS res_normalised_url,
         e.extracted_title AS res_extracted_title,
         n.read_at,
         n.created_at
       FROM app.notifications n
       JOIN app.resources r
         ON r.user_id = n.user_id AND r.id = n.resource_id
       LEFT JOIN app.resource_extractions e
         ON e.user_id = r.user_id AND e.resource_id = r.id
       WHERE n.user_id = $1 AND n.id = $2`,
      [userId, notificationId],
    );
    const countRes = await tx.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM app.notifications WHERE user_id = $1 AND read_at IS NULL`,
      [userId],
    );
    return {
      found: true,
      notification: mapNotificationRow(res.rows[0]!),
      unreadCount: countRes.rows[0]?.cnt ?? 0,
    };
  });
}

/**
 * Marks all unread notifications created at or before `cutoffAt` (or fresh post-lock
 * `clock_timestamp()` when omitted) as read. Notifications arriving concurrently after
 * `cutoffAt` remain unread!
 */
export async function markAllNotificationsRead(
  pool: Pool,
  userId: string,
  cutoffAt?: Date | undefined,
): Promise<{ updatedCount: number; unreadCount: number; cutoffAt: Date }> {
  return withUserTransaction(pool, userId, async (tx) => {
    const nowRes = await tx.query<{ now_ts: Date }>(
      `SELECT date_trunc('milliseconds', clock_timestamp()) AS now_ts`,
    );
    const serverNow = nowRes.rows[0]!.now_ts;
    const effectiveCutoff =
      cutoffAt && cutoffAt.getTime() <= serverNow.getTime() ? cutoffAt : serverNow;

    const upd = await tx.query(
      `UPDATE app.notifications
       SET read_at = $2
       WHERE user_id = $1
         AND read_at IS NULL
         AND created_at <= $3::timestamptz(3)`,
      [userId, serverNow.toISOString(), effectiveCutoff.toISOString()],
    );
    const countRes = await tx.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM app.notifications WHERE user_id = $1 AND read_at IS NULL`,
      [userId],
    );
    return {
      updatedCount: upd.rowCount ?? 0,
      unreadCount: countRes.rows[0]?.cnt ?? 0,
      cutoffAt: effectiveCutoff,
    };
  });
}

export async function getNotificationPreferences(
  pool: Pool,
  userId: string,
): Promise<NotificationPreferencesRecord> {
  return withUserTransaction(pool, userId, async (tx) => {
    await tx.query(
      `INSERT INTO app.user_preferences (user_id, timezone)
       VALUES ($1, 'UTC')
       ON CONFLICT (user_id) DO NOTHING`,
      [userId],
    );
    const res = await tx.query<{
      in_app_reminders_enabled: boolean;
      email_reminders_enabled: boolean;
      email_verified: boolean;
      updated_at: Date;
    }>(
      `SELECT
         p.in_app_reminders_enabled,
         p.email_reminders_enabled,
         u.email_verified,
         p.updated_at
       FROM app.user_preferences p
       JOIN app.users u ON u.id = p.user_id
       WHERE p.user_id = $1`,
      [userId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error("Account notification preferences not found.");
    }
    return {
      userId,
      inAppRemindersEnabled: row.in_app_reminders_enabled,
      emailRemindersEnabled: row.email_reminders_enabled,
      emailVerified: row.email_verified,
      updatedAt: row.updated_at,
    };
  });
}

export async function updateNotificationPreferences(
  pool: Pool,
  userId: string,
  input: {
    inAppRemindersEnabled?: boolean | undefined;
    emailRemindersEnabled?: boolean | undefined;
  },
): Promise<NotificationPreferencesRecord> {
  return withUserTransaction(pool, userId, async (tx) => {
    await lockOwner(tx, userId);
    await tx.query(
      `INSERT INTO app.user_preferences (user_id, timezone)
       VALUES ($1, 'UTC')
       ON CONFLICT (user_id) DO NOTHING`,
      [userId],
    );

    // Check current consent under owner lock so we revoke prior unsubscribe tokens
    // whenever email consent actually transitions (opt-out or renewed opt-in).
    // That prevents old email links from disabling a renewed subscription while
    // keeping repeated clicks before re-opt-in idempotent.
    const currentRes = await tx.query<{ email_reminders_enabled: boolean }>(
      `SELECT email_reminders_enabled FROM app.user_preferences WHERE user_id = $1 FOR UPDATE`,
      [userId],
    );
    const currentEmailEnabled = currentRes.rows[0]?.email_reminders_enabled ?? false;

    const setParts: string[] = [`updated_at = date_trunc('milliseconds', clock_timestamp())`];
    const params: unknown[] = [userId];
    if (input.inAppRemindersEnabled !== undefined) {
      params.push(input.inAppRemindersEnabled);
      setParts.push(`in_app_reminders_enabled = $${params.length}`);
    }
    if (input.emailRemindersEnabled !== undefined) {
      params.push(input.emailRemindersEnabled);
      setParts.push(`email_reminders_enabled = $${params.length}`);
      if (input.emailRemindersEnabled !== currentEmailEnabled) {
        setParts.push(
          `email_unsubscribe_updated_at = date_trunc('milliseconds', clock_timestamp())`,
        );
        await tx.query(`SELECT app.revoke_user_unsubscribe_tokens($1)`, [userId]);
      }
    }

    await tx.query(
      `UPDATE app.user_preferences
       SET ${setParts.join(", ")}
       WHERE user_id = $1`,
      params,
    );

    const res = await tx.query<{
      in_app_reminders_enabled: boolean;
      email_reminders_enabled: boolean;
      email_verified: boolean;
      updated_at: Date;
    }>(
      `SELECT
         p.in_app_reminders_enabled,
         p.email_reminders_enabled,
         u.email_verified,
         p.updated_at
       FROM app.user_preferences p
       JOIN app.users u ON u.id = p.user_id
       WHERE p.user_id = $1`,
      [userId],
    );
    const row = res.rows[0]!;
    return {
      userId,
      inAppRemindersEnabled: row.in_app_reminders_enabled,
      emailRemindersEnabled: row.email_reminders_enabled,
      emailVerified: row.email_verified,
      updatedAt: row.updated_at,
    };
  });
}

/**
 * Read-only unsubscribe token check via SECURITY DEFINER RPC (zero mutation, zero enumeration).
 */
export async function lookupEmailUnsubscribeToken(
  pool: Pool,
  tokenHash: string,
): Promise<"valid" | "expired" | "invalid"> {
  const res = await pool.query<{ status: string }>(
    `SELECT app.lookup_email_unsubscribe_token($1) AS status`,
    [tokenHash],
  );
  const status = res.rows[0]?.status;
  if (status === "valid" || status === "expired") return status;
  return "invalid";
}

/**
 * Explicit POST confirmation for unsubscribing reminder emails (idempotent, zero enumeration).
 */
export async function confirmEmailUnsubscribeToken(
  pool: Pool,
  tokenHash: string,
): Promise<"unsubscribed" | "expired" | "invalid"> {
  const res = await pool.query<{ status: string }>(
    `SELECT app.confirm_email_unsubscribe_token($1) AS status`,
    [tokenHash],
  );
  const status = res.rows[0]?.status;
  if (status === "unsubscribed" || status === "expired") return status;
  return "invalid";
}

// --- Narrow SECURITY DEFINER worker RPC wrappers (used exclusively by worker_role) ---

export interface DiscoverDueRemindersResult {
  discoveredInApp: number;
  discoveredEmail: number;
  reopenedSuppressed: number;
}

export interface NotificationDeadlineOptions {
  /** Absolute monotonic deadline matching `nowMs()`. Preferred inside worker handlers. */
  deadlineMs?: number | undefined;
  /** Relative timeout (ms) when `deadlineMs` is omitted. Never inflated above small values. */
  timeoutMs?: number | undefined;
  nowMs?: (() => number) | undefined;
  signal?: AbortSignal | undefined;
}

function resolveNotificationDeadline(
  options: NotificationDeadlineOptions,
  fallbackMs: number,
): { deadlineMs: number; nowMs: () => number } {
  const nowMs = options.nowMs ?? (() => performance.now());
  if (options.deadlineMs !== undefined) {
    return { deadlineMs: options.deadlineMs, nowMs };
  }
  const bounded = Math.min(30_000, Math.floor(options.timeoutMs ?? fallbackMs));
  return { deadlineMs: nowMs() + bounded, nowMs };
}

export async function discoverDueReminders(
  workerPool: Pool,
  options: NotificationDeadlineOptions & {
    batchSize?: number;
    emailEnabled?: boolean;
    inAppMaxAttempts?: number;
    emailMaxAttempts?: number;
  } = {},
): Promise<DiscoverDueRemindersResult> {
  const { deadlineMs, nowMs } = resolveNotificationDeadline(options, 10_000);
  return withDeadlineTransaction(
    workerPool,
    deadlineMs,
    async (tx) => {
      const res = await tx.query<{
        discovered_in_app: number;
        discovered_email: number;
        reopened_suppressed: number;
      }>(`SELECT * FROM app.discover_due_reminders($1, $2, $3, $4)`, [
        options.batchSize ?? 50,
        options.emailEnabled ?? false,
        options.inAppMaxAttempts ?? 5,
        options.emailMaxAttempts ?? 5,
      ]);
      const row = res.rows[0];
      return {
        discoveredInApp: row?.discovered_in_app ?? 0,
        discoveredEmail: row?.discovered_email ?? 0,
        reopenedSuppressed: row?.reopened_suppressed ?? 0,
      };
    },
    { nowMs, ...(options.signal ? { signal: options.signal } : {}) },
  );
}

export type DeliverInAppResult =
  | { outcome: "accepted"; notificationId: string }
  | { outcome: "already_accepted" }
  | { outcome: "suppressed"; reasonCode: string }
  | { outcome: "not_due"; reasonCode: string }
  | { outcome: "identity_mismatch"; reasonCode: string }
  | { outcome: "lease_lost"; reasonCode: string };

export async function deliverInAppNotification(
  workerPool: Pool,
  fence: { jobId: string; leaseToken: string; workerId: string },
  payload: {
    deliveryId: string;
    reminderId: string;
    reminderVersion: number;
    dueAtEpochMs: number;
  },
  options: NotificationDeadlineOptions = {},
): Promise<DeliverInAppResult> {
  const { deadlineMs, nowMs } = resolveNotificationDeadline(options, 5_000);
  return withDeadlineTransaction(
    workerPool,
    deadlineMs,
    async (tx) => {
      const res = await tx.query<{
        outcome: string;
        reason_code: string | null;
        notification_id: string | null;
      }>(`SELECT * FROM app.deliver_in_app_notification($1, $2, $3, $4, $5, $6, $7)`, [
        fence.jobId,
        fence.leaseToken,
        fence.workerId,
        payload.deliveryId,
        payload.reminderId,
        payload.reminderVersion,
        payload.dueAtEpochMs,
      ]);
      const row = res.rows[0];
      if (!row || row.outcome === "lease_lost") {
        return { outcome: "lease_lost", reasonCode: row?.reason_code ?? "LEASE_LOST" };
      }
      if (row.outcome === "identity_mismatch") {
        return {
          outcome: "identity_mismatch",
          reasonCode: row.reason_code ?? "IDENTITY_MISMATCH",
        };
      }
      if (row.outcome === "accepted" && row.notification_id) {
        return { outcome: "accepted", notificationId: row.notification_id };
      }
      if (row.outcome === "already_accepted") return { outcome: "already_accepted" };
      if (row.outcome === "not_due") {
        return { outcome: "not_due", reasonCode: row.reason_code ?? "NOT_DUE_YET" };
      }
      return { outcome: "suppressed", reasonCode: row.reason_code ?? "SUPPRESSED" };
    },
    { nowMs, ...(options.signal ? { signal: options.signal } : {}) },
  );
}

export type ReserveEmailDeliveryResult =
  | {
      outcome: "reserved";
      fenceToken: string;
      recipientEmail: string;
      dueAt: Date;
      scheduledTimezone: string;
      attemptCount: number;
      maxAttempts: number;
      occurrenceKey: string;
    }
  | { outcome: "already_accepted" }
  | { outcome: "ambiguous_halted"; reasonCode: string }
  | { outcome: "quota_limited"; reasonCode: string; retryAfterMs: number | null }
  | { outcome: "retry_not_due"; reasonCode: string; retryAfterMs: number | null }
  | { outcome: "max_attempts_exhausted"; reasonCode: string }
  | { outcome: "not_due"; reasonCode: string }
  | { outcome: "identity_mismatch"; reasonCode: string }
  | { outcome: "suppressed"; reasonCode: string }
  | { outcome: "lease_lost"; reasonCode: string };

export async function reserveEmailDelivery(
  workerPool: Pool,
  fence: { jobId: string; leaseToken: string; workerId: string },
  payload: {
    deliveryId: string;
    reminderId: string;
    reminderVersion: number;
    dueAtEpochMs: number;
  },
  config: {
    globalHourlyLimit: number;
    globalDailyLimit: number;
    perUserDailyLimit: number;
    providerName: string;
    unsubTokenHash: string;
    unsubTtlDays?: number;
  },
  options: NotificationDeadlineOptions = {},
): Promise<ReserveEmailDeliveryResult> {
  const { deadlineMs, nowMs } = resolveNotificationDeadline(options, 5_000);
  return withDeadlineTransaction(
    workerPool,
    deadlineMs,
    async (tx) => {
      const res = await tx.query<{
        outcome: string;
        reason_code: string | null;
        fence_token: string | null;
        recipient_email: string | null;
        due_at: Date | null;
        scheduled_timezone: string | null;
        attempt_count: number;
        max_attempts: number;
        occurrence_key: string | null;
        retry_after_ms: number | null;
      }>(
        `SELECT * FROM app.reserve_email_delivery($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          fence.jobId,
          fence.leaseToken,
          fence.workerId,
          payload.deliveryId,
          payload.reminderId,
          payload.reminderVersion,
          payload.dueAtEpochMs,
          config.globalHourlyLimit,
          config.globalDailyLimit,
          config.perUserDailyLimit,
          config.providerName,
          config.unsubTokenHash,
          config.unsubTtlDays ?? 90,
        ],
      );
      const row = res.rows[0];
      if (!row || row.outcome === "lease_lost") {
        return { outcome: "lease_lost", reasonCode: row?.reason_code ?? "LEASE_LOST" };
      }
      if (row.outcome === "identity_mismatch") {
        return {
          outcome: "identity_mismatch",
          reasonCode: row.reason_code ?? "IDENTITY_MISMATCH",
        };
      }
      if (
        row.outcome === "reserved" &&
        row.fence_token &&
        row.recipient_email &&
        row.due_at &&
        row.scheduled_timezone &&
        row.occurrence_key
      ) {
        return {
          outcome: "reserved",
          fenceToken: row.fence_token,
          recipientEmail: row.recipient_email,
          dueAt: row.due_at,
          scheduledTimezone: row.scheduled_timezone,
          attemptCount: row.attempt_count,
          maxAttempts: row.max_attempts,
          occurrenceKey: row.occurrence_key,
        };
      }
      if (row.outcome === "already_accepted") return { outcome: "already_accepted" };
      if (row.outcome === "ambiguous_halted") {
        return {
          outcome: "ambiguous_halted",
          reasonCode: row.reason_code ?? "AMBIGUOUS_OUTCOME_HALTED",
        };
      }
      if (row.outcome === "quota_limited") {
        return {
          outcome: "quota_limited",
          reasonCode: row.reason_code ?? "QUOTA_LIMITED",
          retryAfterMs: row.retry_after_ms ?? null,
        };
      }
      if (row.outcome === "retry_not_due") {
        return {
          outcome: "retry_not_due",
          reasonCode: row.reason_code ?? "RETRY_NOT_DUE_YET",
          retryAfterMs: row.retry_after_ms ?? null,
        };
      }
      if (row.outcome === "max_attempts_exhausted") {
        return {
          outcome: "max_attempts_exhausted",
          reasonCode: row.reason_code ?? "MAX_ATTEMPTS_EXHAUSTED",
        };
      }
      if (row.outcome === "not_due") {
        return { outcome: "not_due", reasonCode: row.reason_code ?? "NOT_DUE_YET" };
      }
      return { outcome: "suppressed", reasonCode: row.reason_code ?? "SUPPRESSED" };
    },
    { nowMs, ...(options.signal ? { signal: options.signal } : {}) },
  );
}

export interface ReminderEmailContextRecord {
  resourceId: string;
  userTitle: string | null;
  userDescription: string | null;
  normalisedUrl: string;
  sourceHost: string | null;
  extractedTitle: string | null;
  extractedDescription: string | null;
}

/**
 * Fetches current authorized public/saved display fields for an active, fenced
 * `reminder.send_email` delivery via narrow SECURITY DEFINER RPC, revalidating
 * recipient eligibility (`email_verified`, matching non-empty email, and
 * `email_reminders_enabled = true`).
 * Never returns private notes, raw extracted text, or unaccepted AI suggestions.
 */
export async function getReminderEmailContext(
  workerPool: Pool,
  fence: { jobId: string; leaseToken: string; workerId: string },
  params: { deliveryId: string; fenceToken: string; expectedRecipientEmail: string },
  options: NotificationDeadlineOptions = {},
): Promise<{ found: false } | { found: true; context: ReminderEmailContextRecord }> {
  const { deadlineMs, nowMs } = resolveNotificationDeadline(options, 5_000);
  return withDeadlineTransaction(
    workerPool,
    deadlineMs,
    async (tx) => {
      const res = await tx.query<{
        resource_id: string;
        user_title: string | null;
        user_description: string | null;
        normalised_url: string;
        source_host: string | null;
        extracted_title: string | null;
        extracted_description: string | null;
      }>(`SELECT * FROM app.get_reminder_email_context($1, $2, $3, $4, $5, $6)`, [
        fence.jobId,
        fence.leaseToken,
        fence.workerId,
        params.deliveryId,
        params.fenceToken,
        params.expectedRecipientEmail,
      ]);
      const row = res.rows[0];
      if (!row) return { found: false };
      return {
        found: true,
        context: {
          resourceId: row.resource_id,
          userTitle: row.user_title,
          userDescription: row.user_description,
          normalisedUrl: row.normalised_url,
          sourceHost: row.source_host,
          extractedTitle: row.extracted_title,
          extractedDescription: row.extracted_description,
        },
      };
    },
    { nowMs, ...(options.signal ? { signal: options.signal } : {}) },
  );
}

export async function finalizeEmailDelivery(
  workerPool: Pool,
  fence: { jobId: string; leaseToken: string; workerId: string },
  params: {
    deliveryId: string;
    fenceToken: string;
    outcome: "accepted" | "retryable_failure" | "permanent_failure" | "ambiguous" | "suppressed";
    errorCode?: string | null;
    providerReference?: string | null;
    retryDelayMs?: number | null;
  },
  options: NotificationDeadlineOptions = {},
): Promise<boolean> {
  const { deadlineMs, nowMs } = resolveNotificationDeadline(options, 5_000);
  return withDeadlineTransaction(
    workerPool,
    deadlineMs,
    async (tx) => {
      const res = await tx.query<{ ok: boolean }>(
        `SELECT app.finalize_email_delivery($1, $2, $3, $4, $5, $6, $7, $8, $9) AS ok`,
        [
          fence.jobId,
          fence.leaseToken,
          fence.workerId,
          params.deliveryId,
          params.fenceToken,
          params.outcome,
          params.errorCode ?? null,
          params.providerReference ?? null,
          params.retryDelayMs ?? null,
        ],
      );
      return res.rows[0]?.ok === true;
    },
    { nowMs, ...(options.signal ? { signal: options.signal } : {}) },
  );
}

export async function cleanupOldNotificationQuotas(
  workerPool: Pool,
  batchSize = 100,
): Promise<number> {
  const res = await workerPool.query<{ deleted: number }>(
    `SELECT app.cleanup_old_notification_quotas($1) AS deleted`,
    [batchSize],
  );
  return res.rows[0]?.deleted ?? 0;
}

export async function cleanupExpiredUnsubscribeTokens(
  workerPool: Pool,
  batchSize = 100,
): Promise<number> {
  const res = await workerPool.query<{ deleted: number }>(
    `SELECT app.cleanup_expired_unsubscribe_tokens($1) AS deleted`,
    [batchSize],
  );
  return res.rows[0]?.deleted ?? 0;
}
