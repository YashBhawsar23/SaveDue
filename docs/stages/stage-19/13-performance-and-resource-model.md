# Stage 19 — Performance, Memory and Corrected Monthly Quota Model

## 1. Local Test-Mode Laboratory Simulation (`stage19-prod-memory.json`)

> **Classification:** **`test-mode laboratory simulation`** (`NODE_ENV=test`, `AI_PROVIDER=test-deterministic`, `REMINDER_EMAIL_TRANSPORT=local-outbox`, Windows `v26.15.1`). **Real Linux 512 MB Render Free cgroup RSS is `NOT VERIFIED` until Gate C.** `WORKER_MAX_OLD_SPACE_MB=160` limits **only** V8 old-generation heap — **never** total worker RSS (native allocations, stacks, young-gen, and libuv add overhead).

_(Exact sampled values from `node scripts/measure-prod-memory.mjs` on Node `v26.15.1`, `win32`, isolated PostgreSQL `18.6`.)_

| Metric                                                 | Measured Value                                         | Budget / Note                                                       |
| ------------------------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------- |
| Cold start to `GET /ready` `200`                       | `3,089.66 ms`                                          | Local Windows lab                                                   |
| Directly measured peak API RSS                         | **`124.67 MB`**                                        | `512 MB` Render Free limit                                          |
| Directly measured extraction worker peak self RSS      | **`91.63 MB`**                                         | Real `createExtractionHandler` + `parseHtmlIsolated` (`1/1` ok)     |
| Directly measured dispatch worker self-reported RSS    | **`80.55 MB`**                                         | `POST /internal/worker/dispatch` (`worker.batch_complete`)          |
| Process-tree samples / max processes in Phase 2 tree   | `7` samples (`2` Phase 1, `5` Phase 2) / `2` processes | Continuous ~`100 ms` polling via persistent process-tree sampler    |
| **Sampled lower bound: Phase 2 combined API + worker** | **`204.37 MB`**                                        | Periodic polling may miss sub-`100 ms` spikes                       |
| **Estimated sequential worst-case (API + max worker)** | **`216.30 MB`** (`~295.70 MB` margin to `512 MB`)      | Estimate only; Linux `512 MB` cgroup RSS `NOT VERIFIED`             |
| Concurrent API latency (`p50` / `p95`, `12` samples)   | `77.02 ms` / `700.69 ms`                               | Under simultaneous worker + extraction load                         |
| Active worker batch (`batch`: AI + reminders + email)  | `completed` in `2,013.65 ms` (`4/4` jobs succeeded)    | `aiSucceeded: 2`, `emailSent: 1`, `outbox: 1`, `droppedLogLines: 0` |
| `SIGTERM` shutdown duration (`win32`)                  | `34.15 ms` (`exitCode: null`)                          | POSIX clean `exitCode: 0` verified in unit/process-tree tests       |

## 2. Corrected Neon Free Compute Model (`FIX-S19R-08`)

Neon Free provides **`100 CU-hours/month`**, autoscaling from `0.25 CU` up to `2 CU`, with scale-to-zero after **`5 minutes` idle**.

### Scheduler-Only Consumption (`0,20,40 * * * *` = `72` runs/day)

Each invocation runs `< 1 min` active + `5 min` idle scale-down = **`5–6 min` awake** at `0.25 CU`:

- Lower bound: `72 × (5 / 60) × 30 × 0.25` = **`45.0 CU-hours/month`**
- Upper bound: `72 × (6 / 60) × 30 × 0.25` = **`54.0 CU-hours/month`**

### Total Estimated Monthly Neon CU-Hours

| Scenario                                      | Scheduler (`0,20,40`) | Normal User Activity | Autoscaling Bursts (`> 0.25 CU`) | Total / `100 CU-hrs`   |
| --------------------------------------------- | --------------------- | -------------------- | -------------------------------- | ---------------------- |
| Light private beta (`5` users)                | `45–54 CU-hrs`        | `+5–15 CU-hrs`       | `+5–10 CU-hrs`                   | **`~55–79 CU-hrs/mo`** |
| Moderate private beta (`10` users)            | `45–54 CU-hrs`        | `+10–25 CU-hrs`      | `+5–15 CU-hrs`                   | **`~60–94 CU-hrs/mo`** |
| **Lower-cadence fallback (`*/30`, `48/day`)** | **`30–36 CU-hrs`**    | `+5–20 CU-hrs`       | `+5–10 CU-hrs`                   | **`~40–66 CU-hrs/mo`** |

If live Gate C monitoring approaches `80 CU-hrs/mo`, relax the batch cron from `0,20,40 * * * *` to `0,30 * * * *` (33% fewer wakes). **Never** run 1–5 minute keep-alive pings.

## 3. Reconciled Brevo `300/day` Combined Quota (No Custom Domain)

- Retain Brevo Free (`300` emails/day combined across transactional auth, reminders, and any future app-sent mail; no rollover; no custom domain purchased).
- Hard-capped reminder allowance in `render.yaml`: `REMINDER_EMAIL_GLOBAL_DAILY_LIMIT=100`, `REMINDER_EMAIL_GLOBAL_HOURLY_LIMIT=25`, `REMINDER_EMAIL_PER_USER_DAILY_LIMIT=10` — reserves **`>= 200 emails/day`** for signup verification, password reset, and security notifications.
- Quota exhaustion degrades gracefully: reminder emails defer safely (`notification.email_quota_deferred`) without dropping rows or blocking auth flows.
- Gate C must verify actual inbox delivery without a custom domain (single-sender verification); if spam/SPF/DMARC proves infeasible, revisit with the owner before public launch.
