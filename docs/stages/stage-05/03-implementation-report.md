# Implementation report

Stage 05 extends URL-only saving with optional categoryId, tagIds and note, single-version editing and compact bulk summaries. Categories and tags are manually created. Resource lists load no note bodies. There is no dashboard work or external processing. See [API contracts](../../architecture/organisation-api.md) and [ADR 0016](../../decisions/0016-resource-organisation.md).

## File inventory

- packages/shared/src adds organisation.ts and organisation.test.ts and extends resources.ts and index.ts.
- packages/database adds migrations/0005_resource_organisation.sql, src/cursor.ts and src/organisation-repo.ts. Updated src/resources-repo.ts, index.ts, health.ts, database.test.ts and database.integration.test.ts. Existing account deletion removes all new records by cascade.
- apps/api/src adds organisation-routes.ts and organisation.integration.test.ts. Updated app.ts, api.test.ts, config.ts, resources-routes.ts and resources.integration.test.ts. Runtime Swagger uses shared contracts.
- .env.example documents optional limits. README, product requirements and roadmap, domain and database architecture, free-tier strategy, environment and migration guides, privacy, threat model and testing strategy reflect the new scope. Added organisation-api.md, decision 0016 and nine Stage 05 reports.

Fixed per-request caps live in shared schemas. Deployment configuration only varies the owner quotas and bulk rate. Migration tests exercise equivalent schema-qualified SQL under a disposable namespace in the isolated test database. Normal migrations use the established runner. No dependency, CI, frontend or worker change.
