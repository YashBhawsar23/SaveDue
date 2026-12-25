# Stage 11 — Known Issues, Limitations, and Handover

## 1. Explicit Scope Boundaries & Deferred Work

- **Stage 12 notification delivery:** Stage 11 does **not** create in-app notification rows, send emails, manage notification preferences, or grant worker roles access to `app.reminders`. Becoming overdue never claims a notification was delivered.
- **Stage 12 dispatch contract:** See [03-reminder-architecture-and-state-machine.md](03-reminder-architecture-and-state-machine.md) for the bounded due-reminder discovery index (`ix_reminders_due_dispatch_stage12`), idempotency key convention, and pre-dispatch ownership/version revalidation contract.
- **Stage 10 operational carry-forward:** Deferred automatic enrichment (`auto_enrichment_pending = true`) still requires recurring batch execution or periodic reconciliation before continuous-mode production operation.
- **No recurring reminders:** Stage 11 implements strictly **one-time** revisit reminders, with at most one active reminder per resource.

## 2. Minor Known Limitations

1. **Completed-resource scheduling:** Marking a resource `completed` atomically completes its active reminder. Creating a brand-new reminder explicitly afterward is currently permitted without resetting `progress_status` back to `unreviewed`; the UI displays both the `Completed` progress badge and the active reminder clearly.
2. **DST `tomorrow` preset:** `tomorrow` targets `09:00` local time on the next calendar day. In standard IANA timezones `09:00` is unambiguous; if an unusual historical timezone transition ever overlapped `09:00`, the server rejects it with `422 AMBIGUOUS_LOCAL_TIME` so the user can choose explicitly.
3. **Concurrent default v8 coverage timeout:** Under default parallel `npm run test:coverage`, pre-existing unchanged `stage06r2.test.tsx` exceeded the `5000ms` default test timeout under v8 instrumentation; `npx vitest run --coverage --maxWorkers=1` passed `37/37` files (`299/299` tests) cleanly. `npm ci` also passed cleanly (`0` vulnerabilities).
4. **Live Groq API:** Remains unverified without a live API key; Stage 11 AI deadline scheduling works with deterministic fixtures and allows unrestricted manual reminders when AI is disabled or unavailable.
5. **Preserved private-beta uncommitted work:** Pre-existing private-beta deployment preparation changes remain uncommitted in the working tree. When selectively staging Stage 11 later, stage only the `|reminders` hunk of `apps/web/vite.config.ts` and leave `package.json`, `render.yaml`, `docs/deployment/`, and private-beta scripts separate.

## 3. Readiness Classification

**READY FOR INDEPENDENT STAGE 11-R REVIEW** (all Stage 11-R remediations, `npm ci`, `npm run check`, standalone coverage `--maxWorkers=1`, live PostgreSQL `18.6` integration `18/18` / `95/95`, `reminders.integration.test.ts` × 5 consecutive repeats, least-privilege grants & `FORCE RLS`, worker CLI modes, dependency audit, bundle leak check, Playwright E2E `7/7`, and axe-core checks passed). See [13-independent-review-remediation.md](13-independent-review-remediation.md). Stopped at the independent-review gate — no commit, push, merge, deployment, or Stage 12 work performed.
