# 07 — Cost and Capacity Assessment (`NFR-COST-001`)

## 1. Monthly Recurring Cost

| Component          | Provider / Plan                 | Monthly Cost | Credit Card Required? | Automatic Overage? |
| ------------------ | ------------------------------- | -----------: | --------------------- | ------------------ |
| Frontend + API     | Render Free Web Service         |     ₹0 (\$0) | No                    | No (spins down)    |
| PostgreSQL 18 DB   | Neon Free                       |     ₹0 (\$0) | No                    | No (caps/suspends) |
| Transactional mail | Brevo Free (300 emails/day)     |     ₹0 (\$0) | No                    | No (stops/queues)  |
| CI / CD            | GitHub Actions (public/free)    |     ₹0 (\$0) | No                    | No                 |
| Custom domain      | Not required (`*.onrender.com`) |     ₹0 (\$0) | No                    | No                 |
| **Total**          |                                 | **₹0 (\$0)** |                       |                    |

## 2. Capacity Viability Using Measured Local Benchmarks

> **Disclaimer:** Local benchmark measurements were captured on Windows (Node.js `v26.15.1`, 4 CPUs, isolated local PostgreSQL 18.6) during Stage 07-R. They are **planning estimates only** — real hosted latency, cold starts, and RSS **must** be measured on Render Free + Neon Free after deployment.

| Metric                                  | Measured Local Baseline (Stage 07-R)                        | Render Free / Neon Free Limit   | Assessment                          |
| --------------------------------------- | ----------------------------------------------------------- | ------------------------------- | ----------------------------------- |
| Combined API + bench RSS                | `122.9 MB` (single process)                                 | `512 MB` RAM (Render Free)      | Comfortable headroom (~390 MB)      |
| Concurrent `scrypt` (`N=32768,r=8,p=3`) | ~32 MiB/hash × `AUTH_HASH_CONCURRENCY_MAX=2` = ~64 MiB peak | `512 MB` RAM                    | Bounded safely by `AuthWorkLimiter` |
| DB size at 1,000 rich rows              | `24 MB` total DB (incl. 3 synthetic users & indexes)        | `1,024 MB` (1 GB on Neon Free)  | Ample for 25+ active beta testers   |
| Default / sort / page-2 API p50         | `6.20–7.19 ms` (local PG)                                   | Higher over network (+15–50 ms) | Very fast for interactive use       |
| 20-term max search API p50              | `277.03 ms` (`331.09 ms` p99, local PG)                     | `3,000 ms` `statement_timeout`  | Well within timeout budget          |
| Frontend JS / CSS gzip                  | `129.40 kB` JS / `6.63 kB` CSS                              | Minimal egress                  | Fast initial load                   |

## 3. Scaling Tiers (Private Beta)

| Scenario       | Estimated DB Size (worst-case 1,000 rows/user) | Compute Fit (`100 CU-hrs/mo`, 5-min sleep) | Email Fit (300/day) | Viability     |
| -------------- | ---------------------------------------------- | ------------------------------------------ | ------------------- | ------------- |
| **1 user**     | ~10–25 MB                                      | Negligible                                 | <10/day             | **Excellent** |
| **5 testers**  | ~50–125 MB                                     | Low (~10–25% of monthly CU-hrs)            | <30/day             | **Very Good** |
| **25 testers** | ~250–600 MB (monitor at quota)                 | Moderate (monitor CU-hrs & cold starts)    | <100/day            | **Feasible**  |

## 4. Future-Stage Infrastructure Compatibility

- **Compatible as-is (private beta):** Stages 01–07 (auth, resources, categories, tags, notes, search, pagination, responsive UI).
- **Requires adaptation in future stages (still targeting ₹0):**
  - **Stage 08 (durable jobs):** Render Free spins down after 15 min idle — cannot run an always-on worker loop. Use a PostgreSQL-backed queue triggered in bounded batches by Cloudflare Workers Cron Triggers (or equivalent free scheduler).
  - **Stage 09 (webpage extraction):** Keep strict byte/time caps and zero headless browser dependencies to stay inside 512 MB RAM.
  - **Stage 10 (AI enrichment):** Call an external free-tier AI API via adapter (no local LLM weights).
  - **Stages 11–12 (reminders & scheduled emails):** Driven by the Stage 08 scheduled batch trigger; upgrade to Resend + custom domain if sender deliverability becomes a priority.
  - **Stage 16 (semantic search):** Evaluate Neon's `pgvector` support and storage quota before enabling embeddings.
