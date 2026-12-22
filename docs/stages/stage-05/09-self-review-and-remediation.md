# Self-review

Reviewed the inventory in report 03 against API contracts, previous migrations, owner and credential lock order, error paths, no-op and aggregate version behaviour, least privilege, query bounds and CI discovery.

- Kept the credential advisory lock outside organisation code. Shared owner locking across resource mutations and bulk edits. Checked that child writes remain inside the resource update savepoint. Unexpected errors escape and trigger outer rollback.
- Separated list projection from detail at SQL and Zod boundaries. Removed sensitive validation details and sanitised client-error messages even outside production. Added a regression for known lock codes and generic errors.
- Extracted the existing keyset codec to avoid a repository import cycle. No change to cursor meaning. Checked that only the readiness default and fixtures changed for the marker.
- The first post-change check failed because the exact Swagger path list was stale (127 passed, one failed). Added the five paths to the assertion while retaining the full previous set. The test remains exact.
- Corrected an over-broad roadmap text substitution and verified later stages retain their original status. Playwright generates tracked screenshots. Exclude those incidental differences from review.
- Checked fixed SQL fragments, parameter binding, membership deltas, named URL constraint handling, bounded projections and the set-based bulk updates. No confirmed unresolved high-severity issue identified in the reviewed code. Independent review remains required.
- The first full live suite returned 48 passes and one failure. The Stage 04 contention proxy recognises the precise SQL string containing id = $1. The shared lock helper used id=$1, so no timeout was injected and creation returned 201. Restored the original query spelling and retained the test unchanged.
- Stage 05-R independent-review remediation resolved `FIX-S5R-01` through `FIX-S5R-05` plus two minor logging-consistency findings (`packages/shared/src/logging.ts` route templates for `/api/resources/bulk`, `/api/categories*`, `/api/tags*`; safe `organisation.lock_contention` warning in `apps/api/src/app.ts`). See [`10-independent-review-remediation.md`](10-independent-review-remediation.md).
