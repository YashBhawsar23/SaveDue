# 12 — Deployment and Rollback Runbook

## 1. Pre-Deployment Checklist

- [ ] Approved commit is merged to `main` and all GitHub Actions CI jobs pass.
- [ ] Local `npm audit` reports zero unmitigated vulnerabilities.
- [ ] Neon Free PostgreSQL 18 roles provisioned via `sql/01-provision-managed-pg-roles.sql` (non-`neon_superuser`).
- [ ] Migrations `0001`–`0006` applied via `npm run db:migrate:prod -- up --confirm-production`.
- [ ] `sql/02-verify-privileges-and-rls.sql` returns expected least-privilege and `FORCE RLS` results.
- [ ] Brevo sender verified and click/open tracking disabled globally in the Brevo dashboard.
- [ ] All Render environment variables set (`autoDeploy: false`, `AUTH_TRUST_PROXY=false`, `BETA_ALLOWLIST_ENABLED=true`).

## 2. Controlled Deployment Sequence

1. Trigger a **manual** deploy of the approved commit in Render (`SaveDue` web service).
2. Watch build logs for `npm ci && npm run build` completion and confirm zero errors or source maps generated.
3. Verify liveness: `GET https://<SERVICE>.onrender.com/health` returns `200 {"status":"ok","service":"api"}`.
4. Verify readiness (manually, once): `GET https://<SERVICE>.onrender.com/ready` returns `200 {"status":"ready","service":"api"}`.
5. Verify security headers (`HSTS`, `CSP`, `X-Frame-Options`, `nosniff`, `no-referrer`, `Permissions-Policy`) and `GET /api/does-not-exist` → JSON `404` with `cache-control: no-store`.
6. Verify `/docs` returns `404` and `/assets/*.map` returns `404`.
7. Smoke-test private beta:
   - Attempt signup with a non-allowlisted test address → generic `200`, zero email sent, zero DB row created.
   - Sign up with an allowlisted owner email → verification email arrives plain-text with no tracking redirects/pixels.
   - Verify email, sign in, create/search/edit/delete a synthetic resource, confirm isolation and clean sign-out.
8. Confirm Neon Free and Brevo Free quota dashboards stay within ₹0 / \$0 limits.

## 3. Rollback Procedures

### Application Rollback (Render Free)

1. In Render Dashboard → **Events / Deploys**, select the previous known-good deploy and click **Rollback**.
2. Confirm `/health` returns `200` and `/ready` returns `200`.
3. Rotate `BETTER_AUTH_SECRET` if rolling back due to a credential or session compromise (invalidates all active sessions immediately).

### Access Restriction Emergency Stop

- Remove affected email(s) from `BETA_ALLOWED_EMAILS` in Render and restart the service.
- Existing sessions for removed accounts are revoked automatically on the next protected API request (`403 BETA_ACCESS_RESTRICTED`).

### Database Rollback

- Forward-only migrations (`0001`–`0006`): **never** drop/reset production tables or run ad-hoc `down` scripts.
- Within 6 hours: restore via **Neon PITR** to a timestamp immediately before the faulty change.
- Beyond 6 hours: restore the latest owner-taken `pg_dump --format=custom --schema=app` archive into a fresh disposable Neon database using `pg_restore --exit-on-error --single-transaction`, re-verify with `sql/02-verify-privileges-and-rls.sql`, then update `DATABASE_URL` in Render.

### Email Kill Switch

- If Brevo credentials leak, revoke the API key immediately in Brevo Dashboard, rotate it in Render, and verify `/ready` stays healthy (read-only operations continue unaffected).
