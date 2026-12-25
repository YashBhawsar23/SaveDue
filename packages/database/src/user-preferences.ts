import type { Pool } from "pg";
import { withUserTransaction, type TransactionClient } from "./transactions.js";

export interface UserPreferencesRow {
  userId: string;
  timezone: string;
  createdAt: Date;
  updatedAt: Date;
}

interface RawPreferencesRow {
  user_id: string;
  timezone: string;
  created_at: Date;
  updated_at: Date;
}

function mapRow(row: RawPreferencesRow): UserPreferencesRow {
  return {
    userId: row.user_id,
    timezone: row.timezone,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Ensures a user preferences row exists inside an RLS-scoped transaction.
 * Safe and idempotent under concurrent calls.
 */
export async function ensureUserPreferencesTx(
  tx: TransactionClient,
  userId: string,
  defaultTimezone = "UTC",
): Promise<UserPreferencesRow> {
  await tx.query(
    `INSERT INTO app.user_preferences (user_id, timezone)
     VALUES ($1, $2)
     ON CONFLICT (user_id) DO NOTHING`,
    [userId, defaultTimezone],
  );
  const res = await tx.query<RawPreferencesRow>(
    `SELECT user_id, timezone, created_at, updated_at
     FROM app.user_preferences
     WHERE user_id = $1`,
    [userId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new Error("Failed to initialise user preferences row.");
  }
  return mapRow(row);
}

/**
 * Retrieves (or lazily initialises) the authenticated user's preferences
 * inside an RLS-protected transaction with explicit `WHERE user_id = $1`.
 */
export async function getOrCreateUserPreferences(
  pool: Pool,
  userId: string,
): Promise<UserPreferencesRow> {
  return withUserTransaction(pool, userId, (tx) => ensureUserPreferencesTx(tx, userId, "UTC"));
}

/**
 * Updates only the authenticated user's timezone inside an RLS-protected transaction.
 * Acquires the canonical `app.users` owner row lock first so timezone preference
 * changes strictly serialise with reminder scheduling, rescheduling, and tomorrow snoozes.
 */
export async function updateUserTimezone(
  pool: Pool,
  userId: string,
  timezone: string,
): Promise<UserPreferencesRow> {
  return withUserTransaction(pool, userId, async (tx) => {
    await tx.query("SET LOCAL lock_timeout = '5000ms'");
    const ownerRes = await tx.query<{ id: string }>(
      `SELECT id FROM app.users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    if ((ownerRes.rowCount ?? 0) !== 1) {
      throw new Error("Account does not exist.");
    }
    await tx.query(
      `INSERT INTO app.user_preferences (user_id, timezone)
       VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE
       SET timezone = EXCLUDED.timezone,
           updated_at = clock_timestamp()
       WHERE app.user_preferences.user_id = $1`,
      [userId, timezone],
    );
    const res = await tx.query<RawPreferencesRow>(
      `SELECT user_id, timezone, created_at, updated_at
       FROM app.user_preferences
       WHERE user_id = $1`,
      [userId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error("Failed to update user preferences row.");
    }
    return mapRow(row);
  });
}
