# Stage 20 — Production Verification and Observability

## Live Non-Destructive HTTPS Smoke Check (2026-12-30)

Independently verified read-only against `https://savedue-private-beta.onrender.com`:

| Endpoint                | Status | Content-Type                               | Cache-Control | Service-Worker-Allowed | CSP Present |
| ----------------------- | ------ | ------------------------------------------ | ------------- | ---------------------- | ----------- |
| `/health`               | `200`  | `application/json; charset=utf-8`          | —             | —                      | Yes         |
| `/ready`                | `200`  | `application/json; charset=utf-8`          | —             | —                      | Yes         |
| `/manifest.webmanifest` | `200`  | `application/manifest+json; charset=utf-8` | `no-cache`    | —                      | Yes         |
| `/sw.js`                | `200`  | `text/javascript; charset=utf-8`           | `no-cache`    | `/`                    | Yes         |
| `/offline.html`         | `200`  | `text/html; charset=utf-8`                 | `no-cache`    | —                      | Yes         |

Observed live headers:

- `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`
- `Strict-Transport-Security`: `max-age=31536000; includeSubDomains`
- `X-Content-Type-Options`: `nosniff`
- `X-Frame-Options`: `DENY`
- `Referrer-Policy`: `no-referrer`
- `Permissions-Policy`: `camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()`
- Live `sw.js`: `BUILD_VERSION=7ca757787b3b31b2`, `12,349` bytes, includes `caches.has` and `OFFLINE_CSP` (Stage 19.1-R hardened worker live).

## Authenticated Production Metrics (`NOT VERIFIED` in This Session)

`/internal/ops/metrics` requires the owner's `OPS_METRICS_SECRET` (not requested or accessed here). Previously reported historical facts (Neon migration `0019`, Brevo auth/reminder delivery, Groq AI enrichment, Cloudflare Cron dispatch, UptimeRobot 5-min `/health` monitor) are treated strictly as **historical evidence**, not live confirmation of current queue health.

**Owner read-only check command (do NOT paste secret or full output with PII into Git):**

```bash
curl -fsS -H "Authorization: Bearer $OPS_METRICS_SECRET" \
  https://savedue-private-beta.onrender.com/internal/ops/metrics | jq .
```

Review: HTTP p95/5xx, API & container current/peak memory (vs `512 MB` limit), DB pool usage, queue backlog, oldest due job, expired leases, worker dispatch failures/degraded runs, extraction/AI/email failure counts, and distinguish **historical dead-letter rows** from active incidents (never delete historical rows merely to look green).

## Current Official Provider Free-Tier Limits (Verified 2026-12-30)

| Provider           | Plan | Current Official Limits                                                                                                       | SaveDue Operational Implication                                                                                                                                                                                             |
| ------------------ | ---- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Render             | Free | `512 MB RAM`, `0.1 CPU`, `750` instance hrs/mo, spins down after `15 min` idle (`~1 min` cold start)                          | **Important:** A 24/7 `5-min` UptimeRobot ping keeps the service awake `~744 hrs/mo` (31-day month), leaving only `~6 hrs/mo` workspace headroom for restarts or a second free service. Monitor instance-hour burn closely. |
| Neon PostgreSQL    | Free | `1 GB` storage/project, `100 CU-hrs`/mo, autoscale up to `2 CU`, scale-to-zero after `5 min`, `5 GB` egress/mo, `10` branches | Healthy for small private beta; scheduler wake frequency governs CU-hour burn (`0,20,40` vs `0,30` fallback).                                                                                                               |
| Brevo              | Free | `300` emails/day total (marketing + transactional combined), daily reset, up to `1,000` retry queue                           | `render.yaml` caps reminder emails at `100/day` (`25/hr`, `10/user/day`), reserving `>=200/day` for auth emails.                                                                                                            |
| Groq               | Free | `openai/gpt-oss-20b`: `10 RPM`, `100 RPD`, `8,000 TPM`, `200,000 TPD` (org-level)                                             | Optional opt-in only; graceful failure/retry + zero impact on saving links when quota is exhausted.                                                                                                                         |
| Cloudflare Workers | Free | `100,000` req/day, `5` Cron Triggers/account, `10 ms` CPU/invocation                                                          | Ample headroom for scheduled SaveDue worker dispatch.                                                                                                                                                                       |
| UptimeRobot        | Free | Fixed `5-min` interval, up to `50` monitors, HTTP(S)/Ping/Port/Keyword/API                                                    | Monitors `/health`; note Render free-hour consumption implication above.                                                                                                                                                    |
