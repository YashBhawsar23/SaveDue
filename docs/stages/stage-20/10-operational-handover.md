# Stage 20 — Operational Handover

## Active Production Topology (₹0 / \$0 Monthly)

- **Web + API (single origin):** Render Free (`savedue-private-beta`, Singapore, `512 MB RAM`, `0.1 CPU`, `autoDeploy: false`).
- **Database:** Neon PostgreSQL 18 Free (`production` branch, `neondb`, TLS `sslmode=verify-full`, 4 restricted roles, `FORCE RLS` on 15 tables, migrations `0001`–`0019`).
- **Background Worker:** Immediate in-process dispatch + unattended Cloudflare Workers Free Cron scheduler (`POST /internal/worker/dispatch`).
- **Transactional Email:** Brevo Free (`300/day` shared cap; reminders capped at `100/day`). Direct non-hyperlinked HTML + plain-text URLs prevent click-tracking token rewriting.
- **Optional AI Enrichment:** Groq (`openai/gpt-oss-20b`, opt-in per user, bounded retries & diagnostics, gracefully disabled if quota hit or unconfigured).
- **Monitoring:** UptimeRobot Free (`5-min` `/health` ping) + protected `GET /internal/ops/metrics` (`OPS_METRICS_SECRET`).
- **Owner Overview:** `/app/owner` (`OWNER_ADMIN_ENABLED`, read-only restricted `saved_resources_owner` role).

## Key Operational Runbooks

- **Deployment & rollback:** Manual Render deploy from `main` (`autoDeploy: false`); CI gate via `.github/workflows/deploy-approval.yml` + `scripts/verify-deploy-ci.mjs`.
- **Database backups & recovery:** `scripts/db-prod-backup.mjs` + `docs/stages/stage-19/12-backup-recovery-and-rollback.md`. Migrations are strictly **forward-only** in production.
- **PWA updates & emergency retirement:** `docs/stages/stage-19-1-pwa/07-deployment-update-and-rollback-runbook.md` (deploy self-unregistering kill-switch worker at `/sw.js` — never simply delete `/sw.js`).
- **Incident triage:** Check `GET /health`, `GET /ready`, `GET /internal/ops/metrics` (with bearer secret), Render logs (redacted structured JSON), Neon console (CU-hrs/storage), Cloudflare scheduler logs, and Brevo delivery dashboard.

## Important Free-Tier Watch Items

- **Render 750 hrs/mo:** Continuous 24/7 `5-min` UptimeRobot pinging consumes `~744 hrs/mo` on a 31-day month — keep only one free web service in the Render workspace or expect potential end-of-month suspension if extra services run concurrently.
- **Neon 100 CU-hrs/mo & 1 GB storage:** Keep scheduler cadence tuned (`0,20,40` vs `0,30` fallback) and monitor storage growth.
- **Brevo 300 emails/day:** Never raise reminder caps above `100/day` without confirming auth email headroom (`>=200/day`).
- **Never disable `BETA_ALLOWLIST_ENABLED`** until `S20-BLK-01` (proxy IP rate limiting) and public-launch owner sign-off are complete.
