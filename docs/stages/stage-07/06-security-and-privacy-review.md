# Stage 07 — Security and Privacy Review

## 1. Threat Mitigations

| Risk                                     | Control Implemented                                                                                                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SQL injection via `q`, `sort`, or `LIKE` | 100% parameterized SQL; fixed `ORDER BY` allowlist; `escapeLikeLiteral` with explicit `ESCAPE '\'`.                                                                                   |
| Cross-account data leakage               | PostgreSQL RLS + explicit `user_id` predicate on all resource, tag, and note lookups.                                                                                                 |
| Cross-account / stale cursor probing     | v2 cursor binds `computeSearchContextFingerprint` (including `user_id`, canonical `q`, filters, date bounds, timezone, sort); deleted/mismatched anchors return `400 INVALID_CURSOR`. |
| Search query leakage via logs / errors   | Raw `?q=` never logged by Fastify or echoed in validation errors; verified in `apps/api/src/search.integration.test.ts`.                                                              |
| Search query leakage via URL / Referer   | `<meta name="referrer" content="no-referrer" />`; `location.search` stripped on `/sign-in?returnTo=...`; cursors never stored in browser URLs.                                        |
| Cursor information disclosure            | v2 cursor stores only fingerprint hash + sort tie-breaker UUID/timestamp; zero raw `q`, title, or URL inside cursor.                                                                  |
| ReDoS / resource exhaustion              | Bounded `q` (200 code points, 800 UTF-8 bytes, 20 terms), max 20 tags, `limit <= 50`, `SET LOCAL statement_timeout = 3000`, `gcTime: 2 * 60_000`.                                     |
| Ambiguous / invalid filter inputs        | Strict Zod schema rejects unknown params, invalid UUIDs, reversed date ranges, and non-boolean `isFavourite` strings.                                                                 |

## 2. Preserved Security Baseline

- Better Auth session architecture and accepted `S3-39` exception remain unchanged.
- CSRF/Origin checks, rate limiting, optimistic concurrency, advisory-lock credential coordination, and least-privilege PostgreSQL roles remain untouched.
- Review archive exclusion guard (`scripts/review-archive.mjs`) preserves all fail-closed rules against `.env*`, credentials, dumps, and local artifacts.
