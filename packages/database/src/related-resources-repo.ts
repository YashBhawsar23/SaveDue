import {
  RELATED_RESOURCES_DEFAULT_LIMIT,
  RELATED_RESOURCES_MAX_LIMIT,
  type RelatedMatchReason,
  type RelatedResourceItem,
  type RelatedResourcesResponse,
} from "@saved-resources/shared";
import type { Pool } from "pg";
import { withUserTransaction } from "./transactions.js";

interface RawRelatedRow {
  id: string;
  original_url: string;
  normalised_url: string;
  user_title: string | null;
  extracted_title: string | null;
  category_id: string | null;
  tag_ids: string[];
  is_favourite: boolean;
  status: "active" | "archived";
  progress_status: "unreviewed" | "reviewed" | "completed";
  updated_at: Date;
  shared_tag_count: number;
  same_category: boolean;
  same_domain: boolean;
  keyword_score: number;
  total_score: number;
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "what",
  "when",
  "where",
  "why",
  "with",
]);

/**
 * Extracts up to 12 distinct lowercase ASCII/Unicode tokens from the source
 * resource's account-private metadata fields (`user_title`, `user_description`,
 * `extracted_title`), processed strictly locally inside PostgreSQL.
 * Personal notes (`app.personal_notes`) are deliberately excluded from automatic
 * cross-resource matching and API projections.
 */
export function extractSourceKeywordTokens(
  parts: ReadonlyArray<string | null | undefined>,
): string[] {
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    const rawWords = part.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu);
    if (!rawWords) continue;
    for (const word of rawWords) {
      if (STOP_WORDS.has(word) || seen.has(word)) continue;
      seen.add(word);
      tokens.push(word);
      if (tokens.length >= 12) return tokens;
    }
  }
  return tokens;
}

/**
 * Normalises a URL's hostname strictly locally (zero DNS/network calls):
 * - Preserves bracketed IPv6 literals intact (`[2001:db8::1]:8443` -> `[2001:db8::1]`).
 * - Strips ports on IPv4 and domain names.
 * - Lowercases and preserves punycode/normalised IDN hostnames.
 * - Strips a single leading `www.` only on non-IP domain names.
 */
