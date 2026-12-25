# 03 — Extraction Architecture

```text
User saves URL (POST /api/resources)
  ├─ 1. Validate & normalise URL (zero network access)
  ├─ 2. Commit app.resources (user fields untouched)
  ├─ 3. Evaluate extraction eligibility & privacy policy
  ├─ 4. If eligible & under pending quota:
  │       insert app.resource_extractions ('queued', gen=1)
  │       + enqueueJob('resource.extract', { resourceId, generation })
  └─ 5. Return HTTP 201 promptly

Worker (apps/worker/src/extraction/handler.ts)
  ├─ 1. Claim job (Stage 08 SKIP LOCKED + capacity-aware claiming)
  ├─ 2. Short fenced tx: lock job -> resource FOR SHARE -> extraction FOR UPDATE
  │       verify lease & generation, mark 'processing', read ONLY normalised_url
  │       (COMMIT — zero DB locks held during I/O or parsing!)
  ├─ 3. Re-validate URL eligibility + polite per-host spacing (1s min interval)
  ├─ 4. secureFetchHtml(): DNS -> all-IP check -> pinned socket -> peer check -> bounded GET
  ├─ 5. parseHtmlIsolated(): worker_threads single-pass linkedom + Readability (96 MB cap, 3s)
  └─ 6. Short fenced tx: revalidate lease, resource existence, generation -> persist result
```

## Key Design Boundaries

- **Separation of concerns:** User-authored fields live exclusively in `app.resources`; machine-extracted fields live exclusively in `app.resource_extractions`.
- **Save-first invariant:** Ineligible, sensitive, query-bearing, or quota-limited URLs still save cleanly with HTTP `201` and honest `not_requested` status.
- **No indefinite spinning:** API read projections reconcile `queued`/`processing` rows against `app.background_jobs.status` so dead-lettered, cancelled, or retention-pruned jobs surface honestly as `failed`.
- **Future Stage 10 boundary:** AI enrichment can read `app.resource_extractions.readable_text` (already strictly bounded to `50,000` chars / `64 KiB` UTF-8) via a separate job type without re-fetching webpages.
