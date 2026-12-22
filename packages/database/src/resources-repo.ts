import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { withUserTransaction } from "./transactions.js";

export type ResourceLifecycleStatus = "active" | "archived";
export type ResourceProcessingLifecycleStatus = "manual";

export interface ResourceRecord {
  id: string;
  userId: string;
  originalUrl: string;
  normalisedUrl: string;
  userTitle: string | null;
  userDescription: string | null;
  isFavourite: boolean;
  status: ResourceLifecycleStatus;
  processingStatus: ResourceProcessingLifecycleStatus;
  archivedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

interface RawResourceRow {
  id: string;
  user_id: string;
  original_url: string;
  normalised_url: string;
  user_title: string | null;
  user_description: string | null;
  is_favourite: boolean;
  status: ResourceLifecycleStatus;
  processing_status: ResourceProcessingLifecycleStatus;
  archived_at: Date | null;
  version: number;
  created_at: Date;
  updated_at: Date;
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
  processing_status,
  archived_at,
  version,
  created_at,
  updated_at
`;

const RESOURCE_LOCK_TIMEOUT = "5000ms";
const ISO_MS_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapRow(row: RawResourceRow): ResourceRecord {
  return {
    id: row.id,
    userId: row.user_id,
    originalUrl: row.original_url,
    normalisedUrl: row.normalised_url,
    userTitle: row.user_title,
    userDescription: row.user_description,
    isFavourite: row.is_favourite,
    status: row.status,
    processingStatus: row.processing_status,
    archivedAt: row.archived_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface DecodedResourceCursor {
  createdAt: Date;
  id: string;
}

/**
 * Encodes a lossless millisecond-precision keyset cursor (`created_at DESC, id DESC`).
 */
export function encodeResourceCursor(input: { createdAt: Date; id: string }): string {
  const payload = JSON.stringify({
    c: input.createdAt.toISOString(),
    i: input.id,
  });
  return Buffer.from(payload, "utf8").toString("base64url");
}

/**
 * Strictly validates an untrusted pagination cursor.
 * Never grants authorisation; only constrains keyset ordering for the authenticated owner.
 */
export function decodeResourceCursor(raw: string): DecodedResourceCursor | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) return null;

  try {
    const json = Buffer.from(trimmed, "base64url").toString("utf8");
    const parsed = JSON.parse(json) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const keys = Object.keys(parsed);
    if (keys.length !== 2 || !("c" in parsed) || !("i" in parsed)) return null;

    const c = parsed.c;
    const i = parsed.i;
    if (typeof c !== "string" || !ISO_MS_PATTERN.test(c)) return null;
    if (typeof i !== "string" || !UUID_PATTERN.test(i)) return null;

    const createdAt = new Date(c);
    if (!Number.isFinite(createdAt.getTime()) || createdAt.toISOString() !== c) {
      return null;
    }

    return { createdAt, id: i.toLowerCase() };
  } catch {
    return null;
  }
}

export interface CreateResourceInput {
  originalUrl: string;
  normalisedUrl: string;
  userTitle: string | null;
  userDescription: string | null;
  quotaPerUser: number;
}

export type CreateResourceResult =
  | { ok: true; resource: ResourceRecord }
  | { ok: false; reason: "duplicate"; existingResourceId?: string }
  | { ok: false; reason: "quota_exceeded" }
  | { ok: false; reason: "account_missing" };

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
    await tx.query(`SET LOCAL lock_timeout = '${RESOURCE_LOCK_TIMEOUT}'`);

    const userLock = await tx.query<{ id: string }>(
      `SELECT id FROM app.users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    if ((userLock.rowCount ?? 0) === 0) {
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

    const id = randomUUID();
    const insertRes = await tx.query<RawResourceRow>(
      `INSERT INTO app.resources (
         id,
         user_id,
         original_url,
         normalised_url,
         user_title,
         user_description
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, normalised_url) DO NOTHING
       RETURNING ${RESOURCE_COLUMNS}`,
      [id, userId, input.originalUrl, input.normalisedUrl, input.userTitle, input.userDescription],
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

    return { ok: true, resource: mapRow(created) };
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
      `SELECT ${RESOURCE_COLUMNS}
       FROM app.resources
       WHERE id = $1 AND user_id = $2`,
      [resourceId, userId],
    );
    const row = res.rows[0];
    return row ? mapRow(row) : null;
  });
}

