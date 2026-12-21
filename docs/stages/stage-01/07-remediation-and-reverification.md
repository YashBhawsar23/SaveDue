# Stage 01-R — Remediation and Reverification Report

- **Date:** 2026-12-21
- **Repository:** `F:\saved-resources`
- **Scope:** Targeted remediation, real-browser & launcher verification, full 30-criterion traceability, and independent review archive preparation (no Stage 02 features).

---

## 1. Original Findings & Remediation Outcomes

| Finding                                                                              | Severity   | Root Cause                                                                                                                                                                                                                      | Resolution                                                                                                                                                                                                                                                | Verification                                                                                                                                              | Status                                                    |
| ------------------------------------------------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Node.js `v22.14.0` vs. `hashery@3.0.6` (`>=22.18`) & `hookified@3.3.0` (`>=22.18.0`) | Low–Medium | ESLint 10 transitive caching deps (`eslint@10` → `file-entry-cache@11` → `flat-cache@6` → `cacheable@2.6`) require Node `>=22.18.0`. No user-space Node manager exists locally; system-wide Node must not be modified silently. | Updated `.nvmrc` to verified current Node 22 LTS `22.24.0` (from `nodejs.org/dist/index.json`), aligned root `engines.node` to `>=22.18.0 <23`, updated `README.md`, `local-development.md`, and `ADR-0003`. Documented exact Windows user-upgrade steps. | `ci.yml` uses `node-version-file: .nvmrc`; all checks pass locally; `EBADENGINE` warnings honestly report local `v22.14.0`.                               | **Documented User-Action Item**                           |
| Deprecated transitive `whatwg-encoding@3.1.1`                                        | Low        | Pulled in by `jsdom@26.1.0` (dev/test only; 0 vulnerabilities).                                                                                                                                                                 | Verified `jsdom@29.1.1` supports `^20.19.0 \|\| ^22.13.0 \|\| >=24.0.0` and replaces `whatwg-encoding` with `@exodus/bytes`. Upgraded `apps/web/package.json` `jsdom` → `^29.1.1` and updated `ADR-0011`.                                                 | `npm ls whatwg-encoding --all` is empty; zero deprecation warnings on `npm ci`; all `apps/web` tests pass.                                                | **Resolved**                                              |
| Unverified combined `npm run dev` launcher + Windows `shell: true` warning risk      | Low–Medium | `scripts/dev.mjs` had not been exercised end-to-end and passed args with `shell: true` on Windows (Node `DEP0190` risk) without awaiting `taskkill` cleanup.                                                                    | Refactored `scripts/dev.mjs` to use `cmd.exe /d /s /c npm.cmd` (`shell: false`), await process-tree cleanup, remove signal listeners on shutdown, and expose testable helpers. Added 5 regression tests (`scripts/dev.test.ts`).                          | Live startup, worker exit (`0`), Vite proxy (`200`), port release, restart, and non-watch child failure exit (`1`, `:5173` released) verified on Windows. | **Resolved** (`tsx watch` API stay-open noted as DX info) |
| Real-browser rendering & accessibility not verified                                  | Low        | Playwright was deferred in Stage 01.                                                                                                                                                                                            | Executed headless **Microsoft Edge** via CDP against built `apps/web/dist` at `320×568`, `390×844`, `768×1024`, and `1440×900`; added `tabIndex={-1}` on `<main>` for reliable skip-link focus; captured 5 screenshots.                                   | Zero overflow/clipping/overlap, contrast ratios `7.58:1`–`17.04:1`, `Tab`+`Enter` moves focus to `#main-content`.                                         | **Resolved** (`axe-core` deferred to Stage 06)            |
| Spurious browser `/favicon.ico` 404 console error                                    | Low        | Caught by real Edge verification because `index.html` declared no icon link.                                                                                                                                                    | Added neutral empty data-URI icon `<link rel="icon" href="data:," />` in `apps/web/index.html` (no branding invented).                                                                                                                                    | Re-run Edge verification confirmed `consoleErrors: []`, `runtimeExceptions: []`.                                                                          | **Resolved**                                              |
| Signal listener cleanup in `api`/`worker` entry points                               | Info       | Entry points registered `SIGINT`/`SIGTERM` listeners without detaching them on shutdown/completion.                                                                                                                             | Detached listeners in `finally` (`apps/worker/src/index.ts`) and inside `shutdown()` (`apps/api/src/index.ts`).                                                                                                                                           | Code review + `npm run check` passed.                                                                                                                     | **Resolved**                                              |
| Traceability matrix had 24 entries vs. 30 original acceptance criteria               | Low        | Grouped criteria hid 1:1 auditability.                                                                                                                                                                                          | Rebuilt `05-requirements-traceability.md` mapping **all 30** original acceptance criteria explicitly.                                                                                                                                                     | 28 PASS, 1 PARTIAL, 0 FAIL, 1 NOT VERIFIED, 0 N/A.                                                                                                        | **Resolved**                                              |
| `F:\link-vault` absence observation                                                  | Info       | Directory was seen read-only at start of Stage 01 and absent at end of Stage 01.                                                                                                                                                | Documented factually without speculation in `06-known-issues-and-decisions.md`; untouched by all commands.                                                                                                                                                | Requires user confirmation only.                                                                                                                          | **Open Observation**                                      |

