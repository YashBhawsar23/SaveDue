# ADR-0021: One-Time Revisit Reminders and Resource Lifecycle Progress

- **Status:** Proposed (Stage 11 implementation pending independent review)
- **Date:** 2026-12-25
- **Scope:** `packages/shared`, `packages/database`, `apps/api`, `apps/web`

## Context

SaveDue needs timezone-aware one-time revisit reminders (`FR-REMINDER-001`–`003`), resource review/completion progress (`FR-RESOURCE-005`), atomic reminder cancellation on archive/delete (`FR-RESOURCE-009`), user-confirmed AI deadline scheduling (`FR-AI-008`), and upcoming-reminder sorting (`FR-SEARCH-003`) while preserving:

- Stage 04–07 `app.resources.status IN ('active', 'archived')` compatibility.
- Strict owner-scoped isolation and `FORCE ROW LEVEL SECURITY`.
- Canonical lock ordering across account, resource, and child mutations.
- Mandatory **₹0 / $0 per month** recurring infrastructure cost (`NFR-COST-001`).
- Zero external date libraries or always-on timer processes.

## Decisions

1. **Separate `progress_status` from `status`:** Add `progress_status IN ('unreviewed', 'reviewed', 'completed')`, `reviewed_at`, and `completed_at` to `app.resources` instead of modifying `status`. This preserves Stage 04–07 APIs, filters, and archive semantics cleanly.
2. **Dedicated `app.reminders` table with single active reminder invariant:** Store one-time reminders in `app.reminders` with `due_at timestamptz(3)` (UTC), `scheduled_timezone` provenance, `status IN ('scheduled', 'completed', 'cancelled')`, `version`, and optional AI deadline provenance columns. Enforce at most one active reminder per resource via partial unique index `uq_reminders_resource_active (resource_id) WHERE status = 'scheduled'`.
3. **Derived upcoming/overdue state:** Compute upcoming (`due_at > nowUtc`) and overdue (`due_at <= nowUtc`) from authoritative PostgreSQL time rather than running periodic row-mutation sweeps.
4. **Native `Intl.DateTimeFormat` offset-sampling conversion:** Resolve local wall-clock `(date, time, IANA tz)` inputs by sampling UTC offsets across `[-26h, +26h]` in 30-minute steps and verifying exact round-trip equality. Reject nonexistent spring-forward times outright; require explicit `disambiguation` (`earlier` | `later`) or `expectedOffsetMinutes` for ambiguous fall-back times.
5. **No Stage 12 worker access yet:** Grant `SELECT, INSERT, UPDATE, DELETE` on `app.reminders` strictly to API runtime roles. Worker roles receive zero privileges until Stage 12 introduces its bounded dispatch interface.
6. **Canonical lock order:** `app.users` → `app.resources` (ordered by `id`) → `app.reminders` → `app.background_jobs`.

## Consequences

- Zero new runtime dependencies and zero recurring cost.
- Safe under free-tier server suspension and restarts (`app.reminders` is the durable schedule).
- Cross-owner attachment is impossible even via direct SQL (composite FK `(user_id, resource_id)`).
- Stage 12 can discover due reminders using `ix_reminders_due_dispatch_stage12` without modifying Stage 11 reminder records.
