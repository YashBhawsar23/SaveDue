# 12 — Known Issues and Handover (Stage 09 / Stage 09-R)

## 1. Known Issues & Limitations

| ID     | Severity | Description                                                                                                                                      | Status / Mitigation                                                                          |
| ------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| S9-K01 | Info     | Remote Linux GitHub Actions CI (`S9-33`) has not yet run.                                                                                        | **NOT VERIFIED** until authorized commit/push/PR/merge.                                      |
| S9-K02 | Info     | Fresh disposable DB `0001`–`0010` drill passed locally on `saved_resources_s9r_fresh` (up, `0010` down, `0010` re-up, dropped cleanly).          | Resolved locally in Stage 09-R; repeat on CI Linux PG container.                             |
| S9-K03 | Low      | `robots.txt` fetching/parsing is not implemented in Stage 09/09-R.                                                                               | Extraction is user-initiated, single-document, non-crawling, rate-limited (`1s`/host).       |
| S9-K04 | Info     | Pre-existing uncommitted private-beta deployment prep files coexist in the working tree.                                                         | Preserved untouched; keep separate when committing Stage 09/09-R.                            |
| S9-K05 | Info     | Live public-internet fetching is intentionally disabled in automated tests (mocked and real loopback HTTP/HTTPS TLS fixtures only).              | Real-world SPA/bot-protection/WAF failure rates remain unmeasured until controlled beta use. |
| S9-K06 | Info     | Resolved in Stage 09-R: `GLOBAL_MAX_PENDING_JOBS` (`500`) is now enforced concurrency-safely via `app.admit_extraction_capacity(integer)`.       | Closed by migration `0010_stage09r_extraction_remediation.sql` + `FIX-S9R-02` tests.         |
| S9-K07 | Low      | Process-local host pacer (`createHostPacer`) coordinates politeness within a single worker process only (not globally across multiple replicas). | Documented explicitly; zero Redis / `₹0` cost preserved under `NFR-COST-001`.                |
| S9-K08 | Low      | `extractionStatus` is currently an API filter (`GET /api/resources?extractionStatus=...`) without a dedicated dropdown in `SearchFilterBar`.     | UI filter parity tested against the API; add dropdown in a future UI polish stage if needed. |

## 2. Handover Notes for Stage 10 (AI Enrichment)

- Consume `app.resource_extractions.readable_text`, `extracted_title`, and `extracted_description` (already bounded to `50,000` chars / `64 KiB` UTF-8) from a separate Stage 10 job type.
- Do not modify migrations `0001`–`0010`; Stage 10 migrations must start at `0011`.
- Keep user-authored fields in `app.resources` strictly separate from AI-generated suggestions.
- Preserve `htmlparser2@^12.0.0` override in root `package.json` until `linkedom` upstream upgrades past `htmlparser2@10.x`.
- Keep `app.admit_extraction_capacity(integer)` narrow (`boolean` return only, `pol_bg_jobs_migrator_capacity_select` restricted to `current_user` and live `resource.extract` jobs, `worker_role` denied).