## 2. User Steps to Eliminate Local Node.js `EBADENGINE` Warnings

1. Download the official Windows x64 installer for **Node.js `v22.24.0` LTS** (or newer `22.x` LTS `>=22.18.0`) from `https://nodejs.org/`.
2. Run the installer with administrator approval.
3. Open a new terminal and verify:

   ```powershell
   node --version   # Expect v22.24.0 (or >=22.18.0 <23)
   cd F:\saved-resources
   npm ci           # Expect zero EBADENGINE warnings
   npm run check
   ```

## 3. Before-and-After Comparison (Stage 01 vs. Stage 01-R)

| Metric                                        | Stage 01 Baseline             | Stage 01-R Final                                                               |
| --------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------ |
| Node target (`.nvmrc` / `engines.node`)       | `22.14.0` / `>=22.14.0 <23`   | `22.24.0` / `>=22.18.0 <23`                                                    |
| `jsdom` version                               | `26.1.0`                      | `29.1.1`                                                                       |
| Deprecation warnings on `npm ci`              | 1 (`whatwg-encoding@3.1.1`)   | **0**                                                                          |
| `EBADENGINE` warnings (local Node `v22.14.0`) | 2 (`hashery`, `hookified`)    | 3 (`saved-resources`, `hashery`, `hookified` — honest alignment)               |
| Test files / total tests                      | `4` files / `16` tests        | **`5` files / `21` tests**                                                     |
| Statement / line coverage                     | `92.18%`                      | `92.18%`                                                                       |
| `apps/web` JS bundle                          | `222.62 kB` (`69.47 kB` gzip) | `222.65 kB` (`69.48 kB` gzip, `ContainsZod=False`)                             |
| `apps/web` HTML                               | `0.61 kB`                     | `0.64 kB` (added neutral empty icon link)                                      |
| `npm audit` vulnerabilities                   | `0`                           | `0`                                                                            |
| Real-browser verification                     | Not verified                  | Verified in Edge (4 viewports, 0 console errors, 5 screenshots)                |
| Combined `npm run dev` verification           | Partial                       | Live startup, worker exit, proxy, shutdown, restart & failure cleanup verified |
| Traceability criteria mapped                  | 24 grouped                    | **30 / 30 explicit**                                                           |

## 4. Files Created / Modified in Stage 01-R

- **Modified:** `.nvmrc`, `package.json`, `package-lock.json`, `eslint.config.js`, `vitest.config.ts`, `apps/web/package.json`, `apps/web/index.html`, `apps/web/src/App.tsx`, `apps/api/src/index.ts`, `apps/worker/src/index.ts`, `scripts/dev.mjs`, `README.md`, `docs/operations/local-development.md`, `docs/decisions/0003-typescript-and-runtime-selection.md`, `docs/decisions/0011-testing-strategy.md`, `docs/testing/testing-strategy.md`, `docs/stages/stage-01/04-verification-report.md`, `docs/stages/stage-01/05-requirements-traceability.md`, `docs/stages/stage-01/06-known-issues-and-decisions.md`.
- **Created:** `scripts/dev.test.ts`, `docs/stages/stage-01/07-remediation-and-reverification.md`, and 5 screenshots under `docs/stages/stage-01/screenshots/`.
- **Review archive created outside project:** `F:\saved-resources-stage-01-review.zip`.

## 5. Stage Readiness Assessment

**READY FOR REVIEW WITH DOCUMENTED LIMITATIONS**

Remaining non-code items: user-side Node.js runtime upgrade (`v22.14.0` → `v22.24.0`), future remote GitHub Actions CI run once remote is configured, `axe-core` audit in Stage 06, public security contact email before Stage 20, and user confirmation on `F:\link-vault`.
