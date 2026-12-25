import {
  dictionaryName,
  MAX_TAGS_PER_RESOURCE,
  type Dictionary,
  type BulkRequest,
} from "@saved-resources/shared";
import type { Pool } from "pg";
import { withUserTransaction, type TransactionClient } from "./transactions.js";
import { encodeResourceCursor, type DecodedDictionaryCursor } from "./cursor.js";

export class OrganisationError extends Error {
  constructor(
    readonly status: 400 | 401 | 404 | 409 | 429,
    readonly reason: string,
  ) {
    super(reason);
  }
}
function missing(): never {
  throw new OrganisationError(404, "NOT_FOUND");
}
function stale(): never {
  throw new OrganisationError(409, "VERSION_CONFLICT");
}
export async function lockOwner(tx: TransactionClient, user: string) {
  await tx.query("SET LOCAL lock_timeout = '5000ms'");
  return (
    (await tx.query("SELECT id FROM app.users WHERE id = $1 FOR UPDATE", [user])).rowCount === 1
  );
}
export interface OrganisationInput {
  categoryId?: string | null | undefined;
  tagIds?: string[] | undefined;
  note?: string | null | undefined;
}
export async function checkReferences(
  tx: TransactionClient,
  user: string,
  input: OrganisationInput,
) {
  if (
    input.categoryId &&
    !(
      await tx.query("SELECT id FROM app.categories WHERE user_id=$1 AND id=$2", [
        user,
        input.categoryId,
      ])
    ).rowCount
  )
    missing();
  if (
    input.tagIds?.length &&
    (
      await tx.query("SELECT id FROM app.tags WHERE user_id=$1 AND id=ANY($2::uuid[])", [
        user,
        input.tagIds,
      ])
    ).rowCount !== input.tagIds.length
  )
    missing();
}
export async function writeChildren(
  tx: TransactionClient,
  user: string,
  id: string,
  tagIds: string[] | undefined,
  note: string | null | undefined,
) {
  if (tagIds) {
    await tx.query(
      "DELETE FROM app.resource_tags WHERE user_id=$1 AND resource_id=$2 AND NOT(tag_id=ANY($3::uuid[]))",
      [user, id, tagIds],
    );
    if (tagIds.length)
      await tx.query(
        "INSERT INTO app.resource_tags SELECT $1,$2,unnest($3::uuid[]) ON CONFLICT DO NOTHING",
        [user, id, tagIds],
      );
  }
  if (note === null)
    await tx.query("DELETE FROM app.personal_notes WHERE user_id=$1 AND resource_id=$2", [
      user,
      id,
    ]);
  else if (note !== undefined)
    await tx.query(
      "INSERT INTO app.personal_notes VALUES ($1,$2,$3) ON CONFLICT(user_id,resource_id) DO UPDATE SET body=excluded.body",
      [user, id, note],
    );
}
const tables = { categories: "app.categories", tags: "app.tags" } as const;
interface Entry {
  id: string;
  name: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
const columns = 'id,name,version,created_at AS "createdAt",updated_at AS "updatedAt"';
export async function readDictionary(
  pool: Pool,
  user: string,
  kind: Dictionary,
  limit: number,
  cursor?: DecodedDictionaryCursor,
  id?: string,
) {
  return withUserTransaction(pool, user, async (tx) => {
    const cursorCreatedAt = cursor?.createdAt;
    const cursorId = cursor?.id;
    const { rows } = await tx.query<Entry>(
      `SELECT ${columns} FROM ${tables[kind]} WHERE user_id=$1 AND ($2::uuid IS NULL OR id=$2) AND ($3::timestamptz IS NULL OR (created_at,id)<($3,$4::uuid)) ORDER BY created_at DESC,id DESC LIMIT $5`,
      [user, id, cursorCreatedAt, cursorId, limit + 1],
    );
    if (id && !rows.length) missing();
    return {
      items: rows.slice(0, limit),
      nextCursor: rows.length > limit ? encodeResourceCursor(rows[limit - 1]!) : null,
    };
  });
}
type Change =
  | { op: "create"; name: string; quota: number }
  | { op: "rename"; id: string; name: string; expectedVersion: number }
  | { op: "delete"; id: string };
const bump = "version=version+1,updated_at=statement_timestamp()";
export async function changeDictionary(pool: Pool, user: string, kind: Dictionary, change: Change) {
  const table = tables[kind];
  return withUserTransaction(pool, user, async (tx) => {
    if (!(await lockOwner(tx, user))) throw new OrganisationError(401, "UNAUTHORIZED");
    if (change.op === "delete") {
      const args = [user, change.id];
      await tx.query(
        kind === "categories"
          ? `UPDATE app.resources SET category_id=NULL,${bump} WHERE user_id=$1 AND category_id=$2`
          : `UPDATE app.resources SET ${bump} WHERE user_id=$1 AND id IN (SELECT resource_id FROM app.resource_tags WHERE user_id=$1 AND tag_id=$2)`,
        args,
      );
      await tx.query(`DELETE FROM ${table} WHERE user_id=$1 AND id=$2`, args);
      return;
    }
    const normalized = dictionaryName(change.name, kind);
    if (!normalized) throw new OrganisationError(400, "INVALID_NAME");
    const { name, key } = normalized;
    if (change.op === "rename") {
      const row = (
        await tx.query<Entry>(`SELECT ${columns} FROM ${table} WHERE user_id=$1 AND id=$2`, [
          user,
          change.id,
        ])
      ).rows[0];
      if (!row) missing();
      if (row.version !== change.expectedVersion) stale();
      if (row.name === name) return row;
    }
    if (
      (
        await tx.query(
          `SELECT id FROM ${table} WHERE user_id=$1 AND normalised_name=$2 AND id IS DISTINCT FROM $3::uuid`,
          [user, key, change.op === "rename" ? change.id : null],
        )
      ).rowCount
    )
      throw new OrganisationError(409, "DUPLICATE_NAME");
    if (change.op === "create") {
      if (
        (
          await tx.query(`SELECT 1 FROM ${table} WHERE user_id=$1 OFFSET $2 LIMIT 1`, [
            user,
            change.quota - 1,
          ])
        ).rowCount
      )
        throw new OrganisationError(429, "QUOTA_EXCEEDED");
      return (
        await tx.query<Entry>(
          `INSERT INTO ${table}(user_id,name,normalised_name) VALUES ($1,$2,$3) RETURNING ${columns}`,
          [user, name, key],
        )
      ).rows[0]!;
    }
    return (
      await tx.query<Entry>(
        `UPDATE ${table} SET name=$3,normalised_name=$4,${bump} WHERE user_id=$1 AND id=$2 RETURNING ${columns}`,
        [user, change.id, name, key],
      )
    ).rows[0]!;
  });
}

export async function bulkResources(pool: Pool, user: string, input: BulkRequest) {
  return withUserTransaction(pool, user, async (tx) => {
    if (!(await lockOwner(tx, user))) throw new OrganisationError(401, "UNAUTHORIZED");
    const { items, action } = input;
    const ids = items.map((i) => i.resourceId);
    const locked = await tx.query<{ id: string; version: number }>(
      "SELECT id,version FROM app.resources WHERE user_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE",
      [user, ids],
    );
    if (locked.rowCount !== ids.length) missing();
    const versions = new Map(locked.rows.map((r) => [r.id, r.version]));
    if (items.some((i) => versions.get(i.resourceId) !== i.expectedVersion)) stale();
    const args = [user, ids];
    const where = "user_id=$1 AND id=ANY($2::uuid[])";
    let affectedCount: number;
    if (action === "add-tags" || action === "remove-tags") {
      await checkReferences(tx, user, input);
      const params = [...args, input.tagIds];
      if (action === "add-tags") {
        const overflow = await tx.query(
          `SELECT resource_id FROM app.resource_tags WHERE user_id=$1 AND resource_id=ANY($2::uuid[]) AND NOT(tag_id=ANY($3::uuid[])) GROUP BY resource_id HAVING count(*)+cardinality($3)>$4 LIMIT 1`,
          [...params, MAX_TAGS_PER_RESOURCE],
        );
        if (overflow.rowCount) throw new OrganisationError(429, "TAG_LIMIT");
      }
      const mutation =
        action === "add-tags"
          ? "INSERT INTO app.resource_tags SELECT $1,r,t FROM unnest($2::uuid[]) r CROSS JOIN unnest($3::uuid[]) t ON CONFLICT DO NOTHING"
          : "DELETE FROM app.resource_tags WHERE user_id=$1 AND resource_id=ANY($2::uuid[]) AND tag_id=ANY($3::uuid[])";
      affectedCount = (
        await tx.query(
          `WITH changed AS (${mutation} RETURNING resource_id) UPDATE app.resources SET ${bump} WHERE user_id=$1 AND id IN (SELECT resource_id FROM changed)`,
          params,
        )
      ).rowCount!;
    } else if (action === "set-category") {
      await checkReferences(tx, user, input);
      affectedCount = (
        await tx.query(
          `UPDATE app.resources SET category_id=$3,${bump} WHERE ${where} AND category_id IS DISTINCT FROM $3`,
          [...args, input.categoryId],
        )
      ).rowCount!;
    } else if (action === "delete") {
      affectedCount = (await tx.query(`DELETE FROM app.resources WHERE ${where}`, args)).rowCount!;
    } else {
      const targetStatus = action === "archive" ? "archived" : "active";
      affectedCount = (
        await tx.query(
          `UPDATE app.resources SET status=$3,archived_at=CASE WHEN $3='archived' THEN statement_timestamp() END,${bump} WHERE ${where} AND status<>$3`,
          [...args, targetStatus],
        )
      ).rowCount!;
      if (action === "archive") {
        // Stage 11 invariant: bulk archive atomically cancels any active reminders on
        // archived resources (canonical lock order: users -> resources -> reminders).
        // Restoring never silently recreates cancelled reminders.
        await tx.query(
          `UPDATE app.reminders
           SET status = 'cancelled',
               cancelled_at = date_trunc('milliseconds', statement_timestamp()),
               version = version + 1,
               updated_at = date_trunc('milliseconds', statement_timestamp())
           WHERE user_id = $1 AND resource_id = ANY($2::uuid[]) AND status = 'scheduled'`,
          args,
        );
      }
    }
    return {
      action,
      requestedCount: ids.length,
      affectedCount,
      unchangedCount: ids.length - affectedCount,
    };
  });
}
