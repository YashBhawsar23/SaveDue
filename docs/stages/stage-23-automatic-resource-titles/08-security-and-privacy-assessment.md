# Stage 23 — Security and Privacy Assessment

- **Untrusted external data:** All HTML, `<title>`, Open Graph/Twitter meta, `<h1>`, Readability output, JSON-LD blocks, AI `suggestedTitle` values, and extension-captured titles are treated strictly as untrusted plain text.
- **JSON-LD safety:** Parsed exclusively with `JSON.parse()` under strict bounds (max `10` scripts, `64 KB`/script, depth `8`, `120` nodes). Never evaluated as JS; remote `@context` URLs are never fetched.
- **XSS & entity safety:** `sanitizeTitleCandidate()` strips control characters and zero-width characters, decodes common HTML entities once, removes stray tags conservatively, and truncates on Unicode code-point boundaries (no split surrogate pairs). React renders all titles strictly as text nodes; email templates escape HTML strictly.
- **URL privacy:** `deriveTitleFromUrlSlug()` reads strictly `pathname` — query parameters, fragments, credentials, password-reset tokens, and tracking parameters can never enter fallback titles.
- **Extension capture isolation:** Right-click hyperlink captures never receive the surrounding page's title. Captured titles are scrubbed from browser history and router state immediately on `/capture` mount, never appended to `/sign-in?returnTo=...`, and wiped on sign-out or account switch.
- **Multi-account & RLS isolation:** All `e.extracted_title` projections remain scoped by `user_id` inside `withUserTransaction()` with `FORCE ROW LEVEL SECURITY` unchanged. Cross-account search isolation is explicitly verified in `stage23-titles.integration.test.ts`.
- **AI consent & SSRF unchanged:** Zero changes to fetcher SSRF/DNS/IP pinning, redirect checks, timeouts, parser thread isolation, query-parameter consent, AI opt-in requirements, or private-note exclusion.
- **Public SEO untouched:** Private saved resource titles never appear in sitemaps, prerendered public HTML, OG tags, or public structured data.
