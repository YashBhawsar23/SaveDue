# Development Roadmap

> **Governance Rule:** This project follows a strict **stage-gated development lifecycle** and a mandatory **₹0 (\$0) per month** zero-cost infrastructure constraint (`NFR-COST-001`; see [`docs/architecture/free-tier-deployment-strategy.md`](../architecture/free-tier-deployment-strategy.md)). Stages 01 (`95c2ac6`), 02 (`2e70f24`, PR #1), 03 (`2804644`, PR #2), 04 (`88478c6`, PR #4), 05 (`50108da`, PR #5), 06 (`65cb8c0`, PR #6), 07 (`9000965`, PR #7), 08 (`bc0246a`, PR #8), 09 (`6540d51`, PR #9), 10 (`720b6f5`, PR #10), 11 (`6a1b538`, PR #11), 12 (`0f17b8b`, PR #12), 13 (`d8dc78e`, PR #13), 13.1 (`d04bae7`, PR #14), 16 (`a5b5bf0`, PR #15), 17 (`66703bf`, PR #16), and 17.1 (`d0beea0`, PR #17) are approved and merged into `main`. Stages 14 and 15 are **DEFERRED** by the project owner. Stage 18 is implemented locally pending independent review.
>
> **Permanent Stage-Gate Requirement (Stages 03–20):** Every subsequent stage must evaluate zero-cost / free-tier feasibility, avoid mandatory paid dependencies, prevent unapproved recurring costs or automatic overages, and keep runtime design compatible with resource-constrained free hosting (~512 MB RAM backend target) without weakening security or isolation.

## Stage Summary

| Stage | Title                                                     | Status                                                                                   |
| ----- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 01    | Product Planning, Architecture and Engineering Foundation | **Approved (`95c2ac6`)**                                                                 |
| 02    | Backend Foundation and Database Infrastructure            | **Approved (`2e70f24`)**                                                                 |
| 03    | Authentication, Accounts and Data Isolation               | **Approved (`2804644`, feature `907c302`)**                                              |
| 04    | Core Link and Resource Management                         | **Approved (`88478c6`)**                                                                 |
| 05    | Categories, Tags, Notes and Resource Organisation         | **Approved (`50108da`, feature `0c180a7`)**                                              |
| 06    | Core Application UI and Design System                     | **Approved (`65cb8c0`, feature `79d9d78`)**                                              |
| 07    | Search, Filters, Sorting and Pagination                   | **Approved (`9000965`, feature `3e7cdbe`)**                                              |
| 08    | Durable Background Job Infrastructure                     | **Approved (`bc0246a`, PR #8)**                                                          |
| 09    | Secure Webpage Extraction                                 | **Approved (`6540d51`, PR #9)**                                                          |
| 10    | AI Enrichment and Intelligent Categorisation              | **Approved (`720b6f5`, PR #10)**                                                         |
| 11    | Reminders and Resource Lifecycle                          | **Approved (`6a1b538`, PR #11)**                                                         |
| 12    | Notification and Email Delivery                           | **Approved (`0f17b8b`, PR #12)**                                                         |
| 13    | Dashboard and Integrated User Experience                  | **Approved (`d8dc78e`, PR #13)**                                                         |
| 13.1  | Official Interactive Homepage                             | **Approved (`d04bae7`, PR #14)**                                                         |
| 14    | Import, Export and Data Portability                       | **DEFERRED** (future release)                                                            |
| 15    | Browser Extension                                         | **DEFERRED** (future release)                                                            |
| 16    | Advanced Intelligence and Semantic Search                 | **Approved (`a5b5bf0`, PR #15)**; semantic search deferred                               |
| 17    | Privacy, Security and Abuse Prevention Audit              | **Approved (`66703bf`, PR #16, feature `d780d81`)**                                      |
| 17.1  | Owner Administration and Privacy-Preserving Accounts      | **Approved (`d0beea0`, PR #17, feature `f1b9fe2`)**                                      |
| 18    | Performance, Accessibility and Quality Audit              | **Approved (`3ea9a07`, PR #18, feature `8d25a54`)**                                      |
| 19    | Production Infrastructure, CI/CD and Observability        | Gate A/B prepared locally (pending independent review; Gate C cloud setup pending owner) |
| 19.1  | Progressive Web App Implementation and Verification       | **Implemented & Hardened (`f2c3682`, `f50b47b`, `ce442e3`)**; physical devices pending   |
| 20    | Final Acceptance, Deployment and Launch                   | Completed locally pending independent review & owner sign-off (Private Beta Only)        |

---

## Stage Details

### Stage 01 — Product Planning, Architecture and Engineering Foundation

- **Objective:** Establish product requirements, architecture decisions, security baseline, workspace structure, minimal runnable web/API/worker foundations, testing infrastructure, and CI.
- **Scope:** Docs (PRD, roadmap, architecture, ADRs, domain model, quality attributes, threat model, privacy, testing, operations), npm workspace (`apps/web`, `apps/api`, `apps/worker`, `packages/shared`), strict TS/ESLint/Prettier, baseline tests, GitHub Actions CI.
- **Dependencies:** None.
- **Expected deliverables:** Complete repository skeleton, Stage 01 documents, passing local checks, Stage 01 reports and traceability matrix.
- **Quality gates:** `format:check`, `lint`, `typecheck`, `test`, `test:coverage`, `build`, `check`, dependency audit review, secret hygiene check.
- **Acceptance criteria:** See `docs/stages/stage-01/05-requirements-traceability.md`.
- **Explicit exclusions:** Auth, database schemas/migrations, CRUD, fetching, AI, job queues, reminders, email, search, extension, billing, branding, production deployment.
- **Completion status:** Approved (`95c2ac6`).

### Stage 02 — Backend Foundation and Database Infrastructure

- **Objective:** Introduce PostgreSQL connectivity, Drizzle ORM (or verified alternative), versioned migrations, least-privilege DB roles, and API readiness checks.
- **Scope:** DB config, migration runner, initial health vs. readiness endpoints, local PostgreSQL setup instructions, DB integration test harness.
- **Dependencies:** Stage 01 approval.
- **Deliverables:** Schema tooling, migration workflow, integration test harness, updated ADRs.
- **Quality gates:** Clean migration up/re-apply, readiness reflects DB state, integration tests pass against real PostgreSQL.
- **Acceptance criteria:** Reproducible DB setup and passing real-DB integration tests with least-privilege roles.
- **Exclusions:** User accounts, resource tables, auth flows, job queues.
- **Completion status:** Approved and merged into `main` (`2e70f24`, feature commit `d0707e6`, CI passing; `pg@8.23.1`, `node-pg-migrate@9.0.1`, PostgreSQL 18.6 isolated cluster, least-privilege roles, `GET /ready`, OpenAPI/Zod validation, real DB integration tests, CI service container).

### Stage 03 — Authentication, Accounts and Data Isolation

- **Objective:** Implement user registration, login/logout, email verification, password reset, session management, user preferences, account deletion, and strict data isolation (including RLS evaluation).
- **Scope:** Better Auth integration, local dev email outbox adapter, profile/timezone API, account deletion flow, cross-account isolation tests.
- **Dependencies:** Stage 02 approval.
- **Deliverables:** Auth endpoints, session middleware, account UI, RLS/ownership policies, negative isolation test suite.
- **Quality gates:** Auth abuse/token expiry tests, CSRF/origin protection, cross-account access denied tests.
- **Acceptance criteria:** Verified end-to-end account lifecycle and strict user-level isolation.
- **Exclusions:** Resource CRUD, AI, reminders, social OAuth (unless separately approved).
- **Completion status:** Approved and merged into `main` (`2804644`, feature `907c302`; `better-auth@1.7.31`, `kysely@0.29.10`, migration `0003_auth_and_user_preferences`, `FORCE ROW LEVEL SECURITY` on `app.user_preferences`, local dev email outbox, advisory-lock credential mutation coordination, `S3-39` exception formally accepted by project owner on 2026-12-22).

### Stage 04 — Core Link and Resource Management

- **Objective:** Implement URL-first resource creation, manual editing, URL normalisation, per-user duplicate detection, favourite/archive/restore/delete, and user-vs-AI field separation.
- **Scope:** Resource schema/migrations (`0004_core_resources.sql`), REST API (`/api/resources`, OpenAPI), Zod schemas, unit and DB integration tests.
- **Dependencies:** Stage 03 approval.
- **Deliverables:** Resource CRUD endpoints, duplicate detection, lifecycle state rules, Stage 04-R remediation report.
- **Quality gates:** Strict URL validation, cross-account isolation + RLS, optimistic concurrency, canonical owner lock ordering, idempotent deletion, zero dependency on AI/fetching.
- **Acceptance criteria:** Resources persist instantly with only a URL and stay isolated per user.
- **Exclusions:** Webpage fetching, AI enrichment, reminders, full-text search.
- **Completion status:** Approved (`88478c6`).

### Stage 05 — Categories, Tags, Notes and Resource Organisation

- **Objective:** Add custom categories, tags, resource-tag associations, private notes, and bulk resource organisation operations.
- **Scope:** Migrations, CRUD APIs, ownership invariants, bulk operation transaction safety and limits.
- **Dependencies:** Stage 04 approval.
- **Deliverables:** Category/tag/note APIs, bulk action endpoints, tests.
- **Quality gates:** Cross-account tag/category linking forbidden; bulk limits enforced.
- **Acceptance criteria:** Users organise resources cleanly with strict ownership guarantees.
- **Exclusions:** AI-assigned tags/categories, semantic clustering.
- **Completion status:** Approved and merged into `main` (`50108da`, feature `0c180a7`, PR #5).

### Stage 06 — Core Application UI and Design System

- **Objective:** Build the accessible, responsive application shell, design tokens, reusable UI primitives, routing, and TanStack Query integration for resource management.
- **Scope:** Navigation, resource list/detail/edit views, category/tag/note UI, loading/empty/error states, Playwright + axe-core smoke suite.
- **Dependencies:** Stage 05 approval.
- **Deliverables:** Working responsive web UI for accounts and resources.
- **Quality gates:** Keyboard navigation, focus management, mobile viewport tests, automated axe checks.
- **Acceptance criteria:** Full core save/organise workflow works across desktop and mobile viewports.
- **Exclusions:** Marketing site, AI UI, reminders, browser extension.
- **Completion status:** Approved and merged into `main` (`65cb8c0`, feature `79d9d78`, PR #6; CI #21, #22, #23 PASS; see `docs/stages/stage-06/` and `docs/design/design-system.md`).

### Stage 07 — Search, Filters, Sorting and Pagination

- **Objective:** Implement PostgreSQL full-text search across title, description, URL, private notes, and tags with filters, sorting, and deterministic pagination.
- **Scope:** Search vector/indexes, query builder with parameterised SQL, UI search/filter bar, URL query sync.
- **Dependencies:** Stage 06 approval.
- **Deliverables:** Search API, DB indexes, filter/sort UI, performance baseline tests.
- **Quality gates:** SQL injection immunity, cross-account isolation, stable pagination on ties.
- **Acceptance criteria:** Accurate, fast, user-isolated search and filtering.
- **Exclusions:** Semantic/vector search (`pgvector`).
- **Completion status:** Approved and merged into `main` (`9000965`, feature `3e7cdbe`, PR #7; see `docs/stages/stage-07/` and `docs/decisions/0018-postgresql-search-and-pagination.md`).

### Stage 08 — Durable Background Job Infrastructure

- **Objective:** Replace the Stage 01 worker smoke mode with a PostgreSQL-backed durable job queue supporting retries, leases, graceful shutdown, and **bounded batch execution compatible with free-tier scheduled triggers** (avoiding mandatory always-on paid worker hosting).
- **Scope:** Final queue ADR, job tables, claim/heartbeat/retry/dead-letter logic, authenticated batch-execution trigger evaluation (e.g. Cloudflare Workers Cron Triggers or equivalent free scheduler), suspension recovery, overdue reminder reconciliation design, crash-recovery tests.
- **Dependencies:** Stage 04 approval (and Stage 07 for linear sequence).
- **Deliverables:** Queue library/module, worker loop, job status inspection, recovery tests.
- **Quality gates:** Idempotency, bounded retries, stale-lease reclamation, clean SIGTERM shutdown.
- **Acceptance criteria:** Jobs survive worker crashes and execute reliably without duplicates.
- **Exclusions:** Webpage extraction logic, AI API calls, email sending.
- **Completion status:** Approved and merged into `main` (`bc0246a`, PR #8; see `docs/stages/stage-08/` and `docs/decisions/0019-postgresql-durable-job-queue.md`).

### Stage 09 — Secure Webpage Extraction

- **Objective:** Safely retrieve publicly accessible saved URLs and extract metadata plus readable text using LinkeDOM and Mozilla Readability.
- **Scope:** SSRF guardrails (DNS/IP validation, redirect re-checking, private/loopback/metadata blocks), byte/time limits, safe HTML parsing, extraction status & manual fallback.
- **Dependencies:** Stage 08 approval.
- **Deliverables:** Extraction pipeline, mocked/fixture security test suite, status visibility in UI.
- **Quality gates:** SSRF/DNS-rebinding/redirect/zip-bomb/oversized-body negative tests.
- **Acceptance criteria:** Malicious or unreachable URLs fail safely without leaking internal network access or breaking saved resources.
- **Exclusions:** Server-side headless browser automation, paywall/CAPTCHA bypassing, AI prompts.
- **Completion status:** Approved and merged into `main` (`6540d51`, PR #9; see `docs/stages/stage-09/` and `docs/decisions/0020-stage-09-webpage-extraction-pipeline.md`).

### Stage 10 — AI Enrichment and Intelligent Categorisation

- **Objective:** Implement provider-independent AI adapter, prompt-injection hardening, structured schema-validated enrichment, existing-category awareness, and optional deadline suggestions.
- **Scope:** AI adapter interface, explicit exclusion of private notes, provenance flags (AI vs. user), retry/fallback handling, deadline confirmation flow.
- **Dependencies:** Stage 09 approval.
- **Deliverables:** Enrichment worker handler, UI labels & edit-preservation rules, prompt-safety tests.
- **Quality gates:** Schema rejection of invalid AI output, zero silent overwrites of user edits, private-note exclusion verified.
- **Acceptance criteria:** App functions fully when AI is disabled; AI enrichments remain clearly distinguishable and editable.
- **Exclusions:** Unconfirmed auto-reminders, semantic embeddings.
- **Completion status:** Approved and merged into `main` (`720b6f5`, PR #10; see `docs/stages/stage-10/`).

### Stage 11 — Reminders and Resource Lifecycle

- **Objective:** Implement UTC-stored, timezone-aware one-time revisit reminders, upcoming/overdue views, snooze/reschedule, and cancellation on archive/delete.
- **Scope:** Reminder schema, lifecycle rules, deadline-suggestion confirmation, reminder UI.
- **Dependencies:** Stage 06 & Stage 08 approvals (Stage 10 for AI deadline suggestions).
- **Deliverables:** Reminder APIs, upcoming/overdue views, DST/timezone edge-case tests.
- **Quality gates:** Timezone conversion accuracy across DST transitions, cancellation consistency on delete.
- **Acceptance criteria:** Reminders behave accurately across timezones and lifecycle transitions.
- **Exclusions:** External email delivery (Stage 12).
- **Completion status:** Approved and merged into `main` (`6a1b538`, PR #11; see `docs/stages/stage-11/` and `docs/decisions/0021-reminders-and-resource-lifecycle.md`).

### Stage 12 — Notification and Email Delivery

- **Objective:** Deliver in-app notifications and optional email reminders reliably with preference controls, deduplication, and retries.
- **Scope:** Notification tables, email provider adapter interface, idempotent scheduler dispatch, unsubscribe/preference controls, delivery retry handling.
- **Dependencies:** Stage 11 approval.
- **Deliverables:** In-app notification centre, email adapter + templates, duplicate-prevention tests.
- **Quality gates:** Zero duplicate sends under concurrent worker claims, preference enforcement verified.
- **Acceptance criteria:** Users receive timely, deduplicated notifications matching their preferences.
- **Exclusions:** Push notifications or SMS unless separately approved.
- **Completion status:** Approved and merged into `main` (`0f17b8b`, PR #12; see `docs/stages/stage-12/` and `docs/decisions/0022-notifications-and-email-delivery.md`).

### Stage 13 — Dashboard and Integrated User Experience

- **Objective:** Deliver a cohesive home dashboard uniting quick-save, upcoming/overdue reminders, recent saves, processing status, favourites, and inbox triage.
- **Scope:** Dashboard aggregation endpoints, refined responsive flows, empty/onboarding states.
- **Dependencies:** Stages 07, 10, 12 approval.
- **Deliverables:** Unified dashboard UX and end-to-end Playwright journeys.
- **Quality gates:** E2E pass across desktop and mobile, query count/latency checks.
- **Acceptance criteria:** Smooth end-to-end experience from capture to enrichment to reminder completion.
- **Exclusions:** Billing, extension, semantic search.
- **Completion status:** Approved and merged into `main` (`d8dc78e`, PR #13; see `docs/stages/stage-13/` and `docs/decisions/0023-dashboard-aggregation-and-routing.md`).

### Stage 13.1 — Official Interactive Homepage

- **Completion status:** Approved and merged into `main` (`d04bae7`, PR #14; see `docs/stages/stage-13-1/`).

### Stage 14 — Import, Export and Data Portability

- **Objective:** Support CSV/JSON export and full user account data export (keeping export and account-data export within the future release scope), plus browser bookmark HTML/CSV/JSON import (**bookmark imports deferred** beyond the initial release).
- **Scope:** Export streaming/safe escaping (CSV formula injection protection) and full account data export remain planned. Bookmark imports (HTML/CSV/JSON parsing with size/item limits, duplicate detection, and background import jobs) are **deferred** while preserving their future implementation plan.
- **Dependencies:** Stage 08 & Stage 13 approval.
- **Deliverables:** Export and account-data export endpoints/UI (plus deferred import endpoints/jobs in a later release), adversarial tests.
- **Quality gates:** Oversized/malformed file rejection, CSV formula neutralisation, user isolation.
- **Acceptance criteria:** Reliable round-trip account-data export (and safe import once un-deferred) without data corruption.
- **Exclusions:** Third-party SaaS live sync integrations.
- **Completion status:** **Deferred** (retained in roadmap for future release; explicitly deferred by project owner during Stage 16 planning).

### Stage 15 — Browser Extension

- **Objective:** Build a minimal-permission browser extension for one-click saving and explicit user-authorised extraction of currently viewed pages.
- **Scope:** Manifest V3 extension, explicit consent UX, secure API auth flow, extension packaging.
- **Dependencies:** Stage 13 approval.
- **Deliverables:** Extension workspace package, permission justification doc, automated smoke tests.
- **Quality gates:** Least-privilege host permissions, no passive browsing history collection, XSS-safe popup.
- **Acceptance criteria:** Users can save URLs and explicitly opt into extracting active tab content.
- **Exclusions:** Automatic background scraping of visited sites.
- **Completion status:** **Deferred** (retained in roadmap for future implementation).

### Stage 16 — Advanced Intelligence and Semantic Search

- **Objective:** Evaluate and optionally introduce `pgvector` semantic search, related-resource suggestions, smart collections, and usage metering foundations.
- **Scope:** Embedding pipeline ADR, provider-independent embedding adapter, hybrid ranking evaluation, usage tracking schema.
- **Dependencies:** Stage 10 & Stage 13 approval.
- **Deliverables:** Evaluated semantic search prototype/feature, usage tracking, cost/privacy review.
- **Quality gates:** Cost/latency benchmarks, strict user-scoped vector queries, privacy opt-out.
- **Acceptance criteria:** Measurable retrieval improvement without degrading privacy or isolation.
- **Exclusions:** Billing checkout or payment processing.
- **Completion status:** Evaluated and implemented targeted zero-cost intelligence (deterministic related-resource discovery + reproducible retrieval evaluation; `pgvector`/semantic embeddings explicitly deferred pending compliant ₹0, non-training, commercially permitted provider; see `docs/stages/stage-16/` and `docs/decisions/0024-deterministic-related-resources-and-deferred-embeddings.md`).

### Stage 17 — Privacy, Security and Abuse Prevention Audit

- **Objective:** Conduct a comprehensive pre-launch security and privacy audit covering threat model verification, rate limiting, abuse prevention, and dependency hygiene.
- **Scope:** SSRF/XSS/CSRF/SQLi/auth/prompt-injection audit, rate limits, quotas, log scrubbing, deletion verification, legal policy prep.
- **Dependencies:** Feature stages 02–16 (or chosen launch scope).
- **Deliverables:** Updated threat model, audit report, remediations, re-verification evidence.
- **Quality gates:** Zero unresolved critical/high findings.
- **Acceptance criteria:** All planned security controls verified with evidence.
- **Exclusions:** Production deployment.
- **Completion status:** Approved and merged into `main` (`66703bf`, PR #16, feature `d780d81`; migrations `0015`–`0016`).

### Stage 17.1 — Owner Administration and Privacy-Preserving Account Management

- **Objective:** Provide a disabled-by-default, strictly read-only owner overview (`/app/owner`) displaying aggregate account counts (total, verified, unverified, trailing 7d & 30d UTC) and a bounded keyset-paginated directory showing only registered email, verification status, and registration date.
- **Scope:** Migration `0017_owner_admin_readonly.sql`, dedicated restricted `saved_resources_owner` / `saved_resources_test_owner` role with column-level `SELECT (id, email, email_verified, created_at) ON app.users` ONLY, fail-closed server-side config (`OWNER_ADMIN_ENABLED`, immutable `OWNER_USER_ID`, optional `OWNER_EXPECTED_EMAIL`), `GET /api/owner/overview` and `GET /api/owner/users`, responsive accessible `/app/owner` UI, ADR-0025, integration/E2E/scale verification.
- **Explicit exclusions:** Account mutation/suspension/deletion, impersonation, CSV export, user content visibility, shadow deleted-account table, Stage 18.
- **Completion status:** Approved and merged into `main` (`d0beea0`, PR #17, feature `f1b9fe2`; migration `0017`).

### Stage 18 — Performance, Accessibility and Quality Audit

- **Objective:** Measure and tune API latency, database queries, worker throughput, Core Web Vitals, and WCAG 2.2 AA accessibility.
- **Scope:** Representative load testing, query plans (`EXPLAIN ANALYZE`), keyboard/screen-reader testing, axe-core + manual checks, bundle optimisation.
- **Dependencies:** Stage 17 approval.
- **Deliverables:** Benchmark report, accessibility audit report, remediation evidence.
- **Quality gates:** Targets met or gaps formally documented and accepted.
- **Acceptance criteria:** Evidence-backed performance and accessibility posture.
- **Exclusions:** Production cutover.
- **Completion status:** Approved and merged into `main` (`3ea9a07`, PR #18, feature `8d25a54`; migration `0018`).

### Stage 19 — Production Infrastructure, CI/CD and Observability

- **Objective:** Provision hosting, managed PostgreSQL, backups/restore testing, secret management, structured telemetry, alerts, and staged deployment pipelines.
- **Scope:** Infrastructure-as-code / config, migration strategy, rollback procedure, metrics/tracing/error reporting, backup restore drill.
- **Dependencies:** Stage 18 approval.
- **Deliverables:** Staging environment, runbooks, observability dashboards, restore-drill evidence.
- **Quality gates:** Verified restore drill, zero hardcoded secrets, least-privilege IAM.
- **Acceptance criteria:** Staging mirrors production reliably with tested rollback.
- **Exclusions:** Public launch announcement.
- **Completion status:** Gate A/B prepared locally pending independent review (`docs/stages/stage-19/`; Gate C live cloud provisioning awaits owner external accounts).

### Stage 19.1 — Progressive Web App Implementation and Verification

- **Objective:** Add lightweight, secure, zero-cost Progressive Web App support — web app manifest, canonical branded PNG icons, capability-gated install prompts, manual iOS Safari guidance, static-only build-integrated service worker, CSP-safe branded offline fallback, app shortcuts, and draft-safe waiting update notifications.
- **Scope:** `apps/web/public/manifest.webmanifest`, `apps/web/public/icons/`, `offline.html`/`offline.css`, `apps/web/pwa/`, Vite build plugin, `apps/web/src/lib/pwa.ts`, `PwaInstallCard`, `PwaUpdateBanner`, Fastify CSP/headers, ADR-0026, unit/API/real-browser PWA verification.
- **Dependencies:** Stage 19 approval (baseline deployed single-origin HTTPS architecture).
- **Explicit exclusions / deferrals:** Web Share Target (deferred after security/feasibility gate), browser push notifications, offline resource storage/creation, Background Sync, database migrations, and new dependencies.
- **Completion status:** Implemented locally pending independent review and physical-device verification (`docs/stages/stage-19-1-pwa/`).

### Stage 20 — Final Acceptance, Deployment and Launch

- **Objective:** Complete final acceptance checklist, configure public security contact, run smoke verification on production, and authorise launch.
- **Scope:** Production deployment, smoke tests, post-launch monitoring, handover docs.
- **Dependencies:** Stage 19 approval, Stage 19.1 PWA launch-scope approval, and explicit launch sign-off.
- **Deliverables:** Final launch readiness report, live production deployment, operational handover.
- **Quality gates:** Independent sign-off on all prior gates, security contact active, monitoring live.
- **Acceptance criteria:** Approved production release.
- **Exclusions:** Unapproved post-launch feature expansion.
- **Completion status:** Completed locally on `feature-testing` pending independent review and explicit owner sign-off (`docs/stages/stage-20/`). Technical readiness: **READY WITH DOCUMENTED LIMITATIONS**. Public launch readiness: **PRIVATE BETA ONLY** (keep `BETA_ALLOWLIST_ENABLED=true`; public `/privacy`, `/terms`, `/contact` deferred by owner decision; `S20-BLK-01` proxy rate limiting open).
