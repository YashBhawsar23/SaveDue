# Stage 23 — Metadata and Content-Based Title Extraction

## 1. Upgraded Lightweight Parser (`apps/worker/src/extraction/parser-worker.ts`)

Reuses SaveDue's existing **LinkeDOM** and **Mozilla Readability** dependencies inside the isolated worker thread with strict resource bounds:

- **JSON-LD structured data:** max `10` `<script type="application/ld+json">` blocks, max `64 KB` each, max traversal depth `8`, max `120` visited nodes. Parsed strictly via `JSON.parse()` — zero JS evaluation, zero remote `@context` fetches.
  - Supported schema.org fields: `JobPosting.title` (enriched with concise `hiringOrganization.name` when absent, e.g. `| PwC`), `NewsArticle.headline`, `BlogPosting.headline`, `Article.headline`, `Product.name`, `Recipe.name`, `VideoObject.name`, `Course.name`, `SoftwareApplication.name`.
- **Primary `<h1>` heading:** checked inside `<article>`, `<main>`, and document body (first 5 nodes).
- **Meta & document candidates:** `og:title`, `twitter:title`, Readability `article.title`, and HTML `<title>`.

## 2. Deterministic Candidate Scoring

Every candidate passes `stripRedundantSiteSuffix()` (skipped for `json_ld_job` so `| CompanyName` context is preserved) and `evaluateTitleQuality()`, then receives a deterministic score combining:

- Source authority (`JobPosting` `100`, `NewsArticle` `95`, `BlogPosting` `92`, `Article`/`Recipe`/`VideoObject`/`Course` `90`, `Product`/`SoftwareApplication` `88`, `<h1>` `86`, `og:title` `84`, `twitter:title` `80`, Readability `78`, `<title>` `70`).
- Specificity (`+18` for 3–18 words, `-45` for generic 1-word labels, length band bonuses/penalties).
- Body-text grounding (up to `+16` proportional to significant title tokens appearing inside the extracted readable body).

## 3. Illustrative Before & After Examples

| Resource Type                              | URL / Input                                                                                                                | Before (Stage 22-R)      | After (Stage 23)                                                              |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------- |
| Job posting (extracted)                    | `jobs-ta.pwc.com/.../781086WD/MS-IT-Infra-Cloud-Associate-Network-operate` (generic `og:title: "PwC"`, `JobPosting.title`) | `jobs-ta.pwc.com`        | **MS IT Infra Cloud Associate – Network Operations \| PwC**                   |
| News article (extracted)                   | `aajtak.in/.../kashmir-gurez-valley-...-2735999-2027-01-01` (with `NewsArticle.headline` & body stating six days)          | `aajtak.in`              | **Six-Year-Old Child Rescued Alive After Six Days in Kashmir's Gurez Valley** |
| Technical docs (URL fallback, 403)         | `docs-example.invalid/guides/introduction-to-postgresql-indexing`                                                          | `docs-example.invalid`   | **Introduction to PostgreSQL Indexing**                                       |
| Educational resource (URL fallback)        | `learn.example.com/python-object-oriented-programming-guide`                                                               | `learn.example.com`      | **Python Object Oriented Programming Guide**                                  |
| Existing saved resource (prior extraction) | Stored `extracted_title`, `user_title = null`                                                                              | Bare hostname in Library | Stored extracted title shown automatically (no re-fetch)                      |
| Inaccessible CAPTCHA page                  | `example.com/story/cool-article` (`Just a moment...`)                                                                      | Bare hostname            | **Cool Article** (CAPTCHA rejected, URL fallback used)                        |
| Opaque URL (no slug info)                  | `example.com/id/123456?title=Secret&token=abc`                                                                             | `example.com`            | `example.com` (query/token ignored)                                           |
