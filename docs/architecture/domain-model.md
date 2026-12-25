# Conceptual Domain and Data Model

> **Status Notice:** Stages 03 (`app.users`, `app.sessions`, `app.accounts`, `app.verifications`, `app.user_preferences`, `app.rate_limits`) and 04 (`app.resources` — pending independent review) are physically implemented in PostgreSQL (`migrations/0001`–`0004`). All other entities below remain **conceptual** for Stages 05–16.

---

## 1. Conceptual Entity-Relationship Diagram (Planned)

```mermaid
erDiagram
  USER ||--o{ SESSION : has
  USER ||--o{ ACCOUNT : authenticates_via
  USER ||--|| USER_PREFERENCES : configures
  USER ||--o{ RESOURCE : owns
  USER ||--o{ CATEGORY : defines
  USER ||--o{ TAG : defines
  USER ||--o{ NOTIFICATION : receives
  USER ||--o{ IMPORT_JOB : submits
  USER ||--o{ USAGE_RECORD : accrues

  CATEGORY |o--o{ RESOURCE : classifies
  RESOURCE ||--o{ RESOURCE_TAG : tagged_with
  TAG ||--o{ RESOURCE_TAG : applied_to
  RESOURCE ||--o| PERSONAL_NOTE : has
  RESOURCE ||--o{ REMINDER : schedules
  RESOURCE ||--o{ AI_ENRICHMENT_RESULT : enriched_by
  RESOURCE ||--o{ BACKGROUND_JOB : triggers

  REMINDER ||--o{ NOTIFICATION : generates
```

## 2. Entity Definitions

| Entity                 | Purpose                                                                       | Ownership            | Lifecycle                                                     | Key Invariants                                                                                                   | Privacy Class                          | Potential Constraints / Indexes                                                                                               | Deletion Behaviour                                                                         |
| ---------------------- | ----------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **User**               | Registered individual account identity.                                       | Self                 | Created → Active (verified) → Deleted                         | Unique normalised email; immutable internal ID.                                                                  | High (PII: email, name)                | Unique `email` (case-insensitive).                                                                                            | Hard delete cascades/purges dependent owned data (or tombstones briefly per deletion job). |
| **Session**            | Active server-side authentication session.                                    | User                 | Created → Active → Revoked / Expired                          | Must expire; revocable immediately.                                                                              | Secret (token hash only)               | Unique `token_hash`; index `(user_id, expires_at)`.                                                                           | Deleted on logout, revocation, expiry, or user deletion.                                   |
| **Account**            | Authentication provider linkage (e.g., password credential hash).             | User                 | Created → Updated → Deleted                                   | Password stored strictly as strong salted hash.                                                                  | Secret (credentials)                   | Unique `(provider_id, account_id)`.                                                                                           | Cascade deleted with user.                                                                 |
| **UserPreferences**    | Timezone, notification channels, AI opt-out preferences.                      | User                 | Created with user → Updated                                   | Valid IANA timezone string (`UTC` default).                                                                      | Low–Medium                             | Unique `user_id`.                                                                                                             | Cascade deleted with user.                                                                 |
| **Resource**           | Core saved online link and its user-facing metadata.                          | User                 | Saved → Active → Reviewed / Completed / Archived → Deleted    | Always stores `original_url` and `normalised_url`; `processing_status` tracked separately from lifecycle status. | Medium (browsing interest)             | Unique `(user_id, normalised_url)` (or duplicate-detection index); index `(user_id, status, created_at DESC)`; GIN FTS index. | Hard delete removes reminders, tags, notes, enrichments; cancels pending jobs.             |
| **Category**           | User-defined flat classification bucket.                                      | User                 | Created → Renamed → Deleted                                   | Belongs to single user; unique normalised name per user.                                                         | Low–Medium                             | Unique `(user_id, normalised_name)`.                                                                                          | Deleting category unassigns (`SET NULL`) affected resources without deleting resources.    |
| **Tag**                | Lightweight label for cross-cutting organisation.                             | User                 | Created → Renamed → Deleted                                   | Belongs to single user; unique normalised name per user.                                                         | Low–Medium                             | Unique `(user_id, normalised_name)`.                                                                                          | Cascade deletes `ResourceTag` join rows only.                                              |
| **ResourceTag**        | Many-to-many join between Resource and Tag.                                   | User (derived)       | Created → Removed                                             | Both Resource and Tag **must** belong to the same `user_id`.                                                     | Low–Medium                             | PK `(user_id, resource_id, tag_id)`, reverse lookup by owner and tag.                                                         | Cascade deleted when Resource or Tag is deleted.                                           |
| **PersonalNote**       | User's private context/annotations for a resource.                            | User                 | Created → Updated → Deleted                                   | Never sent to AI providers by default; excluded from logs.                                                       | **High (Private)**                     | PK `(user_id, resource_id)`.                                                                                                  | Cascade deleted with Resource/User.                                                        |
| **Reminder**           | One-time revisit schedule for a resource.                                     | User                 | Scheduled → Due → Triggered / Snoozed → Completed / Cancelled | Stored strictly in UTC; evaluated against user IANA timezone for display/scheduling.                             | Medium                                 | Index `(status, due_at)` for due-reminder polling; index `(user_id, due_at)`.                                                 | Cancelled/deleted when Resource or User is deleted.                                        |
| **Notification**       | In-app and/or email delivery record triggered by a reminder or system event.  | User                 | Pending → Delivered / Failed → Read / Dismissed               | Unique `idempotency_key` prevents duplicate delivery.                                                            | Medium                                 | Unique `idempotency_key`; index `(user_id, read_at, created_at DESC)`.                                                        | Cascade deleted with User.                                                                 |
| **BackgroundJob**      | Durable unit of asynchronous work (extraction, enrichment, import, dispatch). | System / User-scoped | Queued → Leased → Succeeded / Failed (retry) / Dead-letter    | Bounded attempts; lease expiration enables crash recovery.                                                       | Low–Medium (no raw secrets in payload) | Index `(status, run_at)` with `SKIP LOCKED` support; index `(resource_id)`.                                                   | Pending jobs cancelled when Resource/User is deleted.                                      |
| **AIEnrichmentResult** | Versioned structured output from an AI provider run.                          | User (via Resource)  | Created → Superseded / Accepted / Rejected                    | Stores provider, model, prompt version, timestamp, and provenance separately from user-authored fields.          | Medium                                 | Index `(resource_id, created_at DESC)`.                                                                                       | Cascade deleted with Resource/User.                                                        |
| **ImportJob**          | Tracks progress and per-item results of bookmark/CSV/JSON imports.            | User                 | Pending → Processing → Completed / Partial / Failed           | Bounded file size and item count; never blocks HTTP indefinitely.                                                | Medium                                 | Index `(user_id, created_at DESC)`.                                                                                           | Cascade deleted with User.                                                                 |
| **UsageRecord**        | Aggregated usage metrics (saves, AI requests/tokens, storage).                | User                 | Appended (time-bucketed)                                      | Avoid storing sensitive URL content or notes in metering rows.                                                   | Low (operational)                      | Index `(user_id, metric_key, period_start)`.                                                                                  | Anonymised or deleted on account deletion per retention policy.                            |

