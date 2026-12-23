# Stage 07 — Known Issues and Handover

## 1. Known Issues & Deferred Items

| ID       | Description                                                                                                                                    | Disposition                                                                                              |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| KI-S7-01 | `FR-SEARCH-004` semantic / vector search (`pgvector`, embeddings)                                                                              | Deferred to Stage 16 per roadmap                                                                         |
| KI-S7-02 | Upcoming-reminder sorting (`sort=reminder`)                                                                                                    | Deferred to Stage 11 when reminders exist                                                                |
| KI-S7-03 | Private-note / tag FTS at 1,000 rows runs on-the-fly (no GIN index)                                                                            | Accepted for Stage 07 under `NFR-COST-001` and write-amplification limits; monitor before evaluating GIN |
| KI-S7-04 | `S7-65` remote GitHub Actions CI                                                                                                               | `NOT VERIFIED` until project owner authorises commit and push                                            |
| KI-S7-05 | Browser history cannot be retroactively erased by client-side JavaScript; prior `/app?q=...` entries remain in the browser's own history stack | Mitigated with opaque `__srScope` isolation (fail-closed stripping on session switch/deep link)          |

## 2. Preserved Accepted Exceptions

- **`S3-39`:** Better Auth session-token storage exception formally accepted by the project owner on 2026-12-22; unchanged in Stage 07.

## 3. Client-Side Deep-Link & History Privacy Policy

- Authenticated `/app` history entries carry an opaque, non-reversible client-side marker (`__srScope`, derived from `userId` + `sessionId` via 64-bit hash — never a token, credential, or raw identifier).
- **Same-session refresh / Back / Forward:** `__srScope` matches the active session, so search URLs restore cleanly.
- **Account switch, cross-tab `signed-in`, or same-user re-login:** `__srScope` differs (new `session.id` on every sign-in), so `LibraryPage` blocks outgoing requests with the old query string, keeps the search input blank, and `replaceState`s back to `/app` with the current scope.
- **Unassociated deep links (e.g. pasted `/app?q=...` or bookmarked URL with no `__srScope`):** Fail-closed policy strips query parameters to `/app` so foreign links cannot silently execute another user's search in the current session.
- **Honest limitation:** JavaScript cannot retroactively delete prior browser history entries from disk/UI; users on shared devices should use separate browser profiles or private windows.

## 4. Restricted Private-Beta Live-Testing Prerequisites (`NFR-COST-001`)

Before exposing SaveDue to restricted private-beta testers at ₹0 / \$0 recurring expenditure (no deployment or provisioning has been performed during Stage 07-R):

1. **Email verification & password-reset delivery (fail-closed policy):**
   - Local outbox transport (`EMAIL_TRANSPORT=local-outbox`) MUST remain rejected in production (`NODE_ENV=production`).
   - Provision a verified, HTTPS-based transactional email provider with a genuine free quota (verify current provider terms before selecting; do not assume permanence), configure DKIM/SPF/DMARC sender domain records where applicable, and fail closed if email transport is unconfigured.
2. **Private-beta registration & access restrictions:**
   - Limit beta access using an explicit invite allowlist, reverse-proxy basic auth / access gate, or short-lived closed-registration control to prevent uninvited public signup spam and free-tier exhaustion.
3. **Secure cookies & same-origin deployment:**
   - Serve web and API over HTTPS behind a single public origin (or tightly configured proxy) so `Secure`, `HttpOnly`, `SameSite=Lax` cookies, CSRF Origin/Referer validation, and `APP_PUBLIC_ORIGIN` / `API_PUBLIC_ORIGIN` align strictly without wildcard CORS.
   - Verify trusted proxy configuration before relying on `X-Forwarded-For` for rate limiting.
4. **Managed PostgreSQL least-privilege role provisioning:**
   - Separate migrator role (DDL owner, migrations `0001`–`0006` only) from runtime role (no DDL, no superuser, no `BYPASSRLS`).
   - Verify `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` remain active on all user-owned application tables (`app.user_preferences`, `app.resources`, `app.categories`, `app.tags`, `app.resource_tags`, `app.personal_notes`).
   - Keep connection pool bounds conservative (`max` sized for free-tier limits and ~512 MB API RAM).
