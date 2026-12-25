# ADR-0022 — Notification Delivery, Occurrence Identity, and Email Ambiguity Policy

- **Status:** Proposed (Stage 12 implementation)
- **Date:** 2026-12-26
- **Stage:** Stage 12 — Notification and Email Delivery
- **Related Requirements:** `FR-AUTH-006`, `FR-REMINDER-004`, `FR-REMINDER-005`, `NFR-COST-001`, `NFR-SEC-001`, `NFR-PRIV-001`, `NFR-REL-001`, `NFR-REL-002`

## Context

Stage 11 established `app.reminders` as the durable UTC schedule with `ix_reminders_due_dispatch_stage12` and zero long-lived JavaScript timers. Stage 12 must deliver in-app notifications and optional opt-in reminder emails reliably, safely, and idempotently under:

- ₹0 / $0 monthly infrastructure (`NFR-COST-001`, ~512 MB RAM target)
- Scheduled bounded batch execution and continuous worker mode (no Redis or paid brokers)
- Concurrent schedulers, concurrent workers, worker crashes, host suspension, and database contention
- Least-privilege PostgreSQL roles where `worker` roles cannot read private notes, credentials, sessions, or unrelated user records, and `app` roles cannot forge delivery outcomes

## Decision

1. **Dedicated durable tables with `FORCE RLS`:**
   - Extend `app.user_preferences` with `in_app_reminders_enabled` (default `true`), `email_reminders_enabled` (default `false`, opt-in), and scoped SHA-256 `email_unsubscribe_token_hash` / expiry (never mixed with Better Auth tokens).
   - Add `app.notifications` (in-app inbox, `UNIQUE (user_id, occurrence_key)`, `ON DELETE CASCADE` with resource/reminder/user so deleted resources leave zero leaked metadata). `app` role receives `SELECT, UPDATE (read_at), DELETE` only — no `INSERT`.
   - Add `app.notification_deliveries` (durable per-channel delivery ledger, `UNIQUE (user_id, occurrence_key)`, survives `background_jobs` retention cleanup). `app` role receives `SELECT` only.
   - Add `app.email_delivery_quotas` (shared durable global and per-user rate/quota buckets). Zero direct grants to `app` or `worker`.

2. **Narrow `SECURITY DEFINER` worker RPCs instead of broad table grants:**
   - `worker` roles receive **zero** direct table grants on `app.users`, `app.user_preferences`, `app.resources`, `app.reminders`, `app.notifications`, `app.notification_deliveries`, or `app.email_delivery_quotas`.
   - All worker discovery, in-app delivery, email admission/quota reservation, finalisation, and quota cleanup run through pinned (`SET search_path = pg_catalog, app`), non-`PUBLIC` `SECURITY DEFINER` functions with strict `background_jobs` lease-token and `processing_fence_token` checks.
   - Public unsubscribe lookup/confirm runs through two minimal `SECURITY DEFINER` functions callable only by `app` roles (`lookup_email_unsubscribe_token` performs zero mutation and returns only validity/expiry; `confirm_email_unsubscribe_token` disables `email_reminders_enabled` idempotently without exposing user identity).

3. **Deterministic occurrence identity and job-cleanup survival:**
   - Format: `reminder:<reminder_id>:<due_at_epoch_ms>:<channel>` (<= 128 chars, fits `app.background_jobs.idempotency_key`).
   - Uniqueness is enforced on `app.notification_deliveries (user_id, occurrence_key)` and `app.notifications (user_id, occurrence_key)` so cleaning aged terminal `background_jobs` rows never re-triggers already accepted or ambiguous notifications.
   - If a user reschedules a reminder **before** dispatch and later returns it to the exact same `due_at` after the earlier row was `suppressed`, a newer `reminder_version` may reset that `suppressed` row to `pending`. An `accepted` or `ambiguous` occurrence is **never** re-sent automatically.

4. **Transaction boundaries & external email ambiguity policy:**
   - No database transaction or row lock is ever held across outbound HTTP I/O.
   - `reserve_email_delivery()` rechecks eligibility (`scheduled`, exact `due_at` and `version`, active resource, `email_reminders_enabled = true`, verified account email), checks/increments durable quotas, transitions delivery to `processing` with a unique `processing_fence_token`, and commits **before** calling the email adapter.
   - Because HTTP cannot provide distributed two-phase commit with an external email API, outcomes are explicitly classified as:
     - `accepted` (provider 2xx with valid bounded JSON; **not** guaranteed inbox placement)
     - `retryable_failure` (definitively non-accepted errors such as HTTP 429 or pre-send connection failures; bounded exponential backoff + jitter + capped `Retry-After`)
     - `permanent_failure` (4xx configuration/credential/validation errors; stops retrying immediately)
     - `ambiguous` (timeout, mid-flight socket reset, abort after write, or malformed/oversized 2xx response where provider acceptance cannot be ruled out; **never** automatically retried to prevent duplicate emails)
     - `suppressed` (reminder changed/cancelled/completed/archived/deleted, opted out, unverified email, or email transport disabled)

5. **Provider-independent reminder email abstraction:**
   - Separate from Better Auth transactional/security emails (and independent of uncommitted private-beta email files).
   - Supports `disabled` (safe default), `memory` (deterministic tests), `local-outbox` (gitignored dev directory, forbidden in `production`), and `brevo` (fixed HTTPS endpoint `https://api.brevo.com/v3/smtp/email`, `redirect: "error"`, strict byte caps and timeout, no undocumented idempotency headers).
   - Plain-text template carries only generic title, scheduled local time, authenticated SaveDue app link, and scoped unsubscribe confirmation link — zero private notes, saved URLs, query parameters, extracted text, or AI output.

## Consequences

- Strong defence-in-depth isolation even if a worker process or API endpoint is compromised.
- Zero external broker cost and bounded batch execution compatible with free scheduled triggers.
- Honest duplicate-prevention semantics: `ambiguous` deliveries halt automatic retry rather than risking duplicate external emails (documenting the unavoidable boundary that already-handed-off messages cannot be recalled).
- Minor trade-off: `ambiguous` occurrences require manual inspection/awareness rather than blind resending; in-app notifications remain completely unaffected when email delivery fails or is disabled.
