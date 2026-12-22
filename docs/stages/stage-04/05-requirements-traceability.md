# Stage 04 — Requirements & Acceptance Criteria Traceability Matrix

- **Stage:** Stage 04 (Core Link and Resource Management) + Stage 04-R (Targeted Remediation)
- **Updated:** 2026-12-22
- **Note:** Functional requirements (`S4-01`–`S4-20`) and consolidated acceptance criteria (`CRIT-01`–`CRIT-68`) are mapped and totalled **separately** below. `CRIT-68` (remote push / PR / post-merge GitHub Actions CI) remains `NOT VERIFIED` until commit and push are authorised.

---

## 1. Functional Requirements (`S4-01`–`S4-20`)

| ID      | Functional Requirement                                             | Implementation Location                               | Verification Evidence                                                                    | Status |
| ------- | ------------------------------------------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------ |
| `S4-01` | Save a resource using only a valid URL                             | `resources-routes.ts`, `resources.ts`                 | `resources.integration`: URL-only `POST /api/resources` returns `201`                    | PASS   |
| `S4-02` | Derive ownership strictly from server-side authentication context  | `resources-routes.ts`, `resources-repo.ts`            | Auth matrix + `.strict()` Zod rejects client `userId` (`400`)                            | PASS   |
| `S4-03` | Save succeeds independently of external network or AI availability | `resource-url.ts`, `resources-routes.ts`              | `globalThis.fetch` spy confirms zero outbound calls                                      | PASS   |
| `S4-04` | Persist `original_url` and `normalised_url` separately             | `0004_core_resources.sql`, `resources-repo.ts`        | Integration test asserts distinct stored & returned values                               | PASS   |
| `S4-05` | Deterministic syntactic URL validation and normalisation           | `packages/shared/src/resource-url.ts`                 | `resource-url.test.ts` + `resources.integration` Stage 04-R bypass matrix                | PASS   |
| `S4-06` | Duplicate detection scoped strictly within the same user           | `uq_resources_user_normalised_url`, `createResource`  | Equivalent URL returns `409 RESOURCE_DUPLICATE` with owner-scoped ID                     | PASS   |
| `S4-07` | Concurrent duplicate saves yield strictly one persisted row        | `createResource` (`app.users FOR UPDATE` + `ON CONF`) | 12× concurrent duplicate burst → `1` `201` + `11` `409`                                  | PASS   |
| `S4-08` | Different users can independently save the exact same URL          | `uq_resources_user_normalised_url (user_id, url)`     | User A & User B both receive `201` on identical URL                                      | PASS   |
| `S4-09` | Retrieve an individual owned resource                              | `GET /api/resources/:resourceId`                      | `200` for owner; indistinguishable `404` for other user or missing ID                    | PASS   |
| `S4-10` | Bounded, deterministic resource listing (keyset pagination)        | `GET /api/resources`, `listResources`                 | Default `25`, max `100`, `created_at DESC, id DESC` tie-breaker test                     | PASS   |
| `S4-11` | Edit saved URL and supported user-authored fields                  | `PATCH /api/resources/:resourceId`, `updateResource`  | URL update, unique collision `409`, version increment, same-target/swap concurrency      | PASS   |
| `S4-12` | Optional manual title and description (trim, clear with `null`)    | `user_title`, `user_description`, `resources.ts`      | Optional create, trim, explicit `null` clear, inert script-like text, surrogate check    | PASS   |
| `S4-13` | Favourite and unfavourite independently of archive status          | `is_favourite`                                        | Toggled via `PATCH` independently of `status`                                            | PASS   |
| `S4-14` | Archive resources with consistent `archived_at` timestamp          | `status = 'archived'`, `chk_resources_archived_at`    | Archive sets `archived_at`; repeated archive is a safe no-op                             | PASS   |
| `S4-15` | Restore archived resources without losing metadata                 | `status = 'active'`, `archived_at = NULL`             | Preserves title, description, favourite state                                            | PASS   |
| `S4-16` | Permanently delete individual owned resources                      | `DELETE /api/resources/:resourceId`, `deleteResource` | Idempotent empty `204` on delete, repeat, and cross-user target (leaves target intact)   | PASS   |
| `S4-17` | Remove all owned resources when user account is deleted            | `ON DELETE CASCADE` + canonical owner lock            | Real post-`DELETE` mid-tx cascade rollback test + successful delete + re-register empty  | PASS   |
| `S4-18` | Separate user lifecycle status from processing status              | `status` (`active`/`archived`) vs `processing_status` | Separate columns + DB `CHECK` constraints (`manual` only in Stage 04)                    | PASS   |
| `S4-19` | Clearly identify user-authored metadata ownership                  | `user_title`, `user_description`, OpenAPI docs        | Documented in DB schema, API projection, and OpenAPI descriptions                        | PASS   |
| `S4-20` | Reject client-supplied system, ownership, AI, and deferred fields  | `.strict()` Zod request schemas                       | Rejects `userId`, `id`, `version`, `processingStatus`, `ai*`, `notes`, `tags`, `reminde` | PASS   |

