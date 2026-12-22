# Stage 06 — Preflight Assessment

- **Date:** 2026-12-22
- **Branch:** `feature-testing` (fast-forwarded from `0c180a7` to `origin/main` **`50108da`** — PR #5 merge of Stage 05)
- **Runtimes:** Node.js `v26.15.1` · npm `11.21.3` · PostgreSQL `18.6` (isolated `.local/pgdata` on `127.0.0.1:55432`)
- **Zero-cost constraint:** `NFR-COST-001` **₹0 (\$0)/month** preserved.

## 1. Baseline Verification Results (Pre-Implementation)

- `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `build`): exit `0` — `0` lint warnings, `5/5` typechecks, **`15/15` unit files (`136/136` tests, `28.54s`)**, `5/5` builds (`apps/web` JS `276.55 kB` / `79.18 kB` gzip; CSS `18.23 kB` / `4.37 kB` gzip).
- `npm audit`: exit `0` (`0` vulnerabilities).
- `db:status` & `db:status:test`: both applied `0001`–`0005`, `pending: []`.
- `npm run test:integration`: exit `0` — **`7/7` files, `52/52` tests** (`125.25s`).
- `npm run test:e2e`: exit `0` — **`1/1` passed** (`29.0s` / `37.3s`).

## 2. Existing Architecture & Key Gaps Identified for Stage 06

1. **Vite dev proxy ([`apps/web/vite.config.ts`](../../../apps/web/vite.config.ts)):** Currently preserves `/api` only for `auth|me|sessions|account`. Must extend to include `resources|categories|tags` so the frontend calls Stage 04–05 APIs cleanly over same-origin dev proxy.
2. **Zod-free browser exports ([`packages/shared/package.json`](../../../packages/shared/package.json)):** `./auth-validation` and `./resource-url` are Zod-free. Organisation validation (`dictionaryName`, note limits, quotas) lives inside `organisation.ts` which imports Zod. Extracting pure Zod-free helpers to `organisation-validation.ts` preserves zero Zod runtime in `apps/web`.
3. **Auth provider request races ([`apps/web/src/auth-context.tsx`](../../../apps/web/src/auth-context.tsx)):** `refresh()` currently lacks a generation counter to discard stale in-flight `/api/me` responses after `clearAccount()` or account switching. Adding a lightweight epoch counter ensures stale auth responses never resurrect a logged-out or prior user session.
4. **Branding cleanup:** Public-facing UI still shows `Saved Resources`, `Working title`, `saved-resources`, and `Stage 03 Account Foundation`. Stage 06 transitions all ordinary user-facing screens to **SaveDue** while preserving package/database identifiers.
5. **Visual references:** `eatclutch.in` (crisp modern D2C grotesque minimalism, high-contrast functional clarity) and `jellykit.dev/tools` (clean high-density developer utility grid, instant visual feedback, restrained motion) were surveyed via web search summaries (direct live browser rendering of external origins was not performed); SaveDue uses an original warm-stone + deep-forest-teal editorial workspace identity with zero copied assets or external font downloads.
