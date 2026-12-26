# Stage 13.1 — Remaining Limitations & Honest Disclosures

1. **System Font Fallbacks (Strict CSP `font-src 'self'`):**
   The repository does not currently bundle local WOFF2 files for `Bricolage Grotesque`, `Inter`, or `IBM Plex Mono`. Rather than violating CSP or introducing external font CDN dependencies, `.sd-home` uses local system geometric/sans/mono fallback stacks with the target family names placed first for seamless future self-hosting.

2. **No Privacy, Terms, or Contact Routes:**
   SaveDue does not yet implement `/privacy`, `/terms`, or `/contact` pages. Following the zero-dead-links rule, `HomeFooter` intentionally omits those links until real routes and content exist.

3. **Bookmark Imports Deferred:**
   The FAQ honestly discloses that automated browser bookmark import is not yet implemented in the current release.

4. **Single-Chunk Vite Bundle Warning (`> 500 kB` raw):**
   `vite build` reports `dist/assets/index-Cc3fq_b4.js` at `597.75 kB` raw (`161.48 kB` gzip) and `dist/assets/index-BdufdPWx.css` at `51.90 kB` raw (`10.32 kB` gzip). Compared to the Stage 13-R2 baseline (`542.54 kB` / `147.12 kB` gzip JS, `34.08 kB` / `7.10 kB` gzip CSS), Stage 13.1 adds `+55.21 kB` raw (`+14.36 kB` gzip) JS and `+17.82 kB` raw (`+3.22 kB` gzip) CSS with zero new runtime dependencies. Route-level lazy splitting can reduce initial payload further in a dedicated future optimisation pass if desired.

5. **Browser Matrix & Field Metrics:**
   Automated Playwright E2E and axe-core accessibility verification ran on Chromium only (matching repository CI configuration). Firefox, WebKit, physical mobile devices, manual screen-reader narration, and real-user field Core Web Vitals (`LCP`, `INP`, `CLS`) are not measured in this local lab environment.

6. **Remote GitHub Actions CI Pending Push:**
   Per the independent-review gate, no commit or push was performed. Remote CI will execute only after Stage 13.1 is approved, committed, and pushed.

7. **Pre-Existing Uncommitted Private-Beta Changes Preserved:**
   Unrelated private-beta deployment preparation files and mixed-scope hunks remain uncommitted in the working tree as required. Selective staging must be used when committing Stage 13.1.
