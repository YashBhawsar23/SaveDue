# Stage 17 — Privacy Policy, Terms and Owner Decisions

> **Draft Status — NOT PUBLISHED.** Approved homepage intentionally omits non-existent `/privacy`, `/terms`, and `/contact` routes. Do **not** publish placeholder legal documents as final. All `[OWNER INPUT REQUIRED]` items must be supplied and legally reviewed before public launch.

## 1. Draft Privacy Notice Outline (Grounded in Actual SaveDue Behaviour)

- **Controller / Operator:** `[OWNER INPUT REQUIRED: Legal name / entity, jurisdiction, address]`
- **Grievance / Privacy / Security Contact:** `[OWNER INPUT REQUIRED: Real monitored email address]`
- **What we collect:** Account email, display name, password hash (`scrypt`), session records, timezone, saved URLs, manual titles/descriptions/personal notes, categories/tags, extracted public webpage text (when extracted), optional AI enrichment output (when opted in), reminders, notifications, and consent preferences.
- **No end-to-end encryption claim:** Data is isolated per account in PostgreSQL (`FORCE ROW LEVEL SECURITY`) and protected in transit via HTTPS/TLS, **not** E2E/zero-knowledge encrypted.
- **Third-party processors (only as enabled):**
  - Hosting & database: `[OWNER INPUT REQUIRED: Confirm final providers, e.g., Render + Neon, and storage region]`
  - Transactional email: Brevo (when `EMAIL_TRANSPORT=brevo`) for verification, reset, and opt-in generic reminder emails (zero saved URLs/titles/notes).
  - Optional AI enrichment: Groq (disabled by default; opt-in per account; zero personal notes/emails/raw query URLs sent; owner to confirm ZDR setting in Groq Console).
  - Zero third-party analytics, ad pixels, or tracking cookies.
- **Retention & deletion:** Active data retained until deleted by the user. Immediate password-confirmed account deletion removes all user-owned records (`app.users` cascade). Quota ledgers keep SHA-256 hashed bucket keys briefly (1–35 days). Managed DB backups roll off per `[OWNER INPUT REQUIRED: provider PITR window]`.
- **Your choices & rights:** Edit/delete links, opt out of AI or emails at any time, delete account permanently, or submit data-access / grievance requests to `[OWNER INPUT REQUIRED: contact email]`. _(Note: automated JSON/CSV export is deferred in Stage 14.)_

## 2. Draft Terms of Service Outline (Owner / Legal Review Required)

- Service provided `"as is"` during private beta (`₹0` free tier, no uptime SLA).
- Acceptable use: users must only save lawful URLs; no abuse, scraping bypass, or credential stuffing.
- AI enrichment disclaimer: AI summaries/deadlines are automated suggestions requiring user review and may be inaccurate.
- Termination & suspension rights (including beta allowlist control).
- Governing law & dispute forum: `[OWNER INPUT REQUIRED: e.g., India / specific city]`.

## 3. Explicit Owner Decisions Required Before Public Launch

| ID          | Decision Required                                                                                                          | Current Posture                                                                 | Target Gate                          |
| ----------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------ |
| `OD-S17-01` | Supply legal operator name, real privacy/security/grievance contact email, and governing jurisdiction                      | Absent (`SECURITY.md` placeholder)                                              | Before external beta / public launch |
| `OD-S17-02` | Decide whether `/privacy`, `/terms`, and `/contact` routes ship prior to public beta (and link in `HomeFooter` & `Layout`) | Omitted cleanly (no dead links)                                                 | Before public launch                 |
| `OD-S17-03` | Confirm manual data-access / portability process while Stage 14 export remains deferred                                    | Deferred                                                                        | Before public launch                 |
| `OD-S17-04` | Confirm Groq Console Data Controls (ZDR vs 30-day troubleshooting retention) before setting `AI_PROVIDER=groq`             | AI disabled by default                                                          | Stage 19 / pre-enablement            |
| `OD-S17-05` | Confirm Render proxy CIDRs before changing `AUTH_TRUST_PROXY` from `"false"` to `"true"`                                   | `AUTH_TRUST_PROXY=false` in `render.yaml`                                       | Stage 19                             |
| `OD-S17-06` | Accept residual timing difference when `BETA_ALLOWLIST_ENABLED=true` (DoS protection on ~512 MB RAM host)                  | Enabled in `render.yaml`                                                        | Pre-beta sign-off                    |
| `OD-S17-07` | Better Auth raw-IP `app.rate_limits` rows                                                                                  | **RESOLVED IN STAGE 17-R** (`customStorage` SHA-256 `rl:ba:` keys in `auth.ts`) | Closed (`FIX-S17R-04`)               |
