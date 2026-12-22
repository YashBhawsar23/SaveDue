# Migration and performance

Migration 0005 adds no backfill. A nullable category, empty joins and missing note yield null, [] and false. Composite keys ensure ownership. The category FK clears only category_id. Explicit fan-out increments versions first. The inverse destroys Stage 05 labels, links and notes. Never rehearse it against development.

The database integration test creates a unique schema in an outer transaction on the guarded test migration pool. It redirects schema qualifiers in 0001–0005 while retaining the app.current_user_id setting. It runs 0001–0004, inserts a user and version-7 resource, applies 0005, checks every original resource column, inserts a note, runs the inverse and verifies the original row. Two cycles succeed before outer rollback. This tests SQL separately from the normal runner's migration ledger. CI exercises an initially empty PostgreSQL service.

## Page measurement

Reproduce using the testing strategy command with --silent=false --reporter=verbose. The measures a real resource page test inserts 1000 resources, 5000 memberships and 1000 500-character notes for one synthetic owner. The proxy counts BEGIN, context SELECT, one data SELECT and COMMIT. It separately runs EXPLAIN (ANALYZE, BUFFERS) on the actual data statement. Page size 25 fetches 26 including lookahead.

The first plan used a bitmap index scan on uq_resource_owner for 1000 rows. Tag and note subplans used resource_tags_pkey and personal_notes_pkey with 26 loops each, retrieving five tags per resource and checking one note. These are in-server index probes, with no per-resource round trips. Planning 0.468 ms, execution 1.810 ms. Five measured executions took 1.810, 1.322, 1.206, 3.978 and 1.671 ms. Small local warm fixtures with changing statistics cannot predict production latency.

Dictionary PKs and owner/name unique keys support references and duplicate checks. Owner/time/ID indexes support keyset pages. ix_resource_category covers non-null category fan-out and ix_tag_resources reverses membership traversal. The unique owner/resource key is required for composite references. Additional indexes cost space and write work. Bulk selection caps at 50 and the largest tag cross product is 1000 rows.
