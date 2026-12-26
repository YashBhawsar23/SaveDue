# Stage 16 — Semantic Search Feasibility Assessment

## 1. Approaches Evaluated

| Approach                                                           | Zero-Cost (`₹0/$0`)    | Privacy / No Training | Commercial Use | ~512 MB RAM Fit              | Local PG 18.6 & CI               | Verdict       |
| ------------------------------------------------------------------ | ---------------------- | --------------------- | -------------- | ---------------------------- | -------------------------------- | ------------- |
| **A. Existing PostgreSQL FTS (`simple` config)**                   | Yes (`₹0`)             | 100% local            | Yes            | Minimal                      | Native                           | **RETAIN**    |
| **B. Deterministic metadata + lexical related-resource discovery** | Yes (`₹0`)             | 100% local            | Yes            | Minimal                      | Native                           | **IMPLEMENT** |
| **C. `pgvector` + free external embedding API**                    | No compliant free tier | Fails on free tiers   | Restricted     | Hosted                       | `pgvector` not installed locally | **DEFER**     |
| **D. Local ONNX / transformer embeddings**                         | Yes (`₹0`)             | 100% local            | Apache-2.0/MIT | Poor (~150–400 MB+ overhead) | Heavy native deps & CI bloat     | **DEFER**     |

## 2. Key Technical Findings

1. **Local environment:** PostgreSQL 18.6 on `F:\saved-resources` does not include the `pgvector` extension (`C:\Program Files\PostgreSQL\18\share\extension` contains no `*vector*` files).
2. **Hosted PostgreSQL free tiers:** Both Supabase Free (500 MB storage, pauses after 1 week idle) and Neon Free (1 GB storage, scale-to-zero after 5 minutes) support `pgvector`, so vector storage itself is technically possible in hosted environments once a compliant zero-cost embedding generator exists.
3. **Embedding generation is the blocker:** No evaluated provider satisfies `NFR-COST-001` (`₹0/$0`, no credit card), non-training privacy, AND commercial-use permissions simultaneously (see `04-provider-and-zero-cost-assessment.md`).
4. **Local model inference risk:** Running quantized transformer models inside a ~512 MB RAM combined API+worker backend container introduces substantial memory pressure, OOM risk, cold-start latency, and large native dependency trees.
5. **No fake embeddings:** SaveDue does not disguise keyword matching as semantic search and does not introduce mock vectors into production code paths.
