# Stage 22 / 22-R — Security and Privacy Assessment

## 1. Content Security Policy (CSP) Integrity

`PRODUCTION_HTML_CSP` in `apps/api/src/app.ts` remains **completely unchanged** — `script-src 'self'` and `style-src 'self'` are strictly preserved with **no** `'unsafe-inline'`, **no** `'unsafe-eval'`, and **no** wildcard sources.

### Inline Style Remediation (Stage 22)

Replaced 4 pre-existing inline `style` attributes in `apps/web/src/components/home/HeroSection.tsx` with Tailwind `inkClass` tokens in `home-data.ts`, eliminating `style-src 'self'` CSP violations on prerendered HTML while preserving pastel badge colours with JS disabled.

### JSON-LD Compatibility with `script-src 'self'`

Per CSP Level 3, `<script type="application/ld+json">` is a non-executable data block and is **not** blocked by `script-src 'self'`. Verified in Chromium with **0 CSP violations**.

## 2. Host Header, `X-Forwarded-Host`, and Proxy Security (`FIX-S22R-01`)

- **Fastify `trustProxy` stays `false`** — no blanket proxy trust enabled.
- `CANONICAL_SITE_ORIGIN` (`https://savedue.online`) and `CANONICAL_SITE_HOST` (`savedue.online`) are hardcoded in `packages/shared/src/seo.ts`.
- **Never** constructs canonical URLs, sitemap entries, robots sitemap URLs, or redirect destinations from `Host` or `X-Forwarded-Host`.
- `resolveRequestIndexingMode()` inspects the immediate HTTP `Host` header **solely** via strict allowlist matching (`parseStrictCanonicalCandidateHost()`, rejecting multi-value headers, whitespace, IPv6, malformed strings, and non-443 ports) to decide indexing eligibility.
- **`X-Forwarded-Host` is completely ignored:** Verified via tests sending `Host: savedue-private-beta.onrender.com` + `X-Forwarded-Host: savedue.online` (receives `noindex, nofollow` + `sitemap.xml` `404`), and `Host: savedue.online` + `X-Forwarded-Host: evil.example.invalid` (emits only `https://savedue.online`).

## 3. Redirect, Token & Static-File Protection (`FIX-S22R-02` & `FIX-S22R-03`)

- The only server-side redirect is `/extension/` → `/extension` (`301`), preserving safe query parameters (control characters rejected; relative path target prevents open redirects).
- Authentication, password-reset (`/reset-password?token=...`), email-verification (`/verify-email?token=...`), capture (`/capture#url=...`), and unsubscribe (`/unsubscribe?token=...`) routes are never redirected or modified by SEO logic.
- Duplicate-slash variants (`/extension//`, `//`) return genuine HTTP `404` + `X-Robots-Tag: noindex, nofollow` rather than leaking homepage HTML.
- Direct requests to `/seo` or `/seo/*` return `404` + `X-Robots-Tag: noindex, nofollow`.
- Prerendered files are validated by `validatePrerenderedRouteHtml()` at **both** build time and canonical production startup (`requirePrerenderedSeo` defaults to `true`), failing closed on missing, empty, or malformed artifacts.
- `safeJsonLdStringify()` escapes `<`, `>`, `&`, `\u2028`, and `\u2029`.
- Zero analytics scripts, trackers, cookies, or third-party fonts were added.
- Prerendering runs with a static unauthenticated `AuthContext` (`status: "unauthenticated"`, `account: null`), preventing any user data from entering generated HTML.