### Functional Requirements Totals (`S4-01`–`S4-20`)

- **Total:** `20`
- **PASS:** `20`
- **PARTIAL:** `0`
- **FAIL:** `0`
- **NOT VERIFIED:** `0`
- **NOT APPLICABLE:** `0`

---

## 2. Consolidated Acceptance Criteria (`CRIT-01`–`CRIT-68`)

| ID        | Acceptance Criterion                                                                   | Evidence / Control                                                                      | Status       |
| --------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------ |
| `CRIT-01` | Approved Stage 01–03 baselines preserved (`main` `2804644`, branch `feature-testing`)  | Git branch/log check; zero resets or rewrites                                           | PASS         |
| `CRIT-02` | Migrations `0001`–`0003` remain unmodified                                             | `git status` shows only additive `0004_core_resources.sql`                              | PASS         |
| `CRIT-03` | Mandatory ₹0 (\$0)/month constraint (`NFR-COST-001`) preserved                         | Zero paid APIs, Redis, caches, or external services introduced                          | PASS         |
| `CRIT-04` | Zero new production or dev dependencies added                                          | `package.json` / `package-lock.json` dependencies unchanged                             | PASS         |
| `CRIT-05` | No Stage 05+ features (categories, tags, notes, AI, extraction, reminders) implemented | Scope check across migrations, routes, and schemas                                      | PASS         |
| `CRIT-06` | `app.resources` created strictly in `app` schema via additive migration `0004`         | `packages/database/migrations/0004_core_resources.sql`                                  | PASS         |
| `CRIT-07` | Migration `0004` applies cleanly on dev and test databases and is idempotent           | `db:migrate` + re-run + `db:migrate:test` (`pending: []`)                               | PASS         |
| `CRIT-08` | Migration `0004` rolls back and reapplies cleanly on disposable test database          | `db-migrate.mjs down --target=test` + `up --target=test` verified (dev DB untouched)    | PASS         |
| `CRIT-09` | Development database (`saved_resources_dev`) untouched by test/rollback activity       | Dev DB isolation check (`0` dev users/resources, `stage-04` active)                     | PASS         |
| `CRIT-10` | `app.resources` enforces `NOT NULL` and `CHECK` constraints on URLs, lengths, status   | `0004_core_resources.sql` constraints verified on PG `18.6`                             | PASS         |
| `CRIT-11` | `archived_at` consistency constraint (`active` ↔ `NULL`, `archived` ↔ `NOT NULL`)      | `chk_resources_archived_at_consistency`                                                 | PASS         |
| `CRIT-12` | Millisecond-precision UTC timestamps (`timestamptz(3)`) prevent cursor loss            | `0004_core_resources.sql` + lossless cursor codec tests                                 | PASS         |
| `CRIT-13` | `app.resources` uses `ENABLE` and `FORCE ROW LEVEL SECURITY`                           | `pg_class` verification (`relrowsecurity=true`, `relforcerowsecurity=true`)             | PASS         |
| `CRIT-14` | All 4 RLS policies (`SELECT`, `INSERT`, `UPDATE`, `DELETE`) use `app.current_user_id`  | `0004_core_resources.sql` + `pg_policies` count = `4`                                   | PASS         |
| `CRIT-15` | `PUBLIC` revoked; explicit DML grants only to runtime roles (no broad defaults)        | `REVOKE ALL FROM PUBLIC` + explicit `GRANT` block in `0004`                             | PASS         |
| `CRIT-16` | Unset `app.current_user_id` returns `0` rows and rejects `INSERT` (`42501`)            | Direct runtime-role test in `resources.integration.test.ts`                             | PASS         |
| `CRIT-17` | Direct cross-user `INSERT` fails RLS `WITH CHECK` (`42501`)                            | Added in Stage 04-R `resources.integration.test.ts`                                     | PASS         |
| `CRIT-18` | Direct cross-user `UPDATE` affects `0` rows; ownership transfer fails (`42501`)        | Added in Stage 04-R `resources.integration.test.ts`                                     | PASS         |
| `CRIT-19` | Direct cross-user `DELETE` affects `0` rows under RLS                                  | Direct runtime-role test in `resources.integration.test.ts`                             | PASS         |
| `CRIT-20` | Runtime role denied `DISABLE ROW LEVEL SECURITY` and `ALTER POLICY` (`42501`)          | Added in Stage 04-R `resources.integration.test.ts`                                     | PASS         |
| `CRIT-21` | Connection pool reuse (`poolMax: 1`) preserves same PID with zero context leakage      | Fixed `poolMax: 1` check: `pidA === pidB`, `0` rows after commit & rollback             | PASS         |
| `CRIT-22` | `app.users.id` char vs byte btree limit accurately documented and tested               | Tested 128-char ASCII (`128 B`) + 128-char 4-byte UTF-8 (`512 B`) + `2048 B` random URL | PASS         |
| `CRIT-23` | `original_url` and `normalised_url` enforce `2048` UTF-8 byte cap                      | `resource-url.test.ts` exact `2048`/`2049` & multibyte tests + DB `octet_length` check  | PASS         |
| `CRIT-24` | Only `http://` and `https://` accepted; `javascript:`, `data:`, `file:`, `ftp:` denied | `resource-url.test.ts` + API test                                                       | PASS         |
| `CRIT-25` | Relative, protocol-relative, missing-scheme, embedded-credential URLs rejected         | `resource-url.test.ts`                                                                  | PASS         |
| `CRIT-26` | Percent-encoded, fullwidth, trailing-dot, hex, octal, shorthand IPv4 bypasses rejected | Stage 04-R `FIX-S4R-01` unit & API tests (all 8 independent repros blocked)             | PASS         |
| `CRIT-27` | Canonical dotted-decimal IPv4 (`192.0.2.1`, `127.0.0.1`) accepted syntactically only   | Documented as syntactic save, NOT SSRF-safe; Stage 09 handles fetch safety              | PASS         |
| `CRIT-28` | Valid IPv6 addresses supported; empty ports (`example.com:/`, `[::1]:/`) rejected      | Stage 04-R `FIX-S4R-01` unit & API tests                                                | PASS         |
| `CRIT-29` | Malformed DNS labels (`example..com`, `.a.com`, `-a.com`, `a-.com`, >63) rejected      | Stage 04-R `hasValidDomainLabels()` unit & API tests                                    | PASS         |
| `CRIT-30` | Valid IDNs (`münchen.de`, `日本語.jp`) accepted and Punycode-normalised                | `resource-url.test.ts` + API test                                                       | PASS         |
| `CRIT-31` | Malformed percent escapes (`%zz`, `abc%`, `%2`, `%2g`) rejected; valid `%XX` preserved | Stage 04-R `MALFORMED_PERCENT_ESCAPE_RE` tests                                          | PASS         |
| `CRIT-32` | Unpaired UTF-16 surrogates rejected in URL, title, and description                     | Stage 04-R `hasUnpairedSurrogate()` tests (valid emoji pairs accepted)                  | PASS         |
| `CRIT-33` | Forbidden control chars rejected before trimming ordinary surrounding ASCII spaces     | Stage 04-R pre-trim `hasControlChars()` tests                                           | PASS         |
| `CRIT-34` | Normalisation is deterministic and idempotent                                          | `resource-url.test.ts` double-normalisation assertions                                  | PASS         |
| `CRIT-35` | Conservative policy preserves scheme, `www.`, non-default port, path case, query, frag | `resource-url.test.ts` distinction assertions                                           | PASS         |
| `CRIT-36` | Zero DNS resolution, HTTP requests, or SSRF probing during save validation             | `globalThis.fetch` spy + pure browser-safe `resource-url.ts`                            | PASS         |
| `CRIT-37` | `POST /api/resources` returns `201` with `Cache-Control: no-store`                     | `resources.integration.test.ts`                                                         | PASS         |
| `CRIT-38` | Duplicate creation (including against archived rows) returns `409 RESOURCE_DUPLICATE`  | `resources.integration.test.ts` (never silently restores archived rows)                 | PASS         |
| `CRIT-39` | `PATCH` enforces `expectedVersion` (`409 RESOURCE_VERSION_CONFLICT` on stale edit)     | `resources.integration.test.ts` + concurrent edit race (`[200, 409]`)                   | PASS         |
| `CRIT-40` | Repeated no-op `PATCH` (e.g. archive already-archived) keeps `version` & `archived_at` | `resources.integration.test.ts`                                                         | PASS         |
| `CRIT-41` | `updateResource` savepoint protects transaction on `23505` URL collision               | `SAVEPOINT sp_resource_update` in `resources-repo.ts`                                   | PASS         |
| `CRIT-42` | Canonical owner lock (`app.users FOR UPDATE`) on create, update, and delete            | Stage 04-R `FIX-S4R-02` in `resources-repo.ts`                                          | PASS         |
| `CRIT-43` | Concurrent same-target URL updates yield `1` `200` + `1` `409` (zero `500`)            | Stage 04-R `resources.integration.test.ts`                                              | PASS         |
| `CRIT-44` | Concurrent URL exchange (`A↔B`) produces safe `[409, 409]` (zero deadlock / `500`)     | Stage 04-R `resources.integration.test.ts` + pre-fix empirical probe                    | PASS         |
| `CRIT-45` | Concurrent `create` vs `update` same URL yields strictly one winner (zero `500`)       | Stage 04-R `resources.integration.test.ts`                                              | PASS         |
| `CRIT-46` | Concurrent `update` vs `delete` yields `[200, 404]` + `204` (zero `500`)               | `resources.integration.test.ts`                                                         | PASS         |
| `CRIT-47` | Lock contention (`55P03`/`40P01`) maps narrowly to retryable `503` + `Retry-After: 1`  | Stage 04-R `resources-routes.ts` + proxy-pool fault test                                | PASS         |
| `CRIT-48` | Concurrent `create` (below quota) vs account delete yields `[201, 401]`, `0` survivors | Stage 04-R `resources.integration.test.ts`                                              | PASS         |
| `CRIT-49` | Real post-`DELETE` mid-tx cascade rollback restores account, prefs, session, resources | Stage 04-R `FIX-S4R-04` (`cascadeObservedZeroInsideTx === true`)                        | PASS         |
| `CRIT-50` | Re-registering deleted email creates new `user_id` with empty resource library         | Stage 04-R `FIX-S4R-04` `resources.integration.test.ts`                                 | PASS         |
| `CRIT-51` | Missing, revoked, expired, and absolute-expired sessions return `401` on all 5 routes  | Stage 04-R `FIX-S4R-03` auth matrix across all 5 endpoints                              | PASS         |
| `CRIT-52` | Unverified user with valid session cookie returns `403` on all 5 routes                | Stage 04-R `FIX-S4R-03` (`email_verified = false` DB fixture)                           | PASS         |
| `CRIT-53` | Invalid `Origin` rejected with `403` on all 3 mutating routes (`POST`/`PATCH`/`DEL`)   | `resources.integration.test.ts`                                                         | PASS         |
| `CRIT-54` | Cross-account cursor submission never leaks another user's resources                   | Stage 04-R `FIX-S4R-03` (`listBWithCursorA`)                                            | PASS         |
| `CRIT-55` | Cross-user `GET`/`PATCH` return `404` indistinguishable from nonexistent UUID          | Stage 04-R `FIX-S4R-03` error-body equality assertions                                  | PASS         |
| `CRIT-56` | Invalid, malformed, oversized, extra-field pagination cursors rejected with `400`      | `resources-unit.test.ts` + API test                                                     | PASS         |
| `CRIT-57` | Configurable per-user save quota (`RESOURCE_QUOTA_PER_USER=1000`) enforced atomically  | `6×` race at boundary → `2` `201` + `4` `429`; delete reclaims slot                     | PASS         |
| `CRIT-58` | Both read and write durable PG rate limits enforced despite spoofed `X-Forwarded-For`  | Stage 04-R `FIX-S4R-03` read (`429`) + write (`429`) spoof tests                        | PASS         |
| `CRIT-59` | Normal request logging enabled emits template routes with zero secret/PII/ID leaks     | Stage 04-R `disableRequestLogging: false` Pino stream canary + DB error canary test     | PASS         |
| `CRIT-60` | OpenAPI (`/openapi.json`) accurately documents all 5 `/api/resources` operations       | `api.test.ts` + `resources.integration.test.ts`                                         | PASS         |
| `CRIT-61` | Readiness marker advances to `stage-04` and fails closed on unsatisfied requirement    | `health.ts` + `resources.integration.test.ts` (`stage-04` ready, `stage-03` not ready)  | PASS         |
| `CRIT-62` | Bounded 10,000-row benchmark + `EXPLAIN (ANALYZE, BUFFERS)` + owner-lock latency check | Stage 04 `10,000`-row benchmark + Stage 04-R owner-lock 30-sample benchmark             | PASS         |
| `CRIT-63` | Full quality gates (`format:check`, `lint`, `typecheck`, unit tests, `build`) pass     | `npm run check` exit `0`                                                                | PASS         |
| `CRIT-64` | Dependency audit reports zero vulnerabilities                                          | `npm audit` exit `0` (`0` vulnerabilities)                                              | PASS         |
| `CRIT-65` | Existing Stages 01–03 integration, E2E/axe/contrast/renewal, and worker smoke pass     | Full `test:integration`, `test:e2e`, `dev:worker` exit `0`                              | PASS         |
| `CRIT-66` | Web bundle stays isolated from server/DB code and secrets                              | `WEB_BUNDLE_SECRET_HITS=0`, `apps/web` JS unchanged                                     | PASS         |
| `CRIT-67` | All 14 listed docs, `ADR-0015`, Stage 04 reports, and clean review zip completed       | Updated docs + `saved-resources-stage-04-r-review.zip` + SHA-256 verification           | PASS         |
| `CRIT-68` | Remote push, PR, and post-merge GitHub Actions CI pass for Stage 04                    | Pending project-owner authorisation to commit and push                                  | NOT VERIFIED |

### Consolidated Acceptance Criteria Totals (`CRIT-01`–`CRIT-68`)

- **Total:** `68`
- **PASS:** `67`
- **PARTIAL:** `0`
- **FAIL:** `0`
- **NOT VERIFIED:** `1` (`CRIT-68` — remote CI pending authorised push)
- **NOT APPLICABLE:** `0`
