# Stage 06 — Security and Privacy Review

## 1. Threat Mitigations Verified

| Control                           | Implementation                                                                                                                                                                                                 | Evidence                                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| No browser token/data persistence | Session cookies remain `HttpOnly` via Better Auth; zero sensitive data written to `localStorage`, `sessionStorage`, IndexedDB, or service workers                                                              | Verified in both `auth.spec.ts` and `stage06.spec.ts` (`{ local: 0, session: 0 }`)           |
| Strict per-user cache isolation   | `UserQueryProvider` keyed by `account.user.id` cancels in-flight queries and clears cache on sign-out, account deletion, `401`, and account switch                                                             | Unit test in `stage06.test.tsx` (delayed Alice response after Bob mounts) + E2E Journey B    |
| Auth refresh race protection      | Monotonic `epochRef` in `auth-context.tsx` ignores stale `/api/me` responses                                                                                                                                   | Unit test in `stage06.test.tsx`                                                              |
| XSS & plain-text note safety      | Zero `dangerouslySetInnerHTML`; notes, titles, descriptions, categories, and tags render strictly as React text nodes (`whitespace-pre-wrap`)                                                                  | Unit test with `<script>alert(1)</script><img src=x onerror=alert(2)>` and `<b>Not Bold</b>` |
| Safe external links               | All external `<a>` anchors validate URLs via `validateAndNormalizeResourceUrl` (rejecting `javascript:`, `data:`, `file:`, non-canonical numeric IPv4) and include `target="_blank" rel="noopener noreferrer"` | Unit tests in `stage06.test.tsx` + DOM assertions                                            |
| No automatic URL fetching / SSRF  | Zero favicons, Open Graph scraping, iframes, screenshots, or link previews from saved URLs                                                                                                                     | Code review + zero outbound page fetches in E2E                                              |
| List privacy                      | Private note bodies are never returned or rendered in `LibraryPage`; only the `hasNote` icon indicator is shown                                                                                                | Unit test + E2E assertion (`Review CSRF and session notes.` count `0` on `/app`)             |
| Open-redirect protection          | `RouterProvider` and `Link` continue sanitizing every navigation via `sanitizeReturnPath`                                                                                                                      | Preserved from Stage 03                                                                      |
| Invalid resource UUID handling    | `isUuid()` rejects malformed `/app/resources/:resourceId` paths client-side before issuing API calls                                                                                                           | Unit test in `stage06.test.tsx`                                                              |
| Bundle boundary & zero-cost       | `apps/web` contains zero Zod, PostgreSQL, Better Auth, Kysely, or secret strings; zero paid services or third-party trackers                                                                                   | Checked in final bundle audit                                                                |

## 2. Preserved Security Exceptions

- **S3-39** (Better Auth session-token storage exception, formally accepted by the project owner) remains unchanged and intact with all compensating controls.
- Migrations `0001`–`0005` and PostgreSQL least-privilege roles / RLS policies are completely untouched.
- `tests/support/verified-test-db.ts` fail-closed database identity guard is reused verbatim by `tests/e2e/stage06.spec.ts`.

## 3. Residual Limitations

- Remote GitHub Actions Linux CI verification (`S6-65`) remains pending until commit/push is authorised.
- In-app search, server-side filtering, webpage extraction, AI enrichment, and reminders are deferred to later stages by scope.
