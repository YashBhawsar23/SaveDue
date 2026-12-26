import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";

export interface RateLimitRule {
  windowSeconds: number;
  max: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Builds a privacy-preserving, fixed-length rate-limit key by SHA-256 hashing
 * the raw identifier (e.g. IP address or normalised email). Avoids storing raw
 * emails or IP addresses inside `app.rate_limits`.
 */
export function buildRateLimitKey(scope: string, identifier: string): string {
  const safeScope = scope.replace(/[^a-z0-9:_-]/gi, "_").slice(0, 64);
  const digest = createHash("sha256").update(`${safeScope}:${identifier}`).digest("base64url");
  return `rl:${safeScope}:${digest}`;
}

/**
 * Concurrency-safe, PostgreSQL-backed rolling-window rate limiter using
 * a single atomic `INSERT ... ON CONFLICT (key) DO UPDATE` statement.
 * Shared across API replicas with zero Redis dependency.
 */
export async function checkAndIncrementRateLimit(
  pool: Pool,
  key: string,
  rule: RateLimitRule,
  nowMs: number = Date.now(),
): Promise<RateLimitDecision> {
  const windowMs = Math.max(1000, Math.floor(rule.windowSeconds * 1000));
  const max = Math.max(1, Math.floor(rule.max));
  const windowStartCutoff = nowMs - windowMs;

  const result = await pool.query<{ count: number; last_request: string }>(
    `INSERT INTO app.rate_limits (id, key, count, last_request)
     VALUES ($1, $2, 1, $3)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE
         WHEN app.rate_limits.last_request <= $4 THEN 1
         ELSE app.rate_limits.count + 1
       END,
       last_request = CASE
         WHEN app.rate_limits.last_request <= $4 THEN $3
         ELSE app.rate_limits.last_request
       END
     RETURNING count, last_request`,
    [randomUUID(), key, nowMs, windowStartCutoff],
  );

  const row = result.rows[0];
  const count = Number(row?.count ?? 1);
  const windowStartedAt = Number(row?.last_request ?? nowMs);

  if (count > max) {
    const retryAfterMs = Math.max(1000, windowStartedAt + windowMs - nowMs);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  return {
    allowed: true,
    remaining: Math.max(0, max - count),
    retryAfterSeconds: 0,
  };
}

/**
 * Removes expired rate-limit entries older than `maxAgeSeconds` in bounded batches
 * using `FOR UPDATE SKIP LOCKED` and outer expiry-predicate revalidation so
 * concurrent cleanups never block each other or delete counters refreshed after
 * candidate selection.
 */
export async function cleanupExpiredRateLimits(
  pool: Pool,
  maxAgeSeconds: number = 86_400,
  nowMs: number = Date.now(),
  batchSize: number = 500,
): Promise<number> {
  const cutoff = nowMs - Math.max(60, Math.floor(maxAgeSeconds)) * 1000;
  const safeBatch = Math.max(1, Math.min(5000, Math.floor(batchSize)));
  const res = await pool.query(
    `WITH candidates AS (
       SELECT id FROM app.rate_limits
       WHERE last_request < $1
       ORDER BY last_request ASC, id ASC
       LIMIT $2
       FOR UPDATE SKIP LOCKED
     )
     DELETE FROM app.rate_limits AS rl
     USING candidates AS c
     WHERE rl.id = c.id
       AND rl.last_request < $1`,
    [cutoff, safeBatch],
  );
  return res.rowCount ?? 0;
}