## 3. Critical Domain Decisions

### 3.1 Original URL vs. Normalised URL

- `original_url` preserves the submitted URL (trimmed of ordinary surrounding ASCII spaces only, validated syntactically as `http://` or `https://`).
- `normalised_url` applies conservative deterministic normalisation (lowercased scheme/host, IDN Punycode, stripped default ports `:80`/`:443`, empty path to `/`, WHATWG dot-segment resolution). Intentionally preserves HTTP vs HTTPS, `www.`, non-default ports, case-sensitive paths, trailing slashes on non-root paths, query parameter order/values/repeats, valid percent-encoded escapes, and non-empty fragments (see [ADR-0015](../decisions/0015-resource-persistence-and-url-normalisation.md)).
- Duplicate detection always compares `normalised_url` **only within the same `user_id`**.

### 3.2 User-Authored vs. AI-Generated Metadata

- User-authored title, description, notes, categories, and tags live in distinct columns/flags from AI suggestions (`ai_title`, `ai_description`, `ai_purpose`, `ai_suggested_actions`, or `AIEnrichmentResult` rows).
- Subsequent re-enrichment runs **never** silently overwrite fields that the user has edited or confirmed.

### 3.3 Resource Lifecycle vs. Processing Lifecycle

These are **two independent state machines**:

- **Resource lifecycle:** `active` | `reviewed` | `completed` | `archived` (user-controlled).
- **Processing lifecycle:** `pending` | `extracting` | `enriching` | `completed` | `failed` | `manual` (worker-controlled).
- A resource with `processing_status = failed` remains fully usable, editable, searchable, and remindable in `active` status.

### 3.4 Resource Deletion & Reminder Cancellation

- Deleting a resource atomically deletes (or tombstones pending async cleanup) its `ResourceTag`, `PersonalNote`, `AIEnrichmentResult`, and `Reminder` rows and cancels pending `BackgroundJob` entries so users never receive ghost reminders for deleted links.

### 3.5 Account Deletion & Dependent Data

- Account deletion removes sessions, credentials, preferences, resources, categories, tags, notes, reminders, notifications, import jobs, and AI enrichment results belonging to the user.
- Backup retention windows must be documented transparently before public launch.

### 3.6 UTC Timestamps & User Timezone Preferences

- All timestamps (`created_at`, `updated_at`, `due_at`, `sent_at`) are stored in **UTC** (`timestamptz`).
- User timezone preferences store validated **IANA timezone identifiers** (e.g., `Asia/Kolkata`, `America/New_York`, `UTC`) so reminders convert cleanly across Daylight Saving Time transitions.

### 3.7 AI Processing Failure States

- Failures distinguish **non-retryable** errors (SSRF block, invalid URL, unsupported content type, explicit HTTP 404/410) from **retryable** errors (timeouts, HTTP 429/5xx, transient provider outages).
- Exceeding bounded retry limits moves the job to a dead-letter state and marks the resource as requiring optional manual entry or user-triggered retry.

### 3.8 Future Reminder Delivery State

- Each reminder delivery attempt references a deterministic `idempotency_key` (e.g., `reminder:<id>:<scheduled_epoch>:<channel>`) so concurrent workers or retries cannot send duplicate emails or duplicate in-app notifications.

## Stage 05 organisation

A resource has zero or one category, up to 20 tags and zero or one note. Owner keys are mandatory on all relationships. The diagram also contains future entities. See [organisation API](organisation-api.md).

## Stage 08 durable background jobs

`app.background_jobs` tracks `queued`, `running`, `succeeded`, `dead_letter`, and `cancelled` jobs owned by `user_id` with optional same-owner `resource_id` (`ON DELETE CASCADE`), bounded `jsonb` payloads (`<= 4096` bytes), owner-scoped `idempotency_key`, lease fencing (`lease_token`, `lease_owner`, `lease_expires_at`), and sanitised `last_error_code`. No business-job handlers are registered in Stage 08.
