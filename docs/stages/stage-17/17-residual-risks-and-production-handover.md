# Stage 17 — Residual Risks and Production Handover

## 1. Open / Tracked Residual Risks (Pending Owner Acceptance — Not Marked Accepted)

1. **Private-beta allowlist timing side-channel (`OD-S17-06`, LOW):** Short-circuiting non-allowlisted emails before 32 MiB `scrypt` avoids memory/CPU exhaustion on ~512 MB RAM free-tier hosting while leaking timing (not body content) about allowlist membership.
2. **Better Auth raw-IP `app.rate_limits` rows (`OD-S17-07`):** **RESOLVED in Stage 17-R (`FIX-S17R-04`).** Better Auth `1.7.31` `rateLimit.customStorage.consume` routes all entries through SHA-256 hashed `rl:ba:` keys; zero raw client IPs are written to `app.rate_limits`.
3. **`worker_threads` isolation boundary (`C-01`, INFORMATIONAL):** Passing `env: {}` (`SEC-S17-011`) removes inherited secrets; V8 heap/timeout limits prevent OOM/hangs, though it is not an OS/seccomp sandbox.
4. **No `robots.txt` check & process-local host pacing (`C-08`, INFORMATIONAL):** Documented responsible-fetching limitation.
5. **Single-key per-email auth lockout (`A-07`, LOW):** Allows temporary 15m sign-in / 1h reset suppression if a victim's email is known.
6. **Non-published legal routes (`OD-S17-01`–`03`, PUBLIC-LAUNCH BLOCKER):** `/privacy`, `/terms`, and `/contact` plus real grievance email and manual data-access policy must be finalised before general public launch.
7. **Stage 17 mixed working tree:** Pre-existing uncommitted private-beta files (`render.yaml`, `docs/deployment/`, `static-web.ts`, `db-migrate-prod.mjs`, `measure-prod-memory.mjs`, `beta-access.integration.test.ts`, `private-beta.test.ts`, and mixed hunks in `app.ts`/`config.ts`/`email.ts`/`index.ts`/`.env.example`/`vite.config.ts`/`package.json`/`review-archive.mjs`) remain preserved in the working tree and clearly separated from Stage 17 changes.

## 2. External Production Verification Required in Stage 19 / 20

- Verify Render's authoritative load-balancer CIDRs and configure `AUTH_TRUST_PROXY=true` + `TRUSTED_PROXY_CIDRS` (`OD-S17-05`).
- Verify HTTPS/TLS termination, `HSTS`, and `Secure` (`__Secure-` prefix) cookie flags end-to-end on the live production domain.
- Confirm Groq Console Data Controls (`ZDR` vs 30-day troubleshooting log retention) before enabling `AI_PROVIDER=groq` (`OD-S17-04`).
- Schedule `npm run worker:cleanup` (or external cron trigger) for terminal job, AI ledger, email quota, and unsubscribe-token cleanup.
- Verify production sender DNS (SPF/DKIM/DMARC) and live transactional email delivery.
- Add edge/cache protection (or short 1–2s response cache) on unauthenticated `GET /ready` if exposed publicly.
- Confirm backup PITR retention window and perform restore drill in Stage 19.
