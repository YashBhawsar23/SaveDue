# Stage 22 — Security and Privacy Assessment

## 1. Content Security Policy (CSP) Integrity

`PRODUCTION_HTML_CSP` in `apps/api/src/app.ts` remains **completely unchanged** — `script-src 'self'` and `style-src 'self'` are strictly preserved with **no** `'unsafe-inline'`, **no** `'unsafe-eval'`, and **no** wildcard sources.

### CSP Defect Found and Remediated During Stage 22

When Playwright opened the build-time prerendered homepage (`/`) with strict `style-src 'self'`, the browser blocked 4 pre-existing inline `style={{ ... }}` attributes on `HeroSection.tsx` icon badges and organised-grid headings (previously masked when React applied styles via CSSOM at runtime).

- **Impact:** Under JS-disabled rendering, hero card icon badges rendered without their pastel background tints and logged CSP console errors.
- **Fix:** Added `inkClass` Tailwind tokens to `HOME_CATEGORIES` in `apps/web/src/components/home/home-data.ts` and replaced all 4 inline `style` attributes in `apps/web/src/components/home/HeroSection.tsx` with existing Tailwind utility classes.
- **Outcome:** Full pastel badge colours render identically with JS enabled or disabled, with **0 CSP violations**.

### JSON-LD Compatibility with `script-src 'self'`

Per CSP Level 3, `<script type="application/ld+json">` is a non-executable data block and is **not** blocked by `script-src 'self'`. Confirmed in Chromium via `tests/e2e/stage22-seo.spec.ts` with 0 CSP violations.

## 2. Host Header Spoofing & Open Redirect Safety

- `CANONICAL_SITE_ORIGIN` is hardcoded to `https://savedue.online` in `packages/shared/src/seo.ts`.
- `/robots.txt`, `/sitemap.xml`, canonical links, OG URLs, and JSON-LD `@id`/`url` fields never read `request.headers.host` or `x-forwarded-host`.
- Verified by unit/API test sending `Host: evil.example.invalid` against `/`, `/robots.txt`, and `/sitemap.xml`.
- The `/extension/` → `/extension` `301` redirect uses a static relative `Location: /extension` target (no open redirect possible).

## 3. Static File & Prerender Directory Protection

- `apps/api/src/static-web.ts` explicitly rejects any direct request to `/seo` or `/seo/*` with HTTP `404` + `X-Robots-Tag: noindex, nofollow`.
- Prerendered files are loaded through `resolveSafeStaticFile()` (blocking traversal, encoded separators, null bytes, and symlink escapes).
- Missing API/internal/operational routes continue to return JSON `404` with `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow`.

## 4. XSS & Data-Leakage Safeguards

- `safeJsonLdStringify()` escapes `<`, `>`, `&`, `\u2028`, and `\u2029` inside `<script type="application/ld+json">` blocks so JSON-LD payloads cannot break out of their script element.
- `scripts/prerender-seo.mjs` escapes all HTML attribute and text values inserted into prerendered `<head>` tags.
- Prerendering uses a static unauthenticated `AuthContext` (`account: null`, `status: "unauthenticated"`) so zero user emails, notes, URLs, tokens, or session data can ever enter generated HTML.
- No analytics scripts, third-party fonts, tracking pixels, or cookies were added.
- `apps/api/src/stage22-seo.test.ts` and `tests/e2e/stage22-seo.spec.ts` use non-secret synthetic config values (no real API keys or `xkeysib-` prefixes).
