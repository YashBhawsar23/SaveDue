# 06 — HTML Parsing and Metadata Extraction

## Parser Isolation & Safety

- Uses `linkedom@0.18.15` (ISC) and `@mozilla/readability@0.6.0` (Apache-2.0) exclusively in `@saved-resources/worker`.
- Transitive vulnerability remediation: root `package.json` override `"htmlparser2": "^12.0.0"` eliminates 3 high-severity `domutils <= 4.0.2` advisories and removes 5 duplicate transitive packages (`npm audit`: `0` vulnerabilities).
- **Single-pass DOM:** `parser-worker.ts` parses HTML once (halving peak RAM versus cloning), strips `script, style, noscript, iframe, object, embed, svg, canvas, template, form, nav, footer, aside`, and extracts metadata & fallback text before invoking Readability.
- **Worker-thread isolation:** `parser.ts` spawns `node:worker_threads` with `resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 }`, terminating cleanly on `PARSE_TIMEOUT_MS` (`3s`) or parent `AbortSignal`. Protects main worker heartbeats from synchronous CPU stalls.
- **LinkeDOM fragment handling:** On malformed fragments lacking `<body>`, falls back cleanly across `<article>`, `<main>`, `<body>`, and `documentElement`.
- **Clean-checkout support:** Uses compiled `parser-worker.js` when present; falls back to `parser-worker.ts` via `execArgv: ["--import", "tsx"]` in dev/Vitest without requiring prebuilt `dist/`.

## Output Bounds & Fallback States

- Title: `300` chars (`og:title` → `twitter:title` → `<title>` → Readability `title`).
- Description: `1,000` chars (`og:description` → `meta[name=description]` → `twitter:description` → Readability `excerpt`).
- Publisher/site name: `200` chars (`og:site_name` → `application-name` → Readability `siteName`).
- Language: `32` chars (`<html lang>` → Readability `lang`, sanitized `[a-zA-Z0-9_-]`).
- Readable text: `50,000` chars **and** `65,536` UTF-8 bytes (`truncateTextBounded`, never splitting surrogate pairs or multi-byte UTF-8 sequences).
- Login-wall heuristic (`<input type="password">` or sign-in-to-continue phrases with low text) → `limited` (`LOGIN_WALL_DETECTED`, `readableText: null`).
- Empty / `< 5` words → `limited` (`NO_READABLE_CONTENT`).
- Raw HTTP responses and executable HTML are **never** stored.
