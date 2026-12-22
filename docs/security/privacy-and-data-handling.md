# Privacy and Data Handling Guidelines

> **Important Disclaimer:** This document establishes engineering privacy principles and future data-handling requirements. It does **not** constitute legal advice, a published privacy policy, or a claim of compliance with GDPR, India's DPDP Act, CCPA, or any other regulatory framework. Formal legal review is required before public launch.

---

## 1. Data Classification Inventory (Planned Application)

| Data Category                 | Examples                                                            | Sensitivity                | Storage Expectations                                         | External AI Boundary                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Authentication secrets**    | Password hash, session token hash, verification/reset token hashes  | **Secret**                 | Strong salted hashes only; never plaintext.                  | **Never transmitted.**                                                                                                                   |
| **Account identity (PII)**    | Email address, display name                                         | **High**                   | Encrypted in transit (TLS); isolated per user.               | **Never transmitted.**                                                                                                                   |
| **Preferences**               | IANA timezone, notification channel toggles, AI opt-out             | **Low–Medium**             | Per-user preference row.                                     | **Never transmitted.**                                                                                                                   |
| **Private notes**             | User-written private annotations on saved links                     | **High (Private)**         | Isolated per user; excluded from logs.                       | **Excluded by default.**                                                                                                                 |
| **Saved resource data**       | Original/normalised URL, manual title/description, categories, tags | **Medium**                 | Isolated per user; reflects personal interests/job searches. | Only approved non-sensitive fields (e.g., user category **names** and sanitised extracted webpage excerpt) sent when AI enrichment runs. |
| **Extracted webpage content** | Public metadata & readable text excerpt                             | **Low–Medium (Untrusted)** | Truncated/bounded text; avoid permanent full-HTML mirroring. | Sent to AI provider only when AI enrichment is enabled.                                                                                  |
| **Reminders & notifications** | UTC due date, read/delivery state                                   | **Medium**                 | Isolated per user; purged on resource/account deletion.      | **Never transmitted.**                                                                                                                   |
| **Operational logs**          | `requestId`, route pattern, status code, latency, error class       | **Low**                    | Structured JSON; strict scrubbing rules.                     | N/A                                                                                                                                      |

## 2. External Provider Boundaries

1. **AI providers (Stage 10):**
   - Accessed strictly through a provider-independent adapter.
   - Prompts exclude private notes, email addresses, user IDs, session identifiers, and unrelated resources by default.
   - Only publicly extracted readable content, target URL metadata, and minimal existing category/tag labels needed for classification are transmitted.
   - Users must eventually be able to opt out of AI enrichment or use the app seamlessly with AI disabled.
   - Provider data-retention/training policies must be reviewed and documented before selecting a production provider.
2. **Email providers (Stage 12):**
   - Transactional emails receive only recipient email, required action/reminder link, and minimal resource label—never private notes or internal tokens beyond single-use verification/reset links.

## 3. Logging Restrictions

Application logs **must never** contain:

- Passwords, password hashes, session tokens, cookies, API keys, or secret environment variables.
- Raw `.env` contents or database connection strings.
- Full private note contents.
- Unredacted verification or password-reset URLs/tokens.
- Full raw HTML dumps of fetched webpages.

Stage 01 enforces this by avoiding secret echoing in Zod validation errors (`formatZodIssues`) and omitting internal exception stacks from client error responses. Stages 03–04 additionally enforce allowlist/template-based route logging (`sanitizeRequestPathForLog`, logging `/api/resources` and `/api/resources/:resourceId` without raw URLs, titles, descriptions, resource IDs, cookies, or SQL details).

## 4. Data Retention, Export, and Deletion Expectations

- **Retention (to be finalised before launch):** Define concrete retention windows for expired sessions, completed/failed background jobs, notification history, usage logs, and encrypted database backups.
- **Export (Stage 14):** Users must be able to download their saved resources, categories, tags, notes, and reminders in documented JSON/CSV formats.
- **Deletion (Stage 03 / 14):** Account deletion must remove primary account records and dependent user-owned data promptly. Resource deletion must remove dependent notes, tags, enrichments, and pending reminders.
- **Backups:** Document clearly before launch how long deleted records may persist in immutable rolling backups before automatic expiry.

## 5. Consent & Pre-Launch Privacy-Policy Requirements

Before public launch:

- Publish a legally reviewed Privacy Policy and Terms of Service.
- Obtain explicit informed consent for optional email reminders, AI processing boundaries (where applicable), and browser extension active-tab extraction.
- Document subprocessors (hosting, DB, AI, email providers) and data residency.
- Provide a real privacy/security contact channel.
- Evaluate data-protection obligations applicable to target jurisdictions (e.g., GDPR, DPDP Act) with qualified counsel.

## Stage 05 organisation

Private means owner access control. This feature supplies no end-to-end encryption or storage encryption guarantee. Notes never enter logs, list bodies, telemetry, browser storage, AI or external processors. Render only as plain text. Exclude from search indexes pending separate privacy review. Treat labels and associations as private. Account deletion cascades to all organisation rows.
