# 09 — Performance and Resource Report (Stage 09 / Stage 09-R)

Measured locally on Windows (`win32`), Node.js `v26.15.1`, compiled isolated worker-thread parser (`apps/worker/dist/extraction/parser.js`, `maxOldGenerationSizeMb: 96`, `maxYoungGenerationSizeMb: 32`, `stackSizeMb: 4`).

## 1. Stage 09-R Sampled Peak RSS & Event-Loop Lag (`parseHtmlIsolated`)

Sampled every `15 ms` **during** worker-thread parsing (capturing transient peak RSS rather than post-operation RSS only):

| Scenario                 |    Input Size |   Ok   | Status      | Word Count | Wall Duration | Baseline RSS | Sampled Peak RSS |   Post RSS | Max Event-Loop Lag |
| ------------------------ | ------------: | :----: | ----------- | ---------: | ------------: | -----------: | ---------------: | ---------: | -----------------: |
| `normal_article_cold`    |     `4,061 B` | `true` | `extracted` |      `426` |    `624.1 ms` |   `35.15 MB` |       `63.78 MB` | `58.56 MB` |          `32.0 ms` |
| `normal_article_warm`    |     `4,061 B` | `true` | `extracted` |      `426` |    `456.2 ms` |   `58.57 MB` |       `64.66 MB` | `59.71 MB` |          `13.0 ms` |
| `max_1mib_html`          | `1,048,576 B` | `true` | `extracted` |    `5,661` |    `739.6 ms` |   `59.71 MB` |      `122.47 MB` | `95.84 MB` |          `13.5 ms` |
| `adversarial_nested_600` |     `6,654 B` | `true` | `extracted` |        `6` |    `481.1 ms` |   `95.84 MB` |      `102.31 MB` | `96.34 MB` |          `14.0 ms` |

### Repeated-Run Memory Recovery (5× consecutive `normal_article`)

- Before: `96.34 MB`
- Sampled peak across 5 runs: `103.54 MB`
- After: `96.63 MB` (**`+0.29 MB`** net delta — no leak observed)

## 2. Source-Mode Worker Thread Improvement (Stage 09-R)

- Previously, unbuilt Vitest runs spawned `parser-worker.ts` with `--import tsx` (`~2.0–3.1 s` cold startup overhead per thread).
- Stage 09-R switched the source-mode fallback in `apps/worker/src/extraction/parser.ts` to native Node.js 26 type-stripping (`execArgv: []`), cutting adversarial nested parsing time down to `~0.9 s` and eliminating `tsx` transpilation overhead in worker threads.
- `EXTRACTION_LIMITS.PARSE_TIMEOUT_MS` was updated from `3,000 ms` to `5,000 ms` to accommodate cold `linkedom`/`Readability` loads on low-CPU containers while staying well within the `10 s` heartbeat and `15 s` network/60 s handler budgets.

## 3. Frontend Bundle Impact

| Metric                         | Stage 08 Baseline | Stage 09-R Result |      Delta |
| ------------------------------ | ----------------: | ----------------: | ---------: |
| Web JS (raw)                   |       `424.82 kB` |       `432.11 kB` | `+7.29 kB` |
| Web JS (gzip)                  |       `121.79 kB` |       `123.41 kB` | `+1.62 kB` |
| Web CSS (gzip)                 |         `6.69 kB` |         `6.73 kB` | `+0.04 kB` |
| Server-only libs in web bundle |               `0` |               `0` |        `0` |

## 4. Free-Tier 512 MB Ceiling Assessment

- Sampled peak RSS for an exact `1 MiB` (`1,048,576 B`) HTML extraction fixture is **`122.47 MB`** (post-parse `95.84 MB`), well inside the `512 MB` target ceiling.
- Extraction concurrency defaults to `1` via a dedicated semaphore (`EXTRACTION_CONCURRENCY = 1`), independent of `WORKER_CONCURRENCY`.
- **Note:** Local Windows measurements do not substitute for hosted Linux container metrics (Render/Neon free-tier runtime remains unverified).
