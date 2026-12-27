# Stage 19 — Owner Setup Checklist (Gate C Cloud Deployment)

Do **not** paste secrets into chat or commit them to Git. The owner has already created accounts on **Render, Neon, Brevo, Groq, and Cloudflare** (no custom domain; retain Brevo). Execute these steps only after Stage 19-R independent approval and merge to `main`.

## 1. Database Provisioning, Migrations & Post-Migration Owner Grants

- [ ] Generate 4 unique 32+ char CSPRNG passwords for `saved_resources_migrator`, `saved_resources_app`, `saved_resources_worker`, `saved_resources_owner`.
- [ ] Run `docs/deployment/private-beta/remediation/sql/01-provision-managed-pg-roles.sql` in Neon SQL Editor as `neondb_owner` (raw SQL only — never create roles via Neon UI/CLI/API).
- [ ] Apply `0001`–`0018` over the **direct non-pooled** Neon endpoint (forward-only in production):
  ```bash
  DATABASE_MIGRATION_URL="postgresql://saved_resources_migrator:<pw>@<direct-neon-host>/neondb?sslmode=verify-full&channel_binding=require" \
    npm run db:migrate:prod -- up --confirm-production
  ```
- [ ] **MANDATORY:** Run `docs/deployment/private-beta/remediation/sql/01b-post-migration-owner-grants.sql` (because `0017_owner_admin_readonly.sql` auto-grants only for `saved_resources_dev` / `saved_resources_test`, not Neon `neondb`!).
- [ ] Run `docs/deployment/private-beta/remediation/sql/02-verify-privileges-and-rls.sql` and verify all 4 restricted roles, 15 `FORCE RLS` tables, 0 extra `owner` columns, `'stage-12'`, and all 9 Stage 18 indexes.

## 2. Render Free Web Service Secrets (`sync: false` in `render.yaml`)

Generate 3 **pairwise distinct** >= 32-char CSPRNG secrets (`BETTER_AUTH_SECRET`, `WORKER_DISPATCH_SECRET`, `OPS_METRICS_SECRET`):

- [ ] `DATABASE_URL` (`saved_resources_app`, `?sslmode=verify-full`)
- [ ] `DATABASE_WORKER_URL` (`saved_resources_worker`, `?sslmode=verify-full`, same logical Neon endpoint root)
- [ ] `BETTER_AUTH_SECRET`, `WORKER_DISPATCH_SECRET`, `OPS_METRICS_SECRET` (all 3 distinct)
- [ ] `APP_PUBLIC_ORIGIN`, `API_PUBLIC_ORIGIN` (exact `https://<service>.onrender.com`, no trailing slash)
- [ ] `BREVO_API_KEY`, `EMAIL_FROM_ADDRESS` (single-sender verified in Brevo, tracking disabled)
- [ ] `REMINDER_BREVO_API_KEY`, `REMINDER_EMAIL_FROM_ADDRESS`
- [ ] `BETA_ALLOWED_EMAILS` (lowercase comma-separated invite emails)
- [ ] Keep `AI_PROVIDER=disabled` and `AI_ENRICHMENT_ENABLED=false` together until Groq ZDR + free-tier quotas are verified.

## 3. Mandatory Gate C Verification Items (NOT Optional)

- [ ] **GitHub Release Gate:** Run `Controlled Production Deployment Check` with exact approved `main` commit SHA (note: on private repos under GitHub Free, required reviewers are unavailable; workflow enforces `origin/main` ancestry + green CI checks + reproducible build/audit/leak scan).
- [ ] **Manual Render Deploy:** Deploy that exact commit SHA in Render Dashboard (`autoDeploy: false`).
- [ ] **Health & Internal Auth:** `/health` `200`, `/ready` `200`, unauthenticated `/internal/worker/dispatch` and `/internal/ops/metrics` return `401`.
- [ ] **MANDATORY — Owner Administration (`Stage 17.1`):** Register owner account, add `OWNER_USER_ID`, `OWNER_EXPECTED_EMAIL`, and `DATABASE_OWNER_URL` (`saved_resources_owner`), set `OWNER_ADMIN_ENABLED=true`, redeploy, verify `/app/owner` shows metrics + email directory and is denied for non-owner accounts and private tables.
- [ ] **MANDATORY — Unattended Background Scheduling (`infra/cloudflare-scheduler/`):** Set `DISPATCH_URL` and `WORKER_DISPATCH_SECRET` via `wrangler secret put`, deploy `savedue-scheduler`, and confirm automated `0,20,40 * * * *` (`batch`) and `10 3 * * *` / `10 15 * * *` (`cleanup`) executions appear cleanly in Cloudflare & Render logs.
- [ ] **Real Linux `512 MB` RSS & Cold-Start Measurement:** Record live RSS, `workerEvents`, `lastWorkerRssMb`, `peakWorkerRssMb`, and cold-start latency via `GET /internal/ops/metrics`.
- [ ] **Brevo No-Domain Deliverability:** Test verification, password reset, reminder email, and HTTPS unsubscribe to real Gmail/Outlook inboxes.
- [ ] **Neon CU-Hours:** Track consumption during first week (`45–54 CU-hrs/mo` scheduler-only at `0,20,40`); relax to `0,30 * * * *` if trending high.
- [ ] **Off-Provider Encrypted Backup:** Run a real `neondb_owner` logical dump, encrypt immediately with `SDBK01\0` passphrase stored in password manager, delete plaintext dump, store `.enc` off-provider.

## 4. Required Operator Information Before Publishing Legal Pages to External Beta Users

Do **not** invent these values or open `/privacy`, `/terms`, `/contact` to external beta users until replaced:

- `[LEGAL_ENTITY_OR_OPERATOR_NAME]` — Operator full legal name or registered entity name.
- `[JURISDICTION]` — Governing country/state jurisdiction.
- `[OWNER_CONTACT_EMAIL]` — Monitored support, privacy, and security contact email address.
