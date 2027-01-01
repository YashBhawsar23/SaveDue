# Stage 23 — Title Resolution Architecture and Precedence

## 1. Centralised Hierarchy (`packages/shared/src/resource-title.ts`)

`resolveResourceDisplayTitle()` implements one pure, Zod-free, browser- and Node-safe hierarchy reused across the API, database read layer, worker, email templates, browser extension handoff, and React UI:

| Priority | Source (`ResourceTitleSource`) | Description                                                                                                                                                   |
| -------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | `manual`                       | Explicit user-entered or user-approved title (`resources.user_title`) — **always wins**, never overwritten by background extraction or AI                     |
| 2        | `content`                      | Grounded content-derived title when available                                                                                                                 |
| 3        | `metadata`                     | Highest-scoring validated structured-data, heading, Open Graph, Twitter, Readability, or `<title>` value stored in `app.resource_extractions.extracted_title` |
| 4        | `capture`                      | Validated, non-generic browser extension current-page title (used strictly as a reviewable pre-save suggestion inside `/capture`)                             |
| 5        | `url_slug`                     | Conservative, readable title derived strictly from the URL `pathname` (never query parameters, fragments, tokens, or credentials)                             |
| 6        | `hostname`                     | Final fallback displaying the clean hostname (leading `www.` stripped)                                                                                        |

## 2. Quality & Provenance Rules

- A generic 1-word extracted title (e.g. `"PwC"`) never overrides a descriptive multi-word URL slug (e.g. `"MS IT Infra Cloud Associate Network Operate"`).
- Error pages (`403 Forbidden`, `Page Not Found`, `Access Denied`), bot/CAPTCHA challenges (`Just a moment...`, `Attention Required! | Cloudflare`), loading placeholders (`Loading...`), generic auth walls (`Sign in`), URLs-as-titles, hostname-only titles, excessive repetition, and script-like strings are rejected contextually without blocking legitimate articles such as `"How to Fix 403 Forbidden Errors in Nginx"`.
- Manual titles remain strictly separated in `resources.user_title`; automatic extracted titles remain in `app.resource_extractions.extracted_title` (zero DB migration).
- On `ResourceDetailPage`, a subtle plain-text line indicates `"Suggested automatically from the saved page"` or `"Suggested automatically from the link address"` when no manual title is set.
