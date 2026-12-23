# Stage 07-R — Final Navigation Privacy Correction (`Stage 07-R2`)

## 1. Confirmed Root Cause

In `apps/web/src/router.tsx`, the client-side history scope marker (`__srScope`) was not preserved across exceptional dirty-navigation `popstate` recovery paths (missing history index `targetIdx === null`, duplicate/unexpected index `targetIdx === prevIdx`, and rapid `popstate` while a confirmation dialog was already pending):

1. `PendingPopState` did not capture `fromScope` (the dirty page's own `__srScope`) or `targetScope` (the target entry's original `targetLoc.historyScope`).
2. When restoring the dirty entry inside `onPopState`, `readHistoryScope()` read the **target** entry's scope from live `window.history.state` and stamped it onto the **dirty** entry.
3. When confirming navigation in the fallback `else` branches, the router assigned `activeSearchScopeRef.current` (the **currently authenticated session's** scope) to any `/app?...` target URL — restamping a foreign or unassociated `/app?q=...` entry with the active user's scope and bypassing `LibraryPage`'s fail-closed privacy guard.

## 2. Pre-Fix Reproduction Evidence

Before modifying `apps/web/src/router.tsx`, the 6 new tests in `apps/web/src/stage07.test.tsx` (`Stage 07-R2 dirty-navigation history scope preservation`) were executed independently and deterministically reproduced **4 failures**:

- Missing history index + Alice's scope: `window.location.search` became `?q=AliceSecretMissingIdx` (restamped with Bob's scope).
- Duplicate history index (`__srIdx: 0`) + Alice's scope: restamped with Bob's scope.
- Unassociated entry (`null` scope, missing index): `window.location.search` became `?q=UnassociatedSecret`.
- Cancelling dirty navigation to Alice's entry: dirty page's `__srScope` was overwritten from Bob's `s_1692e6a2094331a6` to Alice's `s_5e0ffbdd098d3787`.

## 3. Exact Implementation Changes

- **`apps/web/src/router.tsx`:**
  - Extended `PendingPopState` with `fromScope: string | null` and `targetScope: string | null`.
  - Added `currentScopeRef = useRef<string | null>(location.historyScope)` synced alongside `currentPathRef`.
  - Restored dirty entries using `fromScope` (or `pendingPopRef.current.fromScope` during rapid `popstate`) instead of `readHistoryScope()`.
  - Restored confirmed fallback targets using `active.targetScope` instead of `activeSearchScopeRef.current`, preserving foreign scopes, unassociated `null` scopes, and valid same-session scopes verbatim.
- **`apps/web/src/stage07.test.tsx`:**
  - Added 6 focused regression tests covering missing index, duplicate index, unassociated entry, dirty cancellation, valid same-session restoration, and cross-tab account change while a dirty confirmation dialog is pending.
- **`scripts/review-archive.mjs`:**
  - Extended `--stage` allowlist to accept `07-r2` (requiring this report in addition to all Stage 07-R required paths).

No database migrations, backend code, dependencies, authentication logic, or persistent storage were modified.

## 4. Targeted Regression Evidence

After applying the fix, `npx vitest run apps/web/src/stage07.test.tsx -t "Stage 07-R2 dirty-navigation history scope preservation"` passed **6/6 tests** in `1.25s` (exit code `0`).

## 5. Full Verification Results

| Check                        | Command                    | Result                                                                                                                                |
| ---------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Full check pipeline          | `npm run check`            | **PASS** (exit `0`) — `format:check`, `lint` (0 warnings), `typecheck` (5/5), **`vitest` 23/23 files / 202/202 tests**, `build` (5/5) |
| Production bundle            | `vite build`               | `index-ZpPpv_y3.js` `484.96 kB` (`129.40 kB` gzip), CSS `30.80 kB` (`6.63 kB` gzip)                                                   |
| PostgreSQL integration tests | `npm run test:integration` | **PASS** (exit `0`) — **9/9 files, 57/57 tests**                                                                                      |
| Playwright E2E               | `npm run test:e2e`         | **PASS** (exit `0`) — **4/4 tests** (`auth` 23.3s, `stage06` 27.5s + 7.5s R2, `stage07` 17.9s)                                        |
| Dependency audit             | `npm audit`                | **PASS** (exit `0`) — 0 vulnerabilities                                                                                               |
| Diff hygiene                 | `git diff --check`         | **PASS** (exit `0`)                                                                                                                   |

Performance benchmarks were intentionally not repeated because no database query execution code was modified.

## 6. Remaining Limitations

- **`S7-65` (remote GitHub Actions CI):** Remains `NOT VERIFIED` until project owner authorises commit and push.
- Browser history entries cannot be retroactively erased by client-side JavaScript; `__srScope` prevents foreign or unassociated entries from being rendered or dispatched under another session.
- External reverse proxies/CDNs may log `?q=` URLs in access logs unless redacted at the hosting layer.

## 7. Git Status & Handover

- Branch: `feature-testing` at baseline `65cb8c0` (uncommitted).
- Migrations `0001`–`0005` untouched; `0006_resource_search.sql` unchanged.
- Original `F:\saved-resources-stage-07-review.zip` and `F:\saved-resources-stage-07-r-review.zip` preserved intact.
- New review archive: `F:\saved-resources-stage-07-r2-review.zip` (built and verified via `scripts/review-archive.mjs --stage 07-r2`).
