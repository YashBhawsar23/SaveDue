# Stage 16 — Retrieval Quality Evaluation

Evaluated using [`scripts/eval-retrieval.mjs`](file:///F:/saved-resources/scripts/eval-retrieval.mjs) directly against isolated PostgreSQL 18.6 (`FORCE RLS` enabled, zero external network calls, zero AI APIs, guarded by `createVerifiedTestDbGuard()`).

> **Disclaimer:** Metrics below reflect a **synthetic benchmark only** — not general-world recommendation accuracy. Process RSS memory is **not measured** by this harness.

## 1. Methodology, Synthetic Dataset & Programmatic Thresholds

- Two multi-user synthetic libraries: **100 resources** and **1,000 resources** (plus cross-account distractor owned by User 2).
- Includes:
  - Exact multi-word (`"postgresql indexing"`, `"wcag contrast"`), single keyword (`"postgresql"`), synonym mismatch (`"make database faster"`), and conceptual partial overlap (`"screen reader keyboard focus"`).
  - **Keyword-only related check:** resource sharing only keywords (no shared category, tags, or domain) must be matched.
  - **Bracketed IPv6 non-collision check:** `https://[2001:db8::1]:8080/...` (`"Alpha Telemetry Summary"`) vs `https://[2001:db8::2]:8080/...` (`"Beta Inventory Ledger"`) must yield **`0`** false-positive matches.
- **Programmatically enforced thresholds** (script exits non-zero on failure):
  - `maxForeignLeaks`: `0`
  - `maxIpv6FalsePositives`: `0`
  - `minExactRecall5`: `0.9`
  - `minExactMrr`: `0.9`
  - `minRelatedRecall5`: `0.8`

## 2. Measured Results (Stage 16-R, Actual PostgreSQL 18.6 — `passed: true`)

| Scenario            | Foreign Leaks | IPv6 FP | Keyword-Only Match | Lexical Avg / Max       | Exact R@5 / MRR | Overall R@5 / R@10 | MRR         | nDCG@10     | Related Latency | Related R@5 | Related MRR |
| ------------------- | ------------- | ------- | ------------------ | ----------------------- | --------------- | ------------------ | ----------- | ----------- | --------------- | ----------- | ----------- |
| **100 resources**   | **`0`**       | **`0`** | **`true`**         | `34.74 ms` / `86.78 ms` | `1.000 / 1.000` | `0.700 / 0.700`    | **`0.800`** | **`0.728`** | `68.27 ms`      | **`1.000`** | **`1.000`** |
| **1,000 resources** | **`0`**       | **`0`** | **`true`**         | `77.08 ms` / `80.98 ms` | `1.000 / 1.000` | `0.700 / 0.700`    | **`0.800`** | **`0.728`** | `176.02 ms`     | **`1.000`** | **`1.000`** |

## 3. Per-Query Breakdown (Lexical Stage 07 FTS)

| Query Type | Query                            | 100-Row Latency | 1,000-Row Latency | Recall@5 | MRR     |
| ---------- | -------------------------------- | --------------- | ----------------- | -------- | ------- |
| Exact      | `"postgresql indexing"`          | `86.78 ms`      | `74.95 ms`        | `1.000`  | `1.000` |
| Keyword    | `"postgresql"`                   | `22.06 ms`      | `73.81 ms`        | `1.000`  | `1.000` |
| Synonym    | `"make database faster"`         | `17.78 ms`      | `80.98 ms`        | `0.000`  | `0.000` |
| Conceptual | `"screen reader keyboard focus"` | `21.60 ms`      | `75.31 ms`        | `0.500`  | `1.000` |
| Exact      | `"wcag contrast"`                | `25.47 ms`      | `80.33 ms`        | `1.000`  | `1.000` |

## 4. Honest Interpretation

- Earlier Stage 16-R verification run actually caught a fixture bug (`"Endpoint"` shared between both IPv6 titles), confirming threshold enforcement exits non-zero when `ipv6FalsePositives > 0`.
- After fixing disjoint fixture text (`"Alpha Telemetry Summary"` vs `"Beta Inventory Ledger"`), all thresholds pass (`passed: true`, exit code `0`).
- Lexical FTS still misses pure synonym queries (`"make database faster"` → `0.000`), confirming semantic embeddings would add genuine future value **once** a zero-cost, non-training, commercially permitted embedding generator becomes available.
- No fake or mocked vectors were treated as semantic retrieval evidence.
