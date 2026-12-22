# Stage 04 — Self-Review and Final Reverification

- **Updated:** 2026-12-22 (Stage 04-R)
- **Scope:** Review of complete Stage 04 + Stage 04-R diff against Stage 03 baseline `907c302` (`origin/main` `2804644`).

## 1. Self-Review Checklist & Findings

| Finding                                                                                                                                                                                     | Severity                   | Resolution                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `FIX-S4R-01`: 8 URL-validation edge-case bypasses (percent-encoded/trailing-dot/fullwidth IPv4, IPv6 empty port, `..` DNS label, malformed `%zz`/`%`), unpaired surrogates, pre-trim ctrl.  | High (resolved in 04-R)    | Hardened `resource-url.ts` (post-parse canonical IPv4 invariant, raw authority parser, DNS label check, percent & surrogate checks).   |
| `FIX-S4R-02`: `updateResource`/`deleteResource` lacked `app.users FOR UPDATE` owner lock (lock-order inversion risk vs account deletion).                                                   | Medium (resolved in 04-R)  | Added `app.users FOR UPDATE` first in both functions + narrow `55P03`/`40P01` → retryable `503` (`Retry-After: 1`) in routes.          |
| `FIX-S4R-03`: Integration gaps (`max: 1` typo instead of `poolMax: 1`, incomplete auth matrix, cross-user cursor/DML/policy denials, read rate limit, disabled request logging in privacy). | Medium (resolved in 04-R)  | Fixed `poolMax: 1`, completed 5-route auth & isolation matrices, added read+write spoof tests, enabled `disableRequestLogging: false`. |
| `FIX-S4R-04`: Prior cascade rollback rejected _before_ executing `DELETE FROM app.users`; create-vs-delete race ran at quota limit.                                                         | Medium (resolved in 04-R)  | Executed actual `DELETE`, confirmed cascade `0` rows inside tx, failed before `COMMIT`, verified restore, then delete + re-register.   |
| `FIX-S4R-05`: Traceability omitted individual `CRIT-01`–`CRIT-68` rows; 14 repo docs stale; `128 B` vs `128 chars` explanation inaccurate; migration `0004` rollback/reapply unverified.    | Medium (resolved in 04-R)  | Rebuilt `20 + 68` matrix, updated all 14 docs + `ADR-0015`, verified `512 B` UTF-8 key + `2048 B` URL, tested `0004` down/up on test.  |
| Prior Stage 04 items (`SAVEPOINT sp_resource_update`, explicit `204` OpenAPI description, `api.test.ts` path list, `SAVEPOINT sp_xfer`).                                                    | Low–Med (retained from 04) | All preserved cleanly.                                                                                                                 |
| Checked `saved_resources_dev` isolation and migrations `0001`–`0003` immutability.                                                                                                          | Clear                      | `saved_resources_dev` untouched (`0` users, `0` resources, `stage-04`); `0001`–`0004` unmodified in Stage 04-R.                        |
| Checked `apps/web` bundle isolation and zero new deps.                                                                                                                                      | Clear                      | `276.55 kB` / `79.18 kB` gzip (unchanged), `WEB_BUNDLE_SECRET_HITS=0`, `0` new deps.                                                   |

## 2. Final Readiness Recommendation

- **Recommendation:** **READY FOR FINAL INDEPENDENT STAGE 04 APPROVAL**
- See [`09-remediation-and-reverification.md`](09-remediation-and-reverification.md) for the complete Stage 04-R remediation summary and exact verification evidence.
- No commit, push, merge, deployment, or Stage 05 work has been performed.
- Remote CI (`CRIT-68`) remains `NOT VERIFIED` until project-owner-authorised push.
