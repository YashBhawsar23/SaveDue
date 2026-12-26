import type { Pool, PoolClient } from "pg";
import {
  OwnerDatabaseIdentityError,
  verifyOwnerDatabaseConnection,
  type ExpectedOwnerDatabaseIdentity,
} from "./config.js";

export interface OwnerAccountOverview {
  totalUsers: number;
  verifiedUsers: number;
  unverifiedUsers: number;
  newLast7Days: number;
  newLast30Days: number;
  asOf: string;
}

export interface OwnerUserRow {
  id: string;
  email: string;
  emailVerified: boolean;
  createdAt: string;
}

export interface OwnerUsersCursor {
  /** Exact canonical PostgreSQL UTC timestamp preserving full 6-digit microsecond precision. */
  createdAtCursor: string;
  id: string;
}

export interface OwnerUsersListResult {
  users: OwnerUserRow[];
  nextCursor: string | null;
  hasMore: boolean;
}

const MAX_CURSOR_LENGTH = 512;
const CURSOR_SCOPE = "owner-users";
const CANONICAL_PG_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{6})Z$/;

/**
 * Strictly validates a canonical PostgreSQL microsecond UTC timestamp string
 * (`YYYY-MM-DDTHH:mm:ss.uuuuuuZ`) without converting or truncating through `Date`.
 */
export function isValidCanonicalPgTimestamp(value: string): boolean {
  const match = CANONICAL_PG_TIMESTAMP_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  // Calendar round-trip on integer date/time components only (never touches microseconds).
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day &&
    check.getUTCHours() === hour &&
    check.getUTCMinutes() === minute &&
    check.getUTCSeconds() === second
  );
}

/**
 * Acquires one client from `ownerPool`, verifies its exact database identity, role identity,
 * and effective column-level least-privilege permissions on THAT exact connection, and only
 * then invokes `fn`. Fails closed without executing any directory query on failure.
 */
export async function withVerifiedOwnerClient<T>(
  ownerPool: Pool,
  expectedIdentity: ExpectedOwnerDatabaseIdentity,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!expectedIdentity.expectedDatabase || !expectedIdentity.expectedRole) {
    throw new OwnerDatabaseIdentityError(
      "Owner database connection identity expectation is missing.",
    );
  }
  const client = await ownerPool.connect();
  let destroyOnRelease = false;
  try {
    await verifyOwnerDatabaseConnection(client, expectedIdentity);
    return await fn(client);
  } catch (err) {
    if (err instanceof OwnerDatabaseIdentityError) {
      // Do not keep a misconfigured/unexpected connection warm in the pool.
      destroyOnRelease = true;
    }
    throw err;
  } finally {
    client.release(destroyOnRelease);
  }
}

/**
 * Encodes a deterministic keyset pagination cursor for the owner user directory.
 * Strictly contains `{ v, scope, createdAt, id }` with full PostgreSQL microsecond
 * precision — NEVER email addresses and NEVER truncated through JavaScript `Date`.
 */
export function encodeOwnerUsersCursor(cursor: OwnerUsersCursor): string {
  if (!isValidCanonicalPgTimestamp(cursor.createdAtCursor)) {
    throw new Error("Invalid canonical PostgreSQL timestamp for owner cursor.");
  }
  const payload = JSON.stringify({
    v: 1,
    scope: CURSOR_SCOPE,
    createdAt: cursor.createdAtCursor,
    id: cursor.id,
  });
  return Buffer.from(payload, "utf8").toString("base64url");
}

/**
 * Strictly decodes and validates an opaque owner user directory cursor.
 * Returns `null` on any malformed, tampered, oversized, truncated, or unexpected payload.
 */
export function decodeOwnerUsersCursor(raw: string): OwnerUsersCursor | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_CURSOR_LENGTH) {
    return null;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) {
    return null;
  }
  let parsed: unknown;
  try {
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    parsed = JSON.parse(decoded);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== 4) {
    return null;
  }
  if (obj.v !== 1 || obj.scope !== CURSOR_SCOPE) {
    return null;
  }
  if (typeof obj.createdAt !== "string" || typeof obj.id !== "string") {
    return null;
  }
  if (obj.id.length === 0 || obj.id.length > 128) {
    return null;
  }
  if (!isValidCanonicalPgTimestamp(obj.createdAt)) {
    return null;
  }
  return { createdAtCursor: obj.createdAt, id: obj.id };
}

export interface OwnerOverviewQueryOptions {
  /** Optional explicit ISO-8601 UTC / timestamptz reference instant for deterministic tests. */
  referenceTime?: string;
}

/**
 * Fetches aggregate account metrics from a single MVCC snapshot anchored to an authoritative
 * UTC reference instant. Rolling periods are exact elapsed hours (`168 hours` and `720 hours`),
 * strictly bounded `[as_of - window, as_of]`, independent of connection timezone or DST rules.
 *
 * Uses ONLY the columns granted to the restricted owner role (`id`, `email_verified`, `created_at`),
 * and verifies the exact executing connection before querying `app.users`.
 */
