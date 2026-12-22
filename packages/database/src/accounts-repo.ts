import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { withTransaction } from "./transactions.js";

export interface SafeUserProfile {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface SafeSessionRecord {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  userAgent: string | null;
}

interface RawUserRow {
  id: string;
  name: string;
  email: string;
  email_verified: boolean;
  created_at: Date;
  updated_at: Date;
}

interface RawSessionRow {
  id: string;
  created_at: Date;
  updated_at: Date;
  expires_at: Date;
  user_agent: string | null;
}

function mapUser(row: RawUserRow): SafeUserProfile {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: row.email_verified,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Fetches a safe projection of the authenticated user's own profile (never password hashes).
 */
export async function getUserProfileById(
  pool: Pool,
  userId: string,
): Promise<SafeUserProfile | null> {
  const res = await pool.query<RawUserRow>(
    `SELECT id, name, email, email_verified, created_at, updated_at
     FROM app.users
     WHERE id = $1`,
    [userId],
  );
  const row = res.rows[0];
  return row ? mapUser(row) : null;
}

/**
 * Updates only the authenticated user's display name. Never modifies email,
 * verification status, id, or security attributes.
 */
export async function updateUserDisplayName(
  pool: Pool,
  userId: string,
  name: string,
): Promise<SafeUserProfile | null> {
  const res = await pool.query<RawUserRow>(
    `UPDATE app.users
     SET name = $2, updated_at = now()
     WHERE id = $1
     RETURNING id, name, email, email_verified, created_at, updated_at`,
    [userId, name],
  );
  const row = res.rows[0];
  return row ? mapUser(row) : null;
}

/**
 * Lists strictly non-secret metadata for active sessions owned by `userId`.
 * Intentionally omits `token` and raw `ip_address`.
 */
export async function listActiveUserSessions(
  pool: Pool,
  userId: string,
  absoluteMaxLifetimeMs: number,
): Promise<SafeSessionRecord[]> {
  const oldestAllowedCreatedAt = new Date(Date.now() - absoluteMaxLifetimeMs);
  const res = await pool.query<RawSessionRow>(
    `SELECT id, created_at, updated_at, expires_at, user_agent
     FROM app.sessions
     WHERE user_id = $1
       AND expires_at > now()
       AND created_at > $2
     ORDER BY updated_at DESC, created_at DESC`,
    [userId, oldestAllowedCreatedAt],
  );
  return res.rows.map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
    userAgent: row.user_agent ? row.user_agent.slice(0, 200) : null,
  }));
}

/**
 * Revokes a single session strictly scoped to `userId` and non-secret `sessionId`.
 */