5. **Production runtime environment variables (names only — never commit values):**
   - Required API/runtime: `NODE_ENV`, `API_HOST`, `API_PORT`, `LOG_LEVEL`, `DATABASE_URL`, `BETTER_AUTH_SECRET`, `APP_PUBLIC_ORIGIN`, `API_PUBLIC_ORIGIN`, `TRUST_PROXY`, `EMAIL_TRANSPORT` (plus chosen provider API key / from-address variables once selected), `RESOURCE_QUOTA_PER_USER`, `CATEGORY_QUOTA_PER_USER`, `TAG_QUOTA_PER_USER`, `RESOURCE_RATE_LIMIT_WINDOW_SECONDS`, `RESOURCE_RATE_LIMIT_READ_MAX`, `RESOURCE_RATE_LIMIT_WRITE_MAX`, `BULK_WRITE_MAX`, `AUTH_RATE_LIMIT_ENABLED`, `AUTH_RATE_LIMIT_REGISTER_MAX`, `AUTH_RATE_LIMIT_SIGN_IN_MAX`, `AUTH_RATE_LIMIT_EMAIL_MAX`.
   - Required migration-only (never exposed to runtime API): `DATABASE_MIGRATION_URL`.
6. **Persistent storage & tested recovery:**
   - Confirm database persistence across restarts/redeployments (no ephemeral container filesystem).
   - Take and test a logical `pg_dump` / restore drill against a disposable database before storing real tester data.
7. **Logging & hosting access-log privacy risks for `?q=` URLs:**
   - Although the Fastify application never logs raw `?q=` parameters or echoes them in error bodies, **external reverse proxies, CDNs, load balancers, and hosting access logs frequently record full request URLs including query strings (`GET /api/resources?q=...`).**
   - Disable or redact query-string logging at the proxy/CDN layer if supported, avoid third-party analytics scripts that capture `location.search`, and inform private-beta testers of this residual limitation.
8. **Provider quotas & hard zero-spend safeguards:**
   - Enable billing caps / disable paid overage / avoid adding credit cards where possible so free-tier exhaustion fails closed (HTTP 429/503) rather than incurring charges.
   - Verify current terms, sleep/cold-start behaviour, RAM limits, and row/storage caps immediately prior to launch — do not assume any provider's free tier is permanent.
9. **Rollback & deployment compatibility:**
   - Take a verified backup prior to running migrations; test `0006` down/re-up on a disposable copy.
   - Keep `GET /ready` pinned to `stage-07` schema version so incompatible API versions fail readiness cleanly rather than serving corrupt state.
10. **Features explicitly unavailable until future stages:**
    - Background job queue / durable worker retries (Stage 08).
    - Automatic webpage metadata/content extraction (Stage 09).
    - AI descriptions, categorisation, tags, and deadline suggestions (Stage 10).
    - Reminders, snoozing, and upcoming-reminder sort (Stage 11).
    - In-app notifications and scheduled reminder emails (Stage 12).
    - Unified home dashboard (Stage 13), import/export & account data portability (Stage 14), browser extension (Stage 15), semantic/vector search (Stage 16).

## 5. Handover Gate

- All implementation changes remain **uncommitted** on `feature-testing` at baseline `65cb8c0`.
- **No** commit, push, merge, deployment, cloud provisioning, or Stage 08 work has been performed.
- Original Stage 07 archive preserved intact: `F:\saved-resources-stage-07-review.zip` (`SHA-256: 59b9d52aebb4ddd9eb020fdda4a2fd227ff01df19dc82374c9adab9690aa1f5b`).
- New Stage 07-R archive: `F:\saved-resources-stage-07-r-review.zip` (built and verified via `scripts/review-archive.mjs --stage 07-r`).
