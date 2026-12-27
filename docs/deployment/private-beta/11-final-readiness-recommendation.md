# 11 — Final Private-Beta Readiness Recommendation

## Readiness Classification

**`READY AFTER SPECIFIED REMEDIATION`**

## Evidence-Based Justification

SaveDue (`origin/main` `9000965`, Stage 07 commit `3e7cdbe`) passes all local and remote CI quality gates with zero dependency vulnerabilities (`202/202` unit/component tests, `57/57` PostgreSQL 18 integration tests, `4/4` Playwright E2E tests, clean axe-core scans, `129.40 kB` gzip JS bundle, `122.9 MB` combined local benchmark+API RSS). Its PostgreSQL schema (`0001`–`0006`), `FORCE ROW LEVEL SECURITY` isolation, OWASP `scrypt` hashing, session revocation, CSRF/Origin checks, and strict production config validation are well suited for a zero-cost restricted private beta.

It is **not** classified `READY FOR RESTRICTED PRIVATE BETA` yet because four explicit, low-complexity blockers prevent safe startup/operation in production:

1. **`DEPLOY-01` (Critical):** No production HTTPS email adapter exists (`config.ts` and `email.ts` intentionally fail closed on `NODE_ENV=production`).
2. **`DEPLOY-02` (Critical):** `POST /api/auth/sign-up/email` has no invite/allowlist restriction to protect private-beta access and free-tier quotas.
3. **`DEPLOY-03` (High):** `scripts/db-bootstrap-roles.mjs` is loopback/superuser-only; managed PostgreSQL (Neon Free PG 18) requires a dedicated raw-SQL provisioning step creating non-superuser, `NOBYPASSRLS` role `saved_resources_app` prior to migrating.
4. **`DEPLOY-04` (High):** Fastify does not yet serve compiled `apps/web/dist` static files / SPA fallback for a single-origin deployment.

## Recommended Stack (`NFR-COST-001`: ₹0 / \$0 per month)

- **Compute (single origin):** **Render Free** Web Service (512 MB RAM, 750 hrs/mo, 15-min idle spin-down, commercial use allowed, no card required).
- **Database:** **Neon Free** PostgreSQL 18 (1 GB storage, 100 CU-hrs/mo, raw SQL custom roles + `FORCE RLS`, non-expiring, 6-hour PITR; **never** use Render's 30-day expiring free PG).
- **Email (no custom domain):** **Brevo Free** HTTPS API (300 emails/day, no card required; transition to Resend once a custom domain is owned).
- **CI/CD:** Existing **GitHub Actions** workflow.

## Recommended Next Step

1. Obtain owner review and approval of this assessment.
2. Implement the minimal, targeted pre-deploy remediation stage (`DEPLOY-01`, `DEPLOY-02`, `DEPLOY-04`, optional `DEPLOY-09`, plus Node.js 26 runtime check `DEPLOY-06`).
3. Execute the manual owner setup checklist (`09-manual-owner-setup-checklist.md`) and post-deploy verification (`10-deployment-verification-and-rollback-plan.md`).
4. Proceed to Stage 08 (durable PostgreSQL-backed background jobs) once private-beta live testing is stable.
