# Stage 12 — Known Issues, Limitations, and Handover

## 1. Local Commands for Exercising Notifications & Email Outbox

```bash
# Start isolated local PostgreSQL, verify migrations & grants
npm run db:local:start
npm run db:status
npm run db:status:test

# Run bounded due-reminder discovery + batch processing (default email transport: disabled)
npm run worker:batch
node apps/worker/dist/index.js --mode=dispatch

# Test local reminder email outbox (writes mode 0o600 JSON files to .local/email-outbox/)
REMINDER_EMAIL_TRANSPORT=local-outbox node apps/worker/dist/index.js --mode=dispatch

# Cleanup aged terminal jobs, expired AI usage ledger, and expired email quota buckets
npm run worker:cleanup
```

## 2. Explicit Scope Boundaries & Unverified External Integrations

- **Hosted scheduler execution:** Not provisioned or tested in Stage 12 (local `batch`/`dispatch` CLI modes are verified; Cloudflare Workers Cron or equivalent free trigger belongs to Stage 19).
- **Live Brevo email delivery:** Not verified without a live API key and verified sender domain/DNS (SPF/DKIM/DMARC). Offline unit tests verify fixed endpoint, `redirect: "error"`, byte caps, timeout, and conservative failure/ambiguity classification.
- **Ambiguous delivery policy:** Deliveries encountering timeout, crash after reservation, mid-flight reset, **any `5xx` (including `503` with `Retry-After`)**, empty/malformed/oversized 2xx responses, or missing/blank `messageId` halt as `ambiguous` rather than risking duplicate external emails. Already-handed-off messages cannot be recalled.
- **Discovery lock overhead trade-off:** Two-phase canonical `users -> resources -> reminders` locking increased 1,000-reminder burst discovery time from `966.93 ms` to `5384.03 ms` (~`769 ms`/batch of 50) prior to `ANALYZE`, retained intentionally for deadlock immunity.
- **Bundle chunk notice:** `apps/web/dist` JS is `508.18 kB` raw (`140.47 kB` gzip), triggering Vite's informational `> 500 kB` warning. Route-level code splitting is deferred to Stage 18.
- **Stage 10 carry-forward:** Deferred automatic enrichment reconciliation (`auto_enrichment_pending = true`) remains intact and unchanged.
- **No push/SMS/recurring reminders/billing:** Strictly out of scope for Stage 12.

## 3. Preserved Uncommitted Private-Beta Work

All pre-existing uncommitted private-beta deployment files and mixed-scope hunks remain intact (`render.yaml`, `docs/deployment/`, `.env.example`, `package.json`, `apps/api/src/{app,config,email,index}.ts`, `apps/api/src/{beta-access.integration.test,private-beta.test,static-web}.ts`, `apps/web/vite.config.ts` build hunk, `scripts/review-archive.mjs` `private-beta` branch, `scripts/{db-migrate-prod,measure-prod-memory}.mjs`). When selectively staging Stage 12 later, verify exact Prettier formatting on any stripped mixed-scope file (especially `scripts/review-archive.mjs`).

## 4. Readiness Classification

**READY FOR INDEPENDENT STAGE 12-R2 REVIEW** — see [15-final-reliability-and-authorization-corrections.md](15-final-reliability-and-authorization-corrections.md), [14-independent-review-remediation.md](14-independent-review-remediation.md), and [11-verification-report.md](11-verification-report.md). Stopped at the independent-review gate; no commit, push, merge, deployment, or Stage 13 work performed.
