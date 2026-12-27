# 10 — Deployment Verification and Rollback Plan

## 1. Post-Deploy Verification Checklist

1. **Liveness & Readiness:**
   - `GET https://<app>.onrender.com/health` returns `200`.
   - `GET https://<app>.onrender.com/ready` returns `200` (confirms PostgreSQL connection + `stage-07` marker).
   - `GET https://<app>.onrender.com/docs` returns `404` (API docs disabled in production).
2. **Security Headers & Cookies:**
   - `curl -I https://<app>.onrender.com/app` confirms `x-content-type-options: nosniff`, `x-frame-options: DENY`, `referrer-policy: no-referrer`, `strict-transport-security` (once `DEPLOY-09` lands).
   - Sign-in cookie carries `Secure; HttpOnly; SameSite=Lax`.
3. **Private-Beta Access Gate:**
   - Attempt signup with an **unlisted** email → receives generic response, **no row created** in `app.users`, **no email sent**.
   - Attempt signup with an **allowlisted** owner/tester email → verification email arrives (check spam folder on Brevo shared sender).
4. **Core Functional Smoke Test:**
   - Verify email, sign in, save URL-only link, edit title/description/note/category/tags, search by title & private note (confirm note body omitted from list JSON), test date filter, sort, pagination, reload, sign out, and password reset.
5. **Multi-User Isolation Check:**
   - With a second allowlisted test account, verify zero cross-account visibility of resources, notes, categories, tags, or search hits.
6. **Memory & Cold-Start Check:**
   - Inspect Render Free metrics dashboard for idle/active RAM (<512 MB target) and cold-start duration after 15 min idle.
7. **Backup & Restore Drill:**
   - Run `pg_dump` (encrypted locally) against Neon and restore into a disposable database/branch; verify `db:status` and row counts.

## 2. Rollback Plan

| Failure Scenario                   | Immediate Action                                                                                                  |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Bad app deploy (code/config issue) | Use Render dashboard **Rollback** to the previous successful deploy (no DB change needed for app-only fixes)      |
| Suspected beta abuse / email spike | Set `BETA_ALLOWED_EMAILS=""` on Render (fail-closed deny-all) and/or revoke Brevo API key                         |
| Compromised `BETTER_AUTH_SECRET`   | Rotate secret on Render (invalidates all signed session cookies immediately); force password resets if needed     |
| Compromised DB role password       | Rotate `saved_resources_app` password via SQL in Neon and update `DATABASE_URL` in Render                         |
| Failed schema migration            | Restore from pre-migration `pg_dump` or Neon 6-hour PITR branch; verify `0006` down only on disposable copy first |
| Service suspension / quota hit     | Export data via `pg_dump`; app returns clean 429/503 without charging any card                                    |
