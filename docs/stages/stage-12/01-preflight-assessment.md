# Stage 12 — Preflight Assessment

- **Repository:** `F:\saved-resources`
- **Branch:** `feature-testing`
- **Baseline:** Fast-forwarded cleanly to approved Stage 11 `origin/main` merge commit `6a1b5389e3320d9785c0034975a79f3db0a76bdd` (PR #11).
- **Runtime:** Node.js `26.15.1`, npm `11.21.3`, PostgreSQL `18.6`.
- **Previous migrations:** `0001`–`0013` present and preserved byte-for-byte.
- **Stage 11 handover contract:** Confirmed `ix_reminders_due_dispatch_stage12` exists on `app.reminders` (`(due_at ASC, id ASC) WHERE status = 'scheduled'`), occurrence key `reminder:<id>:<due_at_epoch_ms>:<channel>`, and worker roles have zero direct table grants on `app.reminders`.
- **Existing queue infrastructure:** Reuses Stage 08 `app.background_jobs` lease-fencing, bounded retry/backoff, dead-letter, shutdown grace, and cleanup mechanisms.
- **Existing email abstraction:** Inspected approved baseline `HEAD:apps/api/src/email.ts` (independent of uncommitted private-beta email files). Stage 12 introduces its own provider-independent reminder email adapter inside `apps/worker/src/notifications/`.
- **Preserved uncommitted private-beta work:** All pre-existing uncommitted files (`render.yaml`, `docs/deployment/`, `.env.example`, `package.json`, `apps/api/src/{app,config,email,index}.ts`, `apps/api/src/{beta-access.integration.test,private-beta.test,static-web}.ts`, `apps/web/vite.config.ts` build hunk, `scripts/review-archive.mjs` `private-beta` branch, `scripts/{db-migrate-prod,measure-prod-memory}.mjs`) remain preserved intact.