export async function revokeUserSessionById(
  pool: Pool,
  userId: string,
  sessionId: string,
): Promise<boolean> {
  const res = await pool.query(
    `DELETE FROM app.sessions
     WHERE id = $1 AND user_id = $2`,
    [sessionId, userId],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Revokes all sessions belonging to `userId` except `currentSessionId`.
 */
export async function revokeOtherUserSessions(
  pool: Pool,
  userId: string,
  currentSessionId: string,
): Promise<number> {
  const res = await pool.query(
    `DELETE FROM app.sessions
     WHERE user_id = $1 AND id <> $2`,
    [userId, currentSessionId],
  );
  return res.rowCount ?? 0;
}

/**
 * Deletes every session owned by `userId` (used on password reset / security events).
 */
export async function revokeAllUserSessions(pool: Pool, userId: string): Promise<number> {
  const res = await pool.query(`DELETE FROM app.sessions WHERE user_id = $1`, [userId]);
  return res.rowCount ?? 0;
}

/**
 * Deletes outstanding password-reset verification rows owned by `userId`.
 */
export async function deleteResetVerificationsForUser(pool: Pool, userId: string): Promise<number> {
  const res = await pool.query(`DELETE FROM app.verifications WHERE value = $1`, [userId]);
  return res.rowCount ?? 0;
}

/**
 * Removes expired sessions and expired verification rows to keep storage bounded.
 */
export async function cleanupExpiredAuthRecords(
  pool: Pool,
  absoluteMaxLifetimeMs: number,
): Promise<{ deletedSessions: number; deletedVerifications: number }> {
  const oldestAllowedCreatedAt = new Date(Date.now() - absoluteMaxLifetimeMs);
  const [sessionsRes, verificationsRes] = await Promise.all([
    pool.query(`DELETE FROM app.sessions WHERE expires_at <= now() OR created_at <= $1`, [
      oldestAllowedCreatedAt,
    ]),
    pool.query(`DELETE FROM app.verifications WHERE expires_at <= now()`),
  ]);
  return {
    deletedSessions: sessionsRes.rowCount ?? 0,
    deletedVerifications: verificationsRes.rowCount ?? 0,
  };
}

export type SensitiveMutationResult =
  { ok: true } | { ok: false; reason: "session_invalid" | "password_stale" | "account_missing" };

/**
 * Permanently deletes an account and all Stage 03 dependent records inside a
 * single RLS-aware transaction using deterministic lock ordering
 * (`users` -> `accounts` -> `sessions`) and compare-and-set verification of
 * both the requesting session and the previously verified password hash.
 *
 * Prevents stale password verification, concurrent password resets, or
 * concurrent session revocations from authorizing account deletion.
 */
export async function deleteUserAccountTransactionally(
  pool: Pool,
  userId: string,
  normalizedEmail: string,
  expectedPasswordHash: string,
  currentSessionId: string,
  absoluteMaxLifetimeMs: number,
): Promise<SensitiveMutationResult> {
  const oldestAllowedCreatedAt = new Date(Date.now() - absoluteMaxLifetimeMs);

  return withTransaction(pool, async (tx) => {
    await tx.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);

    // 1. Consistent lock order: user -> account -> session.
    const userLock = await tx.query<{ id: string }>(
      `SELECT id FROM app.users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    if ((userLock.rowCount ?? 0) === 0) {
      return { ok: false, reason: "account_missing" };
    }

    const accountLock = await tx.query<{ password: string | null }>(
      `SELECT password FROM app.accounts
       WHERE user_id = $1 AND provider_id = 'credential'
       FOR UPDATE`,
      [userId],
    );
    const currentHash = accountLock.rows[0]?.password ?? null;
    if (!currentHash) {
      return { ok: false, reason: "account_missing" };
    }
    if (currentHash !== expectedPasswordHash) {
      return { ok: false, reason: "password_stale" };
    }

    const sessionLock = await tx.query<{ id: string }>(
      `SELECT id FROM app.sessions
       WHERE id = $1
         AND user_id = $2
         AND expires_at > now()
         AND created_at > $3
       FOR UPDATE`,
      [currentSessionId, userId, oldestAllowedCreatedAt],
    );
    if ((sessionLock.rowCount ?? 0) === 0) {
      return { ok: false, reason: "session_invalid" };
    }

    // 2. Delete RLS-protected preferences, verification records, sessions, accounts, and user.
    await tx.query(`DELETE FROM app.user_preferences WHERE user_id = $1`, [userId]);

    const hashedEmail = createHash("sha256").update(normalizedEmail).digest("base64url");
    await tx.query(
      `DELETE FROM app.verifications
       WHERE value = $1 OR value = $2 OR identifier = $2 OR identifier = $3`,
      [userId, normalizedEmail, hashedEmail],
    );

    await tx.query(`DELETE FROM app.sessions WHERE user_id = $1`, [userId]);
    await tx.query(`DELETE FROM app.accounts WHERE user_id = $1`, [userId]);

    const userRes = await tx.query(`DELETE FROM app.users WHERE id = $1`, [userId]);
    if ((userRes.rowCount ?? 0) === 0) {
      return { ok: false, reason: "account_missing" };
    }
    return { ok: true };
  });
}

/**
 * Retrieves the stored credential password hash strictly for server-side
 * reauthentication checks (password change / account deletion).
 */
export async function getCredentialPasswordHash(
  pool: Pool,
  userId: string,
): Promise<string | null> {
  const res = await pool.query<{ password: string | null }>(
    `SELECT password
     FROM app.accounts
     WHERE user_id = $1 AND provider_id = 'credential'
     LIMIT 1`,
    [userId],
  );
  return res.rows[0]?.password ?? null;
}

/**
 * Updates the credential password hash atomically inside a transaction using
 * deterministic lock ordering (`users` -> `accounts` -> `sessions`) and
 * compare-and-set revalidation of BOTH the requesting session and the
 * previously verified credential hash.
 *
 * Ensures no stale password verification, concurrent reset, or revoked session
 * can overwrite the password hash or keep competing sessions alive.
 */
export async function changeCredentialPasswordTransactionally(
  pool: Pool,
  userId: string,
  expectedPasswordHash: string,
  newPasswordHash: string,
  currentSessionId: string,
  absoluteMaxLifetimeMs: number,
): Promise<SensitiveMutationResult> {
  const oldestAllowedCreatedAt = new Date(Date.now() - absoluteMaxLifetimeMs);

  return withTransaction(pool, async (tx) => {
    // 1. Consistent lock order: user -> account -> session.
    const userLock = await tx.query<{ id: string }>(
      `SELECT id FROM app.users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    if ((userLock.rowCount ?? 0) === 0) {
      return { ok: false, reason: "account_missing" };
    }

    const accountLock = await tx.query<{ password: string | null }>(
      `SELECT password FROM app.accounts
       WHERE user_id = $1 AND provider_id = 'credential'
       FOR UPDATE`,
      [userId],
    );
    const currentHash = accountLock.rows[0]?.password ?? null;
    if (!currentHash) {
      return { ok: false, reason: "account_missing" };
    }
    if (currentHash !== expectedPasswordHash) {
      return { ok: false, reason: "password_stale" };
    }

    const sessionLock = await tx.query<{ id: string }>(
      `SELECT id FROM app.sessions
       WHERE id = $1
         AND user_id = $2
         AND expires_at > now()
         AND created_at > $3
       FOR UPDATE`,
      [currentSessionId, userId, oldestAllowedCreatedAt],
    );
    if ((sessionLock.rowCount ?? 0) === 0) {
      return { ok: false, reason: "session_invalid" };
    }

    // 2. Compare-and-set update + delete reset tokens + revoke all other sessions atomically.
    const accountRes = await tx.query(
      `UPDATE app.accounts
       SET password = $2, updated_at = now()
       WHERE user_id = $1 AND provider_id = 'credential' AND password = $3`,
      [userId, newPasswordHash, expectedPasswordHash],
    );
    if ((accountRes.rowCount ?? 0) === 0) {
      return { ok: false, reason: "password_stale" };
    }

    await tx.query(`DELETE FROM app.verifications WHERE value = $1`, [userId]);
    await tx.query(`DELETE FROM app.sessions WHERE user_id = $1 AND id <> $2`, [
      userId,
      currentSessionId,
    ]);
    await tx.query(`UPDATE app.users SET updated_at = now() WHERE id = $1`, [userId]);
    return { ok: true };
  });
}

/**
 * Transparently upgrades a legacy credential password hash using compare-and-set
 * so concurrent password resets or changes are never overwritten.
 */
export async function rehashCredentialPasswordIfMatches(
  pool: Pool,
  userId: string,
  expectedOldHash: string,
  newHash: string,
): Promise<boolean> {
  const res = await pool.query(
    `UPDATE app.accounts
     SET password = $3, updated_at = now()
     WHERE user_id = $1 AND provider_id = 'credential' AND password = $2`,
    [userId, expectedOldHash, newHash],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Checks whether a user ID exists (used for strict session validation).
 */
export async function markSessionUpdated(
  pool: Pool,
  sessionId: string,
  userId: string,
): Promise<void> {
  await pool.query(`UPDATE app.sessions SET updated_at = now() WHERE id = $1 AND user_id = $2`, [
    sessionId,
    userId,
  ]);
}
