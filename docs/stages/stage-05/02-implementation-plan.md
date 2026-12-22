# Stage 05 plan

1. Extend 0004 additively with two flat dictionaries, a nullable category, a tag join and one private note. Use composite owner keys, forced RLS and restricted DML. Exercise migration up/down inside disposable test state.
2. Extend shared Zod contracts and Fastify OpenAPI for category and tag CRUD, resource detail versus list, and six bounded bulk actions. Preserve Stage 04 URL and deletion contracts.
3. Serialise writes on the owner, check references and versions before mutation, throw on failure, update each changed aggregate once. Use a single snapshot for list projection.
4. Verify validation, two-owner API isolation, runtime SQL denial, concurrency, induced rollback, bounded plans, readiness and auth regressions. Repeat critical live tests five times. Review and package only source and examples.
5. Defer dashboard, search, AI, workers and deployment. No new infrastructure.
