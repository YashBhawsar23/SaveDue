# Stage 07 — API Contract and Validation

## 1. `GET /api/resources` Query Parameters

All query parameters are strictly validated by `listResourcesQuerySchema` (unknown parameters rejected with HTTP 400):

| Parameter          | Type / Format             | Bounds / Values                                                            | Default    |
| ------------------ | ------------------------- | -------------------------------------------------------------------------- | ---------- |
| `q`                | string                    | max 200 code points, 800 UTF-8 bytes, 20 terms                             | omitted    |
| `categoryId`       | UUID or `"uncategorised"` | valid UUID or literal `"uncategorised"`                                    | omitted    |
| `tagIds`           | comma-separated UUIDs     | max 20 unique UUIDs (AND semantics)                                        | omitted    |
| `status`           | enum                      | `"active"` \| `"archived"`                                                 | omitted    |
| `isFavourite`      | strict boolean string     | `"true"` \| `"false"`                                                      | omitted    |
| `processingStatus` | enum                      | `"manual"`                                                                 | omitted    |
| `savedFrom`        | calendar date             | `YYYY-MM-DD` (`1970-01-01`..`2100-12-31`), must be `<= savedTo`            | omitted    |
| `savedTo`          | calendar date             | `YYYY-MM-DD` (`1970-01-01`..`2100-12-31`), must be `>= savedFrom`          | omitted    |
| `sort`             | enum                      | `"newest"` \| `"oldest"` \| `"updated"` \| `"title-asc"` \| `"title-desc"` | `"newest"` |
| `limit`            | integer                   | `1`–`100`                                                                  | `25`       |
| `cursor`           | opaque string             | v2 context-bound cursor (or v1 on default `newest` list)                   | omitted    |

> **Dictionary endpoints (`/api/categories`, `/api/tags`):** Accept **only** legacy v1 `{ c, i }` timestamp cursors via `decodeDictionaryCursor()`. Any v2 resource cursor (including title-sort anchor cursors) is rejected with HTTP `400 INVALID_CURSOR`.

> **Date boundary semantics:** Start boundaries (`savedFrom`) are inclusive at the earliest UTC instant whose local calendar date in the user's IANA timezone is `>= savedFrom`. End boundaries (`savedTo`) are exclusive at the earliest UTC instant of `nextCalendarDate(savedTo)` via `localDateExclusiveEndToUtc()`, supporting `2100-12-31` cleanly (`2101-01-01` exclusive sentinel). Ambiguous midnights resolve to the earliest instant; skipped midnights resolve to the first valid instant of the requested day; completely skipped days (e.g. `Pacific/Apia` `2011-12-30`) produce an empty interval.

> **Search term semantics:** Queries containing standalone pure-punctuation tokens alongside valid searchable words (e.g. `"OWASP ! security"`) skip those punctuation-only tokens during lexical matching so valid sibling terms still match. Queries containing only punctuation/whitespace return an empty list immediately.

## 2. Error Handling & Responses

- **400 Bad Request (`VALIDATION_ERROR`):** Unknown params, invalid UUIDs, invalid dates, out-of-range dates, reversed `savedFrom > savedTo`, non-boolean `isFavourite`, oversized `q` or `tagIds`. Raw `q` is never echoed back.
- **400 Bad Request (`INVALID_CURSOR`):** Tampered cursor, mismatched search/filter/sort/timezone context fingerprint, cross-account cursor, deleted title-sort anchor, or v2 cursor supplied to dictionary routes.
- **401 Unauthorized:** Missing or invalid session cookie.
- **200 OK:** `{ items, nextCursor }` with strict user isolation (never includes private `note` bodies or search vectors).

## 3. OpenAPI Documentation

The OpenAPI description for `GET /api/resources` in `apps/api/src/resources-routes.ts` was updated to reflect full-text search, filters, date ranges, sorting, and context-bound keyset pagination.
