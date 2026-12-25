# Product Requirements Document (PRD)

> **Project Identifier:** `saved-resources` (**SaveDue**; initial working title `Saved Resources`).
> **Document Status:** Living PRD (updated through Stage 10).
> **Implementation Status:** Stages 01–09 are approved and merged into `main` (latest approved Stage 09 merge: `6540d51`, PR #9; Stage 08 merge: `bc0246a`, PR #8). Stage 10 (`FR-RESOURCE-010`, `FR-AI-004`–`007`, `FR-AI-008` suggestion-only, `FR-AI-009`, `FR-AI-010`, `NFR-COST-001`, `NFR-REL-001`) is implemented locally and awaits independent review. All later requirements (Stage 11+ reminders, notifications, import/export, etc.) remain **planned**, **not** implemented.

---

## 1. Product Overview

**Saved Resources** is a planned, production-grade, multi-user SaaS web application for saving, understanding, organising, and revisiting online resources with actionable reminders.

Unlike traditional browser bookmarks—which store little more than a URL and a page title—the application helps people remember **why** they saved a resource, **what** it contains, **what action** they intended to take, and **when** to come back to it.

## 2. Problem Statement

People encounter valuable links throughout their day: job postings, articles, reference documentation, tools, courses, research papers, recipes, products, and videos. Saving them into flat bookmark folders or leaving dozens of browser tabs open leads to:

- Loss of context ("Why did I save this URL three weeks ago?").
- Disorganisation across folders and devices.
- Missed opportunities and deadlines when important links are forgotten.
- Fragile workflows when saved webpages become inaccessible, change, or are paywalled.
- Poor discoverability when searching by vague memory rather than exact URL or title.

## 3. Product Objectives

1. **Effortless capture:** Allow users to save any URL immediately without waiting for network retrieval or AI processing.
2. **Actionable context:** Enrich saved resources asynchronously with readable metadata, structured AI-assisted descriptions, purpose identification, categories, tags, and suggested next actions—while preserving user control.
3. **Reliable follow-through:** Support timezone-aware revisit reminders, upcoming/overdue views, snoozing, and reliable delivery.
4. **Trustworthy ownership:** Isolate every user's data strictly, protect private notes, keep AI enhancement optional, and support full data export and account deletion.
5. **Broad accessibility:** Serve the general public across desktop, tablet, and mobile devices, targeting WCAG 2.2 AA compliance.

## 4. Target Audience

The product serves the general public—anyone who discovers online content they want to revisit later—and is deliberately **not** restricted to developers, job seekers, or any single profession.

## 5. Primary User Personas

| Persona                           | Context                                                                                           | Primary Needs                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **Everyday Reader**               | Saves articles, guides, recipes, and product comparisons from phone and laptop.                   | Fast URL capture, readable descriptions, simple categories, occasional revisit reminders.               |
| **Job Seeker / Learner**          | Collects job postings, courses, tutorials, and documentation with application or study deadlines. | Purpose identification, deadline confirmation, status tracking (reviewed/completed), overdue reminders. |
| **Researcher / Knowledge Worker** | Manages large collections of papers, tools, and reference sites over months.                      | Full-text search, custom tags, private notes, bulk actions, duplicate detection, JSON/CSV export.       |
| **Privacy-Conscious User**        | Wants control over what leaves their account and refuses vendor lock-in.                          | Clear AI data boundaries, private notes kept out of AI prompts by default, full export and deletion.    |

## 6. Core User Journeys

1. **Instant Save:** User pastes a URL (optionally with a private note and revisit reminder). The system persists it immediately (`Save first, process later`) and schedules asynchronous enrichment independently.
2. **Review & Refine Enrichment:** After background extraction and AI enrichment finish, the user sees clearly labelled AI-generated metadata alongside their own edits. User edits take precedence and are never silently overwritten.
3. **Manual Fallback:** If a target webpage blocks retrieval, times out, or requires login, the resource remains saved with a clear processing status and editable manual fields.
4. **Revisit via Reminder:** At the scheduled local time (respecting the user's IANA timezone), the user receives an in-app notification and optional email reminder, then marks the resource as reviewed, completed, archived, or snoozed.
5. **Discover & Organise:** User searches across title, description, URL, private notes, and tags; filters by category, tag, status, or date; and performs bulk archive/tag/delete operations.
6. **Portability & Exit:** User imports existing browser bookmarks, exports all account data in open formats (JSON/CSV), or permanently deletes their account and dependent data.

## 7. Functional Requirements

> Every requirement below has a stable identifier for traceability. All functional requirements listed here are **planned for future stages** unless explicitly noted.

### 7.1 Account Management (`FR-AUTH-*`)

| ID            | Requirement                                                                          | Target Stage  |
| ------------- | ------------------------------------------------------------------------------------ | ------------- |
| `FR-AUTH-001` | Users can register an account securely using email and password.                     | Stage 03      |
| `FR-AUTH-002` | Users can sign in and sign out with server-side session revocation.                  | Stage 03      |
| `FR-AUTH-003` | Email verification flow confirms ownership of the registered email address.          | Stage 03      |
| `FR-AUTH-004` | Secure password-reset flow allows recovery using single-use, expiring tokens.        | Stage 03      |
| `FR-AUTH-005` | Users can view and revoke active sessions.                                           | Stage 03      |
| `FR-AUTH-006` | Users can manage profile details, IANA timezone, and notification preferences.       | Stage 03 / 12 |
| `FR-AUTH-007` | Users can export their account data in portable machine-readable formats (JSON/CSV). | Stage 14      |
| `FR-AUTH-008` | Users can permanently delete their account and all dependent data.                   | Stage 03 / 14 |
| `FR-AUTH-009` | Every authenticated request enforces strict user-level data isolation.               | Stage 03+     |

### 7.2 Resource Management (`FR-RESOURCE-*`)

| ID                | Requirement                                                                                                                          | Target Stage  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| `FR-RESOURCE-001` | Users can save a resource using only a valid URL; persistence must not wait on webpage fetching or AI.                               | Stage 04      |
| `FR-RESOURCE-002` | Users can attach optional private notes during or after saving.                                                                      | Stage 04 / 05 |
| `FR-RESOURCE-003` | Users can attach an optional one-time revisit reminder during or after saving.                                                       | Stage 04 / 11 |
| `FR-RESOURCE-004` | Users can manually set or edit resource title and description.                                                                       | Stage 04      |
| `FR-RESOURCE-005` | Users can favourite, archive, restore, mark as reviewed, and mark as completed.                                                      | Stage 04 / 11 |
| `FR-RESOURCE-006` | Users can create, edit, and delete custom categories and tags, and assign them to resources.                                         | Stage 05      |
| `FR-RESOURCE-007` | The system detects duplicate URLs within a single user's library using normalised URL comparison without leaking other users' saves. | Stage 04      |
| `FR-RESOURCE-008` | Users can perform bulk actions (categorise, tag, archive, restore, delete) on multiple selected resources.                           | Stage 05 / 06 |
| `FR-RESOURCE-009` | Users can delete resources, cancelling any pending reminders and dependent jobs.                                                     | Stage 04 / 11 |
| `FR-RESOURCE-010` | User-authored fields remain distinct from AI-generated fields and are never silently overwritten by re-processing.                   | Stage 04 / 10 |

### 7.3 Intelligent Webpage Processing (`FR-AI-*`)

| ID          | Requirement                                                                                                                                                | Target Stage  |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `FR-AI-001` | Webpage retrieval runs asynchronously via a durable background worker, decoupled from HTTP request handling.                                               | Stage 08 / 09 |
| `FR-AI-002` | Webpage retrieval enforces SSRF protection, redirect validation, response size limits, content-type checks, and strict timeouts.                           | Stage 09      |
| `FR-AI-003` | Metadata (title, description, site name, canonical URL) and readable text are extracted without server-side browser automation by default.                 | Stage 09      |
| `FR-AI-004` | Structured AI enrichment generates description, likely purpose, suggested categories/tags (aware of existing user categories), and suggested next actions. | Stage 10      |
| `FR-AI-005` | AI output is validated against strict schemas before persistence and labelled as AI-generated in the UI.                                                   | Stage 10      |
| `FR-AI-006` | Processing lifecycle state (pending, extracting, enriching, completed, failed, manual) is visible to the resource owner.                                   | Stage 08–10   |
| `FR-AI-007` | Failed extraction or AI jobs retry with bounded backoff and support clean manual fallback for inaccessible pages.                                          | Stage 08–10   |
| `FR-AI-008` | Optional deadline detection suggests dates requiring explicit user confirmation before creating reminders.                                                 | Stage 10 / 11 |
| `FR-AI-009` | AI integration uses a provider-independent adapter interface so providers can be swapped or disabled without changing core domain logic.                   | Stage 10      |
| `FR-AI-010` | Private notes, credentials, session tokens, and unrelated personal data are excluded from AI prompts by default.                                           | Stage 10      |

### 7.4 Search and Organisation (`FR-SEARCH-*`)

| ID              | Requirement                                                                                                            | Target Stage |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------ |
| `FR-SEARCH-001` | Full-text search matches title, description, URL, private notes, and tags within the authenticated user's resources.   | Stage 07     |
| `FR-SEARCH-002` | Users can filter resources by category, tag, lifecycle status, favourite flag, processing status, and date range.      | Stage 07     |
| `FR-SEARCH-003` | Users can sort results (e.g., newest saved, recently updated, upcoming reminder, title) with deterministic pagination. | Stage 07     |
| `FR-SEARCH-004` | Semantic search, related-resource suggestions, and smart collections may be added as optional future enhancements.     | Stage 16     |

### 7.5 Reminders and Notifications (`FR-REMINDER-*`)

| ID                | Requirement                                                                                                                         | Target Stage  |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `FR-REMINDER-001` | Users can schedule, edit, and cancel one-time revisit reminders stored in UTC and displayed in the user's configured IANA timezone. | Stage 11      |
| `FR-REMINDER-002` | Users can view upcoming and overdue resources.                                                                                      | Stage 11 / 13 |
| `FR-REMINDER-003` | Users can snooze or reschedule reminders.                                                                                           | Stage 11      |
| `FR-REMINDER-004` | Reminders trigger in-app notifications and optional email notifications according to user preferences.                              | Stage 12      |
| `FR-REMINDER-005` | Notification delivery is idempotent, prevents duplicate sends, and retries transient failures safely.                               | Stage 12      |

### 7.6 Extended Capabilities (`FR-EXT-*`)

| ID           | Requirement                                                                                                                            | Target Stage  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `FR-EXT-001` | Import resources from standard browser bookmark HTML exports.                                                                          | Stage 14      |
| `FR-EXT-002` | Import and export resources in CSV and JSON formats.                                                                                   | Stage 14      |
| `FR-EXT-003` | Browser extension enables one-click saving and explicit user-authorised webpage content extraction (e.g., for authenticated pages).    | Stage 15      |
| `FR-EXT-004` | Usage tracking measures resource saves, AI token/request usage, and storage for capacity management and future monetisation readiness. | Stage 16 / 19 |

## 8. Non-Functional Requirements

| ID              | Category        | Requirement                                                                                                                                                                                                                                                                                                      | Proposed Target / Verification                                                                 |
| --------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `NFR-SEC-001`   | Security        | Strict multi-tenant user isolation across API queries, background jobs, and database access (including Row-Level Security evaluation in Stage 02/03).                                                                                                                                                            | Verified via cross-account negative tests in Stage 03+.                                        |
| `NFR-SEC-002`   | Security        | Untrusted external URLs, HTML, redirects, and AI outputs are sanitised, validated, and never executed or trusted blindly.                                                                                                                                                                                        | Threat model + SSRF/XSS/prompt-injection tests in Stage 09, 10, 17.                            |
| `NFR-SEC-003`   | Security        | Secrets are never committed, logged, exposed in API errors, or bundled into frontend builds.                                                                                                                                                                                                                     | Stage 01 baseline verified; ongoing CI/review checks.                                          |
| `NFR-PRIV-001`  | Privacy         | Private notes and personal identifiers are excluded from AI prompts by default and omitted from application logs.                                                                                                                                                                                                | Data-flow inspection + automated prompt-payload tests in Stage 10.                             |
| `NFR-PRIV-002`  | Privacy         | Users can export and permanently delete their data.                                                                                                                                                                                                                                                              | End-to-end verification in Stage 03 / 14.                                                      |
| `NFR-REL-001`   | Reliability     | Saving a resource succeeds independently of webpage extraction, AI, or email availability.                                                                                                                                                                                                                       | Integration tests simulating provider outages in Stage 04, 09, 10.                             |
| `NFR-REL-002`   | Reliability     | Background jobs are durable, recover after worker restarts, and enforce bounded retries and dead-letter visibility.                                                                                                                                                                                              | Crash/retry integration tests in Stage 08.                                                     |
| `NFR-COST-001`  | Cost / Hosting  | Total recurring infrastructure and third-party service expenditure must remain **₹0 (\$0) per month** using free, open-source software and genuinely free-tier services (no automatic overages, paid fallbacks, or expiring free primary DBs); runtime components target ~512 MB RAM without weakening security. | Free-tier feasibility review required in Stages 03–20; see `free-tier-deployment-strategy.md`. |
| `NFR-PERF-001`  | Performance     | Standard API operations target low-hundreds-of-milliseconds latency under representative load; frontend targets healthy Core Web Vitals (LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1).                                                                                                                                  | Proposed targets; measured in Stage 18.                                                        |
| `NFR-ACC-001`   | Accessibility   | UI supports desktop, tablet, and mobile viewports and targets WCAG 2.2 AA compliance (semantic HTML, keyboard navigation, contrast, focus management).                                                                                                                                                           | Baseline semantics in Stage 01; full audit in Stage 18.                                        |
| `NFR-MAINT-001` | Maintainability | Strict TypeScript, automated linting/formatting, modular monolith boundaries, ADRs, and reproducible CI checks.                                                                                                                                                                                                  | Stage 01 foundation established and verified.                                                  |

## 9. Core Feature Boundaries vs. Future Features vs. Explicit Non-Goals

### Core MVP Direction (Stages 02–13)

Accounts & isolation, URL-first resource saving, categories/tags/notes, core UI, full-text search & filtering, durable background jobs, safe webpage extraction, optional provider-independent AI enrichment, reminders, and in-app/email notifications.

### Future Enhancements (Stages 14–16)

Bookmark/CSV/JSON import and export, browser extension with user-authorised extraction, semantic search (`pgvector`), related-resource suggestions, smart collections, usage tracking.

### Explicit Non-Goals

- Public social bookmarking, following, likes, or sharing feeds (unless separately designed in a future product phase).
- Full offline web-page archiving / permanent HTML mirroring by default (raises copyright, storage, and security risks).
- Bypassing authentication walls, paywalls, or anti-bot/CAPTCHA controls during server-side extraction.
- Microservices architecture before measurable scaling requirements justify operational complexity.
- Guaranteeing legal compliance certifications (GDPR, DPDP Act, SOC 2) without formal legal and audit review.

## 10. External Service Failure Behaviour

| Dependency     | Failure Mode                                          | Required Application Behaviour                                                                                                   |
| -------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Target webpage | Timeout, DNS error, HTTP 4xx/5xx, SSRF block, paywall | Keep saved resource intact; mark extraction failed/manual; expose manual edit fallback; never retry non-retryable policy blocks. |
| AI provider    | Outage, rate limit, malformed JSON, quota exceeded    | Keep resource and extracted metadata intact; retry transient failures with backoff; allow manual categorisation/editing.         |
| Email provider | Outage, bounce, rate limit                            | Keep in-app notification active; record delivery failure state; retry transient failures with idempotency keys.                  |
| Database       | Unavailability during startup or request              | Fail readiness check safely; return generic 5xx without internals; avoid data corruption.                                        |

## 11. Assumptions, Constraints & Open Decisions

### Assumptions

- PostgreSQL will serve as the primary relational store, full-text search engine, and initial durable job queue backing store.
- All infrastructure and third-party services must stay within the mandatory **₹0 (\$0) per month** zero-cost constraint (`NFR-COST-001`; see [`docs/architecture/free-tier-deployment-strategy.md`](../architecture/free-tier-deployment-strategy.md)).
- Users interact primarily through modern evergreen desktop and mobile browsers.
- Individual saved links are publicly reachable HTTP(S) URLs for server-side extraction; private/authenticated pages rely on manual entry or future user-authorised browser extension extraction.

### Open Decisions (Deferred)

- Final product name, domain, and brand identity.
- Specific durable PostgreSQL job-queue library vs. custom `FOR UPDATE SKIP LOCKED` implementation (Stage 08).
- Primary AI provider(s) and cost/rate budgets (Stage 10).
- Transactional email provider and sender domain (Stage 12).
- Hosting platform, managed PostgreSQL vendor, secret manager, and observability stack (Stage 19).
- Monetisation model, free-tier quotas, and legal policy text (Stage 19/20).
- Dedicated public security disclosure contact email (`SECURITY.md`, required prior to public launch).

## 12. Success Criteria (Product-Level)

- **Foundation stage:** Reproducible workspace, clean architecture docs, verified frontend/API/worker foundations, automated checks, and baseline CI.
- **Launch readiness (future):** Independent completion of Stages 02–20, verified cross-account isolation, zero unresolved critical/high security findings, measured performance and accessibility compliance against targets, and functioning backup/restore procedures.

## Stage 05 organisation

FR-RESOURCE-002, 006 and 008 are implemented at the API level. FR-RESOURCE-010 retains user control through private, manual fields. FR-AUTH-008 and 009 include organisation rows. See [contracts](../architecture/organisation-api.md) and [traceability](../stages/stage-05/05-requirements-traceability.md). Dashboard controls remain in Stage 06.
