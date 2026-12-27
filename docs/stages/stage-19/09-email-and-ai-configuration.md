# Stage 19 — Email (Brevo) and Optional AI (Groq) Configuration

## 1. Brevo Free Email Configuration

- **Verified 2026 free quota:** `300` emails/day combined across transactional and marketing mail, no rollover, no credit card required (includes Brevo branding).
- **Two logically separate paths:**
  1. **Auth email (`EMAIL_TRANSPORT=brevo`):** Verification and password-reset links sent directly by the API using `BREVO_API_KEY` (never passed to the spawned worker child).
  2. **Reminder email (`REMINDER_EMAIL_TRANSPORT=brevo`):** Sent by the spawned worker child using `REMINDER_BREVO_API_KEY` (can be a dedicated Brevo API key).
- **Quota protection:** `render.yaml` caps `REMINDER_EMAIL_GLOBAL_DAILY_LIMIT=100`, `REMINDER_EMAIL_GLOBAL_HOURLY_LIMIT=25`, and `REMINDER_EMAIL_PER_USER_DAILY_LIMIT=10`, reserving at least `200` emails/day for authentication flows.
- **Privacy & deliverability (Gate C owner checklist):**
  - Disable email open/click tracking in Brevo settings.
  - Complete sender verification (SPF/DKIM/DMARC records if using a custom domain; note single-sender free setup without custom domain has stricter deliverability limits — test to Gmail/Outlook during Gate C).
  - Verify one-click/in-page unsubscribe links work against `APP_PUBLIC_ORIGIN` (`/unsubscribe?token=...`).

## 2. Optional Groq Free AI Enrichment Configuration

- **Default in `render.yaml` & `.env.example`:** `AI_PROVIDER=disabled` **and** `AI_ENRICHMENT_ENABLED=false` together. `apps/api/src/config.ts` fails closed on contradictory combinations (e.g., `AI_ENRICHMENT_ENABLED=true` with `AI_PROVIDER=disabled`, or `AI_ENRICHMENT_ENABLED=false` with `AI_PROVIDER=groq`). SaveDue remains 100% functional without AI.
- **Verified 2026 free-tier profile:** Organization-level caps (typically ~`10` RPM / `100` RPD / `8k` TPM / `200k` TPD per free model — verify exact active model quotas in Groq Console before enabling).
- **Privacy requirement before enabling `AI_PROVIDER=groq`:**
  - Groq does not train on customer API data, but keeps `30-day` temporary troubleshooting logs by default.
  - Enable the self-serve **Zero Data Retention (ZDR)** toggle in Groq Console before storing `AI_API_KEY` on Render.
- **Data minimization preserved:** Personal notes, email addresses, passwords, and authentication tokens are never sent to the AI adapter. Quota ledger (`app.ai_usage_ledger`) enforces per-minute, per-day, and per-user bounds in PostgreSQL.
- **Live provider status in Gate A:** `NOT VERIFIED` (no live API keys used in local lab or CI).
