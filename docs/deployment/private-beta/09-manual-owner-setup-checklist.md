# 09 — Manual Owner Setup Checklist (Future Deployment)

> **Do not perform these steps yet.** Execute only after independent review approves this assessment and `DEPLOY-01`–`DEPLOY-04` (plus optional `DEPLOY-09`) are implemented and verified.

### Step 1 — Neon Free PostgreSQL 18 Project

1. Create a free Neon account (no credit card required) and create a new project explicitly selecting **PostgreSQL 18** in the region closest to you/your testers.
2. Copy the **direct** (non-pooled) owner connection string (`neondb_owner`). Keep it **strictly local** for migrations — never put it in Render runtime env vars.
3. Open Neon's SQL Editor and create the least-privilege runtime role via raw SQL (do **not** use the Neon Console role UI, which auto-grants `neon_superuser`):
   ```sql
   CREATE ROLE saved_resources_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT PASSWORD '<generate-32+-char-random-password>';
   ```
4. Record the `saved_resources_app` connection string with `?sslmode=require` (runtime `DATABASE_URL`).

### Step 2 — Apply Migrations (`0001`–`0006`) from Local Machine

1. Set `DATABASE_MIGRATION_URL` temporarily in your shell (never commit it) to the Neon **direct** owner URL.
2. Run `npm run db:migrate` and then `npm run db:status`.
3. Confirm `applied` lists `0001` through `0006` and `pending: []`.
4. Run a read-only privilege check confirming `saved_resources_app` has `rolsuper = false`, `rolbypassrls = false`, zero access to `app.pgmigrations`, `SELECT` only on `app.foundation_metadata`, and `FORCE ROW LEVEL SECURITY` on all 6 user-owned tables.

### Step 3 — Brevo Free Transactional Email Account

1. Create a free Brevo account (no credit card required; 300 emails/day).
2. Verify your sender email address (for no-domain private beta).
3. Generate an API v3 key (never commit or print it).

### Step 4 — Render Free Web Service

1. Create a free Render account (no credit card required) and connect `https://github.com/YashBhawsar23/SaveDue`.
2. Create a new **Web Service** on the **Free** plan tracking `main`:
   - **Build command:** `npm ci && npm run build`
   - **Start command:** `node apps/api/dist/index.js`
   - **Health check path:** `/ready`
3. Configure **environment variables** in Render (names only — generate fresh random values):
   - `NODE_ENV=production`
   - `API_HOST=0.0.0.0`
   - `API_PORT=10000` (or Render's injected `PORT` wiring)
   - `LOG_LEVEL=info`
   - `API_DOCS_ENABLED=false`
   - `DATABASE_URL` = `saved_resources_app` Neon connection string (`?sslmode=require`)
   - `DATABASE_POOL_MAX=5`
   - `BETTER_AUTH_SECRET` = freshly generated 48-byte random hex/base64 string
   - `APP_PUBLIC_ORIGIN` = `https://<your-service>.onrender.com`
   - `API_PUBLIC_ORIGIN` = `https://<your-service>.onrender.com`
   - `EMAIL_TRANSPORT=brevo`
   - `BREVO_API_KEY` = Brevo v3 API key
   - `EMAIL_FROM_ADDRESS` = verified Brevo sender email
   - `EMAIL_FROM_NAME=SaveDue`
   - `BETA_ALLOWLIST_ENABLED=true`
   - `BETA_ALLOWED_EMAILS=<comma-separated-tester-emails>`
   - `AUTH_RATE_LIMIT_ENABLED=true`
   - `AUTH_TRUST_PROXY=false` (until Render proxy CIDRs are confirmed)
4. Trigger the first deploy and confirm build logs are clean and `/ready` returns HTTP `200`.

### Step 5 — Post-Deploy Smoke Checks

- Complete `10-deployment-verification-and-rollback-plan.md` end-to-end before inviting any tester.
