# 06 — Authentication and Email Readiness

## Existing Better Auth Configuration (`apps/api/src/auth.ts`)

| Control                     | Current Implementation                                                                     | Production Ready?         |
| --------------------------- | ------------------------------------------------------------------------------------------ | ------------------------- |
| Password hashing            | OWASP `scrypt` 32 MiB (`N=32768, r=8, p=3, dkLen=64`) + CAS legacy rehash                  | **Yes**                   |
| Verification / reset tokens | SHA-256 hashed in `app.verifications`; reset valid 30 min; verify JWT 24 h                 | **Yes**                   |
| Session cookies             | HMAC-SHA256 signed (`BETTER_AUTH_SECRET`), `HttpOnly`, `Secure` (prod), `SameSite=Lax`     | **Yes**                   |
| CSRF / Origin validation    | Enabled (`disableCSRFCheck: false`, `disableOriginCheck: false`), strict `TRUSTED_ORIGINS` | **Yes**                   |
| Server-side revocation      | DB-backed sessions; password change/reset revokes sessions; explicit logout clears         | **Yes**                   |
| Rate limiting               | Durable PostgreSQL `app.rate_limits`; cannot be disabled when `NODE_ENV=production`        | **Yes**                   |
| Hash concurrency limiter    | `AuthWorkLimiter(2, 4)` protects 512 MB RAM from parallel `scrypt` OOM spikes              | **Yes**                   |
| Disabled native auth paths  | 23 native routes disabled (`social`, `change-email`, `delete-user`, etc.)                  | **Yes**                   |
| Email delivery              | **Fail-closed:** throws when `NODE_ENV=production` (no real HTTPS adapter yet)             | **Blocker (`DEPLOY-01`)** |
| Registration restriction    | **Open:** any valid email can call `/api/auth/sign-up/email`                               | **Blocker (`DEPLOY-02`)** |

## Email Delivery Strategy (Zero-Cost, No Custom Domain)

- **Never** enable `EMAIL_TRANSPORT=local-outbox` or disable `requireEmailVerification` in production.
- **For no-domain restricted private beta:** Add a lightweight HTTPS `BrevoEmailAdapter` (`POST https://api.brevo.com/v3/smtp/email`) behind the existing `AuthEmailAdapter` interface in `apps/api/src/email.ts`:
  - Supports 300 emails/day free with zero credit card and no custom domain required.
  - Trade-offs: shared sender reputation (verify inbox/spam folder during tester onboarding) and forced "Sent with Brevo" footer.
- **Once a custom domain is owned (Stage 12/19):** Add `ResendEmailAdapter` (3,000 emails/mo, 100/day, up to 3 verified domains with SPF/DKIM/DMARC).

## Restricted Private-Beta Access Strategy (`DEPLOY-02`)

| Approach                                                                            | Complexity | Abuse Protection | Fits Existing Auth? | Verdict            |
| ----------------------------------------------------------------------------------- | ---------- | ---------------- | ------------------- | ------------------ |
| **Email allowlist env var** (`BETA_ALLOWED_EMAILS`) checked before `/sign-up/email` | Very Low   | Strong           | **Yes (exact fit)** | **Recommended**    |
| Invite-code table + migration                                                       | Medium     | Strong           | Yes (extra DDL)     | Overkill for beta  |
| Completely closed registration                                                      | Very Low   | Strongest        | Owner only          | Good after seeding |
| Hosting-level basic auth                                                            | Low        | Strong           | Adds browser prompt | Optional extra     |

**Recommended:** Enforce a normalized comma-separated `BETA_ALLOWED_EMAILS` allowlist (defaulting to **deny-all** when `BETA_MODE=true` and list is empty) **on the backend registration path** while preserving generic non-enumerating registration responses. No database migration needed.
