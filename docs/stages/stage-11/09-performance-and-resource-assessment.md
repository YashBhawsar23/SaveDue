# Stage 11 — Performance and Resource Assessment

- **Zero new runtime dependencies:** Timezone/DST conversion uses native `Intl.DateTimeFormat` with a bounded 64-entry formatter cache (`FORMATTER_CACHE`).
- **Zero N+1 queries:**
  - `GET /api/resources` joins `app.reminders` once via `LEFT JOIN ... AND status = 'scheduled'` using partial unique index `uq_reminders_resource_active`.
  - `GET /api/reminders` joins `app.resources` once in a single bounded, keyset-paginated query using `ix_reminders_user_scheduled_due`.
- **No periodic full-table scans:** Upcoming/overdue status is derived from `due_at` and authoritative server time on read.
- **Deterministic cursor pagination:** Both `/api/reminders` and `/api/resources?sort=reminder-asc` use bounded `LIMIT + 1` keyset pagination with opaque owner-scoped anchors.
- **512 MB backend target:** Adds zero background timers, zero in-memory queues, and zero external SDKs.
- **Zero-cost compliance (`NFR-COST-001`):** Strictly ₹0 / $0 per month; relies solely on existing PostgreSQL 18.6, Fastify, React, and native runtime APIs.
