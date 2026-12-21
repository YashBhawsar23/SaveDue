# Quality Attributes and Scalability Plan

> **Important Distinction:** All numeric targets below are **proposed planning targets** for future implementation stages. Only Stage 01 foundation verification metrics (build/test pass status) are currently measured.

---

## 1. Quality Attribute Targets

| Attribute                            | Proposed Planning Target                                                                                                             | Stage Verified       | Current Status                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------- | ------------------------------------------------------ |
| **Resource-saving latency**          | Persisting a URL does **not** wait for webpage retrieval, AI, or email; target p95 ≤ 300 ms under representative load.               | Stage 04, 18         | Not yet implemented                                    |
| **API response latency**             | Standard authenticated CRUD/search endpoints target p95 ≤ 250–350 ms under documented representative load.                           | Stage 18             | Stage 01 `/health` only                                |
| **Frontend loading performance**     | Core Web Vitals at 75th percentile: **LCP ≤ 2.5 s**, **INP ≤ 200 ms**, **CLS ≤ 0.1**.                                                | Stage 18             | Minimal Stage 01 shell only                            |
| **Background processing throughput** | Worker drains queued extraction/enrichment jobs steadily with bounded concurrency and per-job timeouts.                              | Stage 08–10, 18      | Smoke lifecycle only                                   |
| **Queue recovery**                   | Stale leased jobs recover automatically after worker crash within lease timeout; bounded exponential backoff with dead-letter state. | Stage 08             | Not yet implemented                                    |
| **Database query efficiency**        | Every hot query backed by composite/GIN indexes verified via `EXPLAIN ANALYZE`; no unbounded list queries or N+1 loops.              | Stage 07, 18         | Not yet implemented                                    |
| **Memory consumption**               | Worker enforces max response-body byte caps (e.g., 2–5 MB for HTML) and bounded parser timeouts to prevent OOM.                      | Stage 09, 18         | Not yet implemented                                    |
| **Concurrency**                      | Multi-user isolation and duplicate-free job claiming hold under concurrent requests and worker replicas.                             | Stage 03, 08, 18     | Not yet implemented                                    |
| **External service quotas**          | Outbound webpage fetches, AI calls, and email sends apply explicit timeouts, rate limits, and per-user quotas.                       | Stage 09, 10, 12, 17 | Not yet implemented                                    |
| **AI token usage**                   | Extract and truncate readable text before prompting; track tokens per enrichment for cost visibility and ceilings.                   | Stage 10, 16         | Not yet implemented                                    |
| **Reminder delivery reliability**    | At-least-once scheduling combined with idempotency keys yields effectively-once delivery per channel/occurrence.                     | Stage 12             | Not yet implemented                                    |
| **Accessibility**                    | Target **WCAG 2.2 AA** across desktop, tablet, and mobile devices.                                                                   | Stage 06, 18         | Baseline semantics only                                |
| **Responsive behaviour**             | No horizontal overflow at narrow mobile viewports (e.g., 360 px) through wide desktop viewports.                                     | Stage 06, 18         | Stage 01 CSS responsive; browser check noted in report |
| **Maintainability**                  | Strict TS, ESLint, Prettier, ADRs, cohesive workspace boundaries, reproducible CI.                                                   | Stage 01+            | Established                                            |
| **Observability**                    | Structured logs + request IDs (Stage 01); metrics, traces, alerts, and queue-depth dashboards (Stage 19).                            | Stage 01, 19         | Stage 01 logs & request IDs                            |
| **Recovery objectives (RPO / RTO)**  | Final RPO/RTO targets and automated backup-restore drills to be defined and validated prior to launch.                               | Stage 19             | Deferred                                               |

## 2. Capacity & Scaling Principles

We intentionally avoid inventing unsupported user-count claims before real benchmarking exists. Scaling evolves in evidence-driven stages:

1. **Initial launch:** Single modular-monolith API deployment, single worker deployment, managed PostgreSQL with appropriate indexes and connection pooling.
2. **Scale API/worker independently:** Stateless API replicas behind load balancer; multiple worker replicas using PostgreSQL `FOR UPDATE SKIP LOCKED` job claiming.
3. **Database scaling:** Read replicas for heavy read/search traffic, table partitioning only if measured row counts warrant it.
4. **When to add infrastructure:** Introduce Redis, dedicated queue brokers, object storage, or separate extraction microservices **only** when measured CPU/memory/IO/lock-contention metrics show PostgreSQL cannot meet targets with reasonable headroom.

## 3. Future Load-Testing Strategy (Stage 18)

Prior to public launch:

- Define a realistic synthetic workload mix (e.g., 60% reads/search, 20% resource saves, 10% edits/triage, 10% reminder/notification checks).
- Run load tests against a staging environment matching production topology—never against production users or live third-party websites.
- Stub external webpage origins and AI providers with deterministic latency profiles to measure internal bottlenecks accurately.
- Capture p50/p95/p99 latencies, error rates, DB connection usage, CPU/memory, and queue lag.
- Document actual bottlenecks, applied tuning, and headroom limits.
