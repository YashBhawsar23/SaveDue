# Stage 23 — Baseline Audit and Root Cause Analysis

## 1. Problem Observed

When users saved links without manually typing a title, SaveDue frequently displayed only the website hostname (e.g. `jobs-ta.pwc.com` for `https://jobs-ta.pwc.com/global/en/job/781086WD/MS-IT-Infra-Cloud-Associate-Network-operate`).

## 2. Confirmed Root Causes in Pre-Stage 23 Implementation (`691aeac`)

Auditing the extraction, database, API, web, notification, and extension layers confirmed **six** gaps:

1. **Extraction summary omission:** `packages/database/src/resources-repo.ts` selected `e.extracted_title AS ext_title` only in `DETAIL`, not in `SUMMARY`, and `packages/shared/src/extraction-schemas.ts` exposed `title` only on `extractionDetailSchema`. Consequently, Library and Dashboard never received extracted titles without N+1 detail fetches.
2. **Hostname-only frontend fallback:** `apps/web/src/lib/resources-api.ts` `getResourceDisplayTitle()` returned `resource.title` or jumped straight to `getHostnameLabel(url)`, ignoring both extracted titles and descriptive URL slugs.
3. **First-non-empty metadata selection:** `apps/worker/src/extraction/parser-worker.ts` chose `og:title ?? twitter:title ?? <title> ?? article.title` without inspecting JSON-LD structured data (`JobPosting`, `NewsArticle`, `Article`, `BlogPosting`, `Product`, `Recipe`, `VideoObject`, `Course`, `SoftwareApplication`), primary `<h1>` headings, specificity against generic site names, or error/CAPTCHA/login-wall rejection.
4. **Search & sort blind spots:** `SEARCH_DOC_EXPR` and `TITLE_SORT_EXPR` in `packages/database/src/resources-repo.ts` ignored `e.extracted_title`, so users could neither search nor sort by automatically extracted titles.
5. **Secondary surfaces missing extracted/URL-slug titles:** `dashboard-repo.ts`, `related-resources-repo.ts`, `reminders-repo.ts`, `notifications-repo.ts`, `RemindersPage.tsx`, and `buildReminderEmailTemplate()` relied strictly on `user_title` (or `'Saved link'` / hostname).
6. **Extension current-page title unused:** `apps/extension/src/popup/popup.ts` displayed the active tab's title in the popup preview but did not pass a sanitised optional title into the `/capture` handoff for current-page captures.

## 3. Resolution Approach

All six gaps were resolved with **zero database migrations**, **zero new npm dependencies**, **zero extra network calls**, and **zero additional browser extension permissions**.
