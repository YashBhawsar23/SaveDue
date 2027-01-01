# Stage 23-R3 — Medium Public Author-Handle URL Compatibility

## 1. Root Cause

On `feature-testing` (`4a937c1`), `isSensitiveUrlPathname()` in `packages/shared/src/resource-title.ts` rejected any pathname containing `@` to prevent email addresses from entering generated titles. Consequently, valid Medium article URLs of the form `https://medium.com/@username/<article-slug>-<hex-id>` fell back to `medium.com`.

## 2. Implemented Fix

Added narrowly scoped `stripSupportedAuthorHandlePrefix()` in `packages/shared/src/resource-title.ts`:

- Applies strictly to exact supported hostnames: `medium.com` and `www.medium.com` (case-insensitive exact match).
- Requires the `@username` handle in the first path segment (`segments[0]`) with at least one following segment (`segments.length >= 2`).
- Validates the raw segment strictly against `/^@[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/` while rejecting `%`, `..`, trailing `.`, and any malformed/ambiguous percent encoding.
- Excludes the author handle segment before running **all** existing sensitive-path, email, token, UUID, hex, matrix-param, and slug-scoring checks on every remaining segment.
- Never modifies the saved resource URL, never includes the author handle in the title, and strips the trailing 12-hex opaque article ID via the existing `isOpaqueIdToken()` logic.
- Outbound reminder emails continue excluding unverified `url_slug` titles (sending `medium.com` hostname only).
- Existing saved Medium resources benefit immediately on read without deleting, re-saving, editing, or retrying extraction. Failed extraction statuses remain honestly `"Failed"`.

## 3. Verified Example

- **Input URL:** `https://medium.com/@bharatkalra244/complete-computer-networking-guide-for-software-engineers-everything-to-crack-your-next-interview-a3879cce4cd9`
- **Before (Stage 23-R2):** `medium.com`
- **After (Stage 23-R3, in-app display):** `Complete Computer Networking Guide for Software Engineers Everything to Crack Your Next Interview` (`source: "url_slug"`)
- **After (Stage 23-R3, outbound reminder email):** `medium.com` (URL-slug title excluded)

## 4. Changed Files

- `packages/shared/src/resource-title.ts`
- `packages/shared/src/resource-title.test.ts`
- `apps/web/src/stage23-titles.test.tsx`
- `docs/stages/stage-23-automatic-resource-titles/15-stage-23r3-medium-author-handle-fix.md`

## 5. Verification Results

| Check                                                     | Result                                                                                                                |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Prettier (strict LF on modified files)                    | **PASS**                                                                                                              |
| ESLint (`npm run lint`)                                   | **PASS** (`0` errors, `0` warnings)                                                                                   |
| Typecheck (all 6 workspaces)                              | **PASS** (`0` errors)                                                                                                 |
| Production build + SEO prerender + extension build        | **PASS** (`index-*.js`: `343.81 kB` / `104.24 kB` gzip)                                                               |
| Targeted Stage 23-R3 tests                                | **PASS** (`resource-title.test.ts` `10/10`, `stage23-titles.test.tsx` `5/5`)                                          |
| Unit & component suite (`npx vitest run --maxWorkers=1`)  | `77/78` files (`580/581`) passed in full run; transient `stage06r.test.tsx:224` timeout re-ran and passed **`12/12`** |
| PostgreSQL integration suite (`npm run test:integration`) | **PASS** — `25/25` files, `132/132` tests (`323.64s`)                                                                 |
| Playwright E2E suite (`npx playwright test`)              | **PASS** — `23/23` tests (`6.7m`)                                                                                     |
| `npm audit --audit-level=low`                             | **PASS** — `found 0 vulnerabilities`                                                                                  |
| `git diff --check`                                        | **PASS**                                                                                                              |