export async function getOwnerAccountOverview(
  ownerPool: Pool,
  expectedIdentity: ExpectedOwnerDatabaseIdentity,
  options: OwnerOverviewQueryOptions = {},
): Promise<OwnerAccountOverview> {
  return withVerifiedOwnerClient(ownerPool, expectedIdentity, async (client) => {
    const refSql = options.referenceTime
      ? "SELECT $1::timestamptz AS as_of"
      : "SELECT now() AS as_of";
    const params = options.referenceTime ? [options.referenceTime] : [];

    const res = await client.query<{
      total_users: number;
      verified_users: number;
      unverified_users: number;
      new_last_7_days: number;
      new_last_30_days: number;
      as_of: string;
    }>(
      `WITH ref AS (
         ${refSql}
       )
       SELECT
         count(u.id)::int AS total_users,
         count(u.id) FILTER (WHERE u.email_verified = true)::int AS verified_users,
         count(u.id) FILTER (WHERE u.email_verified = false)::int AS unverified_users,
         count(u.id) FILTER (
           WHERE u.created_at >= ref.as_of - interval '168 hours'
             AND u.created_at <= ref.as_of
         )::int AS new_last_7_days,
         count(u.id) FILTER (
           WHERE u.created_at >= ref.as_of - interval '720 hours'
             AND u.created_at <= ref.as_of
         )::int AS new_last_30_days,
         to_char(ref.as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS as_of
       FROM ref
       LEFT JOIN app.users u ON true
       GROUP BY ref.as_of`,
      params,
    );

    const row = res.rows[0];
    if (!row) {
      return {
        totalUsers: 0,
        verifiedUsers: 0,
        unverifiedUsers: 0,
        newLast7Days: 0,
        newLast30Days: 0,
        asOf: new Date().toISOString(),
      };
    }

    return {
      totalUsers: Number(row.total_users),
      verifiedUsers: Number(row.verified_users),
      unverifiedUsers: Number(row.unverified_users),
      newLast7Days: Number(row.new_last_7_days),
      newLast30Days: Number(row.new_last_30_days),
      asOf: row.as_of,
    };
  });
}

/**
 * Lists registered accounts using deterministic keyset pagination `(created_at DESC, id DESC)`.
 * Preserves full PostgreSQL microsecond precision directly in SQL cursor strings so accounts
 * registered within the same millisecond are never skipped or duplicated at page boundaries.
 * Queries ONLY the four column-granted fields (`id`, `email`, `email_verified`, `created_at`)
 * after verifying the exact executing connection.
 */
export async function listOwnerUsers(
  ownerPool: Pool,
  expectedIdentity: ExpectedOwnerDatabaseIdentity,
  options: { limit: number; cursor?: OwnerUsersCursor | null },
): Promise<OwnerUsersListResult> {
  return withVerifiedOwnerClient(ownerPool, expectedIdentity, async (client) => {
    const safeLimit = Math.min(100, Math.max(1, Math.trunc(options.limit)));
    const fetchLimit = safeLimit + 1;
    const cursor = options.cursor ?? null;

    const res = cursor
      ? await client.query<{
          id: string;
          email: string;
          email_verified: boolean;
          created_at_cursor: string;
          created_at_display: string;
        }>(
          `SELECT
             id,
             email,
             email_verified,
             to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor,
             to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_display
           FROM app.users
           WHERE (created_at, id) < ($1::timestamptz, $2::text)
           ORDER BY created_at DESC, id DESC
           LIMIT $3`,
          [cursor.createdAtCursor, cursor.id, fetchLimit],
        )
      : await client.query<{
          id: string;
          email: string;
          email_verified: boolean;
          created_at_cursor: string;
          created_at_display: string;
        }>(
          `SELECT
             id,
             email,
             email_verified,
             to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor,
             to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_display
           FROM app.users
           ORDER BY created_at DESC, id DESC
           LIMIT $1`,
          [fetchLimit],
        );

    const hasMore = res.rows.length > safeLimit;
    const slice = hasMore ? res.rows.slice(0, safeLimit) : res.rows;

    const users: OwnerUserRow[] = slice.map((row) => ({
      id: row.id,
      email: row.email,
      emailVerified: Boolean(row.email_verified),
      createdAt: row.created_at_display,
    }));

    const last = slice.length > 0 ? slice[slice.length - 1] : undefined;
    const nextCursor =
      hasMore && last
        ? encodeOwnerUsersCursor({
            createdAtCursor: last.created_at_cursor,
            id: last.id,
          })
        : null;

    return { users, nextCursor, hasMore };
  });
}
