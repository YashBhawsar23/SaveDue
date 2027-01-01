# Stage 23 — URL-Derived Title Fallback Strategy

## 1. Strict Privacy & Grounding Rules

`deriveTitleFromUrlSlug(rawUrl)` inspects **only** `new URL(rawUrl).pathname` (HTTP/HTTPS only). It **never** reads:

- Query parameter names or values (tracking parameters, search strings, tokens, signed URLs).
- URL fragments (`#...`).
- Embedded credentials.

## 2. Segment Scoring & Cleaning Rules

1. Safely percent-decodes each segment inside `try/catch` (malformed encoding never throws).
2. Strips control characters and common file extensions (`.html`, `.htm`, `.php`, `.aspx`, `.jsp`, `.pdf`, `.md`, `.txt`, `.xml`, `.json`).
3. Skips generic routing segments (`global`, `en`, `en-gb`, `story`, `news`, `article`, `job`, `jobs`, `product`, `dp`, `p`, `docs`, `watch`, `course`, etc.), UUIDs, hex hashes, opaque numeric IDs, and standalone dates.
4. Drops trailing standalone dates (`2027-01-01`), trailing long numeric CMS IDs (`2735999`), leading opaque IDs (`781086WD`), and trailing vowelless short CMS code sequences (e.g. `ntc-acwi-rptc`) only when preceded by ≥ 5 descriptive words.
5. Preserves meaningful model numbers, versions, and quantities (`iPhone 15 Pro 256gb`, `v2`, `HTTP`), acronyms (`MS`, `IT`, `AI`, `API`, `SQL`, `AWS`, `UI`, `UX`, `PWA`, `SEO`), and known proper casing (`PostgreSQL`, `JavaScript`, `TypeScript`, `GitHub`, `PwC`, `React`, `Node.js`).
6. Selects the highest-scoring descriptive segment (favoring deeper segments on ties).
7. **Zero fabrication:** Never invents durations (`six days`), genders (`boy`/`girl`), names, locations, or outcomes absent from the slug.
8. Returns `null` when no descriptive segment exists so the resolver falls back cleanly to the hostname.
