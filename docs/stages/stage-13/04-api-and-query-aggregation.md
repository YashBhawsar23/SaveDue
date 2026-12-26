# Stage 13 — API and Query Aggregation

## 1. Endpoint Contract

- **Method & Path:** `GET /api/dashboard`
- **Registration:** `apps/api/src/dashboard-routes.ts`, registered inside `apps/api/src/resources-routes.ts` (keeps `apps/api/src/app.ts` untouched)
- **Authentication:** `requireVerifiedAuth` (401 anonymous, 403 unverified email)
- **Rate limiting:** `enforceRateLimit(request, reply, "res:read", auth.userId, readRule)`
- **Caching headers:** `Cache-Control: no-store`, `Pragma: no-cache`
- **OpenAPI:** Documented path `"/api/dashboard"` asserted in `apps/api/src/api.test.ts`
- **Runtime AI flag:** `serverAiAvailable = options.serverAiAvailable ?? process.env.AI_ENRICHMENT_ENABLED === "true"`
- **Preview bound:** `DASHBOARD_PREVIEW_LIMIT = 5`

## 2. Shared Schema Validation

Defined in `packages/shared/src/dashboard.ts` (`dashboardResponseSchema`, `dashboardSummarySchema`, `dashboardProcessingSchema`, `dashboardResourcePreviewSchema`, `dashboardReminderPreviewSchema`, `dashboardNotificationPreviewSchema`):

- Strict Zod objects and typed DTOs shared across API, database repo, and web client.
- Uses `z.literal("reminder_due")` matching Stage 12 `notifications-schemas.ts`.
- Verified in `packages/shared/src/dashboard.test.ts` (2/2 tests, 100% file coverage).

## 3. Bounded 5-Query Aggregation Plan

Inside `withConsistentReadOnlyUserTx()`, `getDashboardSnapshot()` executes **strictly 5** SQL data queries (excluding `BEGIN`, `set_config`, `COMMIT`):

| Query | Purpose                                                                                                                          | Bound                            |
| ----- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Q1    | Server clock, user preferences, summary counts, and non-conflated processing counts                                              | 1 row                            |
| Q2    | `recent` + `favourites` + `inbox` resource previews via `UNION ALL`                                                              | `LIMIT 5` per branch (≤ 15 rows) |
| Q3    | Processing attention items (queued/processing/failed/limited/quota-limited)                                                      | `LIMIT 5`                        |
| Q4    | `overdue` (`due_at <= server_time`, oldest first) + `upcoming` (`due_at > server_time`, soonest first) reminders via `UNION ALL` | `LIMIT 5` per branch (≤ 10 rows) |
| Q5    | Notifications (unread first, newest first)                                                                                       | `LIMIT 5`                        |

Query count (`sqlDataCount === 5`) is asserted directly in both `apps/api/src/dashboard.integration.test.ts` and the standalone benchmark script (`s13-bench.mjs`).

## 4. Client Fetch & Error Handling

- `apps/web/src/lib/dashboard-api.ts` calls protected `requestJson("/api/dashboard", { signal })` with session-context headers (`PROTECTED_API_PREFIXES` includes `"/api/dashboard"`).
- Validates the JSON response strictly at runtime against the shared schema.
- Stores zero dashboard data in `localStorage` or `sessionStorage`.
- `apps/web/vite.config.ts` dev proxy regex includes `dashboard`.