export interface ListResourcesInput {
  limit: number;
  cursor?: DecodedResourceCursor;
}

export interface ListResourcesResult {
  items: ResourceRecord[];
  nextCursor: string | null;
}

/**
 * Lists owned resources using bounded, deterministic keyset pagination
 * (`created_at DESC, id DESC`). Never runs an unconditional `COUNT(*)`.
 */
export async function listResources(
  pool: Pool,
  userId: string,
  input: ListResourcesInput,
): Promise<ListResourcesResult> {
  const fetchLimit = input.limit + 1;
  return withUserTransaction(pool, userId, async (tx) => {
    const res = input.cursor
      ? await tx.query<RawResourceRow>(
          `SELECT ${RESOURCE_COLUMNS}
           FROM app.resources
           WHERE user_id = $1
             AND (created_at, id) < ($2::timestamptz(3), $3::uuid)
           ORDER BY created_at DESC, id DESC
           LIMIT $4`,
          [userId, input.cursor.createdAt.toISOString(), input.cursor.id, fetchLimit],
        )
      : await tx.query<RawResourceRow>(
          `SELECT ${RESOURCE_COLUMNS}
           FROM app.resources
           WHERE user_id = $1
           ORDER BY created_at DESC, id DESC
           LIMIT $2`,
          [userId, fetchLimit],
        );

    const hasMore = res.rows.length > input.limit;
    const pageRows = hasMore ? res.rows.slice(0, input.limit) : res.rows;
    const items = pageRows.map(mapRow);
    const last = hasMore ? items[items.length - 1] : undefined;

    return {
      items,
      nextCursor: last ? encodeResourceCursor({ createdAt: last.createdAt, id: last.id }) : null,
    };
  });
}

export interface UpdateResourceInput {
  expectedVersion: number;
  originalUrl?: string;
  normalisedUrl?: string;
  userTitle?: string | null;
  userDescription?: string | null;
  isFavourite?: boolean;
  status?: ResourceLifecycleStatus;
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
    await tx.query(`SET LOCAL lock_timeout = '${RESOURCE_LOCK_TIMEOUT}'`);

    const userLock = await tx.query<{ id: string }>(
      `SELECT id FROM app.users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    if ((userLock.rowCount ?? 0) === 0) {
      return { ok: false, reason: "not_found" };
    }

    const lockRes = await tx.query<RawResourceRow>(
      `SELECT ${RESOURCE_COLUMNS}
       FROM app.resources
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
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

    const changed =
      nextOriginalUrl !== current.original_url ||
      nextNormalisedUrl !== current.normalised_url ||
      nextTitle !== current.user_title ||
      nextDescription !== current.user_description ||
      nextFavourite !== current.is_favourite ||
      nextStatus !== current.status;

    if (!changed) {
      return { ok: true, resource: mapRow(current) };
    }

    await tx.query("SAVEPOINT sp_resource_update");
    try {
      const updateRes = await tx.query<RawResourceRow>(
        `UPDATE app.resources
         SET original_url = $3,
             normalised_url = $4,
             user_title = $5,
             user_description = $6,
             is_favourite = $7,
             status = $8,
             archived_at = CASE
               WHEN $8 = 'archived' THEN COALESCE(archived_at, date_trunc('milliseconds', now()))
               ELSE NULL
             END,
             version = version + 1,
             updated_at = date_trunc('milliseconds', now())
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
        ],
      );
      await tx.query("RELEASE SAVEPOINT sp_resource_update");

      const updated = updateRes.rows[0];
      if (!updated) {
        return { ok: false, reason: "version_conflict" };
      }
      return { ok: true, resource: mapRow(updated) };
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
    await tx.query(`SET LOCAL lock_timeout = '${RESOURCE_LOCK_TIMEOUT}'`);

    const userLock = await tx.query<{ id: string }>(
      `SELECT id FROM app.users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    if ((userLock.rowCount ?? 0) === 0) {
      return false;
    }

    const res = await tx.query(`DELETE FROM app.resources WHERE id = $1 AND user_id = $2`, [
      resourceId,
      userId,
    ]);
    return (res.rowCount ?? 0) > 0;
  });
}