export function extractNormalizedHostname(normalisedUrl: string): string {
  try {
    const parsed = new URL(normalisedUrl);
    const host = parsed.hostname.toLowerCase();
    if (!host) return "";
    if (host.startsWith("[")) {
      return host;
    }
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
      return host;
    }
    return host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * Builds a bracket-aware PostgreSQL expression extracting the canonical hostname
 * from a normalised `http:`/`https:` URL column without truncating IPv6 addresses
 * at the first colon. Matches `extractNormalizedHostname()` semantics.
 */
function buildHostnameSql(columnExpr: string): string {
  const authority = `split_part(split_part(split_part(regexp_replace(${columnExpr}, '^https?://', '', 'i'), '/', 1), '?', 1), '#', 1)`;
  const hostNoUser = `CASE WHEN position('@' IN ${authority}) > 0 THEN split_part(${authority}, '@', 2) ELSE ${authority} END`;
  return `CASE
    WHEN left(${hostNoUser}, 1) = '[' THEN lower(split_part(${hostNoUser}, ']', 1) || ']')
    WHEN split_part(${hostNoUser}, ':', 1) ~ '^\\d{1,3}(\\.\\d{1,3}){3}$' THEN split_part(${hostNoUser}, ':', 1)
    ELSE lower(regexp_replace(split_part(${hostNoUser}, ':', 1), '^www\\.', ''))
  END`;
}

/**
 * Deterministic, owner-scoped, RLS-enforced related-resource discovery.
 *
 * Execution model:
 * - Runs **two parameterised SELECT statements** inside one `REPEATABLE READ READ ONLY`
 *   user-scoped transaction (`withUserTransaction`) so source metadata, source tags,
 *   and candidate ranking observe a single consistent PostgreSQL MVCC snapshot.
 * - Zero N+1 queries; zero external AI, DNS, or network requests.
 *
 * Security & privacy invariants:
 * - Sets transaction-local `app.current_user_id` for `FORCE ROW LEVEL SECURITY`.
 * - Every CTE and join includes explicit `user_id = $1` predicates.
 * - Returns `null` if the source resource does not exist or belongs to another account.
 * - Excludes the source resource itself and archived resources.
 * - Processes account-private metadata locally and excludes personal notes from
 *   both keyword extraction and API projection.
 */
export async function listRelatedResources(
  pool: Pool,
  userId: string,
  sourceResourceId: string,
  requestedLimit: number = RELATED_RESOURCES_DEFAULT_LIMIT,
): Promise<RelatedResourcesResponse | null> {
  const safeLimit = Math.max(1, Math.min(RELATED_RESOURCES_MAX_LIMIT, Math.trunc(requestedLimit)));

  return withUserTransaction(
    pool,
    userId,
    async (client) => {
      // Statement 1: Load source metadata under explicit owner scope + FORCE RLS.
      const srcRes = await client.query<{
        id: string;
        category_id: string | null;
        normalised_url: string;
        user_title: string | null;
        user_description: string | null;
        extracted_title: string | null;
      }>(
        `SELECT r.id, r.category_id, r.normalised_url, r.user_title, r.user_description, e.extracted_title
         FROM app.resources r
         LEFT JOIN app.resource_extractions e
           ON e.user_id = r.user_id AND e.resource_id = r.id
         WHERE r.user_id = $1 AND r.id = $2`,
        [userId, sourceResourceId],
      );

      const src = srcRes.rows[0];
      if (!src) {
        return null;
      }

      const keywords = extractSourceKeywordTokens([
        src.user_title,
        src.user_description,
        src.extracted_title,
      ]);
      // Safe OR-joined plain lexemes for PostgreSQL 'simple' tsquery (strictly parameterised).
      const tsQueryText = keywords.length > 0 ? keywords.join(" | ") : "";
      const sourceHostname = extractNormalizedHostname(src.normalised_url);
      const candHostSql = buildHostnameSql("r.normalised_url");

      // Statement 2: Score active owned candidates against the exact same MVCC snapshot.
      // Shared tags are pre-aggregated in one pass, and `tag_ids` array aggregation is
      // deferred until after `WHERE total_score > 0` and `LIMIT $6`.
      const { rows } = await client.query<RawRelatedRow>(
        `WITH src_tags AS (
           SELECT tag_id
           FROM app.resource_tags
           WHERE user_id = $1 AND resource_id = $2
         ),
         shared_tag_counts AS (
           SELECT rt.resource_id, count(*)::int AS shared_tag_count
           FROM app.resource_tags rt
           INNER JOIN src_tags st ON st.tag_id = rt.tag_id
           WHERE rt.user_id = $1 AND rt.resource_id <> $2
           GROUP BY rt.resource_id
         ),
         scored AS (
           SELECT
             r.id,
             r.original_url,
             r.normalised_url,
             r.user_title,
             e.extracted_title,
             r.category_id,
             r.is_favourite,
             r.status,
             r.progress_status,
             r.updated_at,
             COALESCE(stc.shared_tag_count, 0) AS shared_tag_count,
             ($4::uuid IS NOT NULL AND r.category_id = $4::uuid) AS same_category,
             ($3::text <> '' AND (${candHostSql}) = $3::text) AS same_domain,
             CASE
               WHEN $5::text <> '' THEN LEAST(
                 4.0,
                 round(
                   (ts_rank_cd(
                     to_tsvector(
                       'simple',
                       concat_ws(' ', COALESCE(r.user_title, ''), COALESCE(r.user_description, ''), COALESCE(e.extracted_title, ''))
                     ),
                     to_tsquery('simple', $5::text)
                   ) * 2.0)::numeric,
                   2
                 )
               )::double precision
               ELSE 0.0
             END AS keyword_score
           FROM app.resources r
           LEFT JOIN shared_tag_counts stc
             ON stc.resource_id = r.id
           LEFT JOIN app.resource_extractions e
             ON e.user_id = r.user_id AND e.resource_id = r.id
           WHERE r.user_id = $1
             AND r.id <> $2
             AND r.status = 'active'
         ),
         ranked AS (
           SELECT
             *,
             (
               (shared_tag_count * 4.0)
               + (CASE WHEN same_category THEN 3.0 ELSE 0.0 END)
               + (CASE WHEN same_domain THEN 2.0 ELSE 0.0 END)
               + keyword_score
             )::double precision AS total_score
           FROM scored
         ),
         top_n AS (
           SELECT
             id,
             original_url,
             normalised_url,
             user_title,
             extracted_title,
             category_id,
             is_favourite,
             status,
             progress_status,
             updated_at,
             shared_tag_count,
             same_category,
             same_domain,
             keyword_score,
             total_score
           FROM ranked
           WHERE total_score > 0
           ORDER BY total_score DESC, updated_at DESC, id DESC
           LIMIT $6
         )
         SELECT
           t.id,
           t.original_url,
           t.normalised_url,
           t.user_title,
           t.extracted_title,
           t.category_id,
           COALESCE(
             (SELECT array_agg(rt2.tag_id ORDER BY rt2.tag_id)
              FROM app.resource_tags rt2
              WHERE rt2.user_id = $1 AND rt2.resource_id = t.id),
             ARRAY[]::uuid[]
           ) AS tag_ids,
           t.is_favourite,
           t.status,
           t.progress_status,
           t.updated_at,
           t.shared_tag_count,
           t.same_category,
           t.same_domain,
           t.keyword_score,
           t.total_score
         FROM top_n t
         ORDER BY t.total_score DESC, t.updated_at DESC, t.id DESC`,
        [userId, sourceResourceId, sourceHostname, src.category_id, tsQueryText, safeLimit],
      );

      const items: RelatedResourceItem[] = rows.map((row) => {
        const matchReasons: RelatedMatchReason[] = [];
        if (row.shared_tag_count > 0) matchReasons.push("shared_tags");
        if (row.same_category) matchReasons.push("same_category");
        if (row.same_domain) matchReasons.push("same_domain");
        if (row.keyword_score > 0) matchReasons.push("shared_keywords");

        return {
          id: row.id,
          originalUrl: row.original_url,
          normalisedUrl: row.normalised_url,
          title: row.user_title,
          extractedTitle: row.extracted_title ?? null,
          categoryId: row.category_id,
          tagIds: row.tag_ids,
          isFavourite: row.is_favourite,
          status: row.status,
          progressStatus: row.progress_status,
          updatedAt: row.updated_at.toISOString(),
          score: Number(row.total_score.toFixed(2)),
          sharedTagCount: row.shared_tag_count,
          matchReasons,
        };
      });

      return {
        sourceResourceId,
        method: "deterministic_metadata_and_lexical",
        items,
      };
    },
    { isolationLevel: "REPEATABLE READ", readOnly: true },
  );
}
