# Decisions and limitations

- Flat dictionaries with no seed rows, no hierarchy, and no automatic reassignment. See ADR 0016 for limits and Unicode semantics. Null on creation means absence. An empty tag array clears membership on PATCH. Bulk tag deltas require at least one tag.
- Client version preconditions apply to edits and bulk operations. Existing DELETE semantics also apply to dictionary deletes. Repeat deletion returns 204. A repeated bulk delete fails with 404. Refetch before retrying a conflict.
- Same-owner writes queue behind the user row. A heavily assigned label can require an update to every owned resource. The server lock timeout can require retry. The test fixture does not simulate sustained load or guarantee hosted latency.
- Application-enforced text and count limits assume the trusted server is the sole writer. RLS depends on the server setting authenticated context and does not defend against arbitrary SQL as a compromised runtime role.
- Windows cannot establish POSIX process-tree behaviour. Existing Linux CI remains necessary. No remote progression or production deployment authorised. Stage 06 interface work, search, AI, reminders and automation are deferred.
- Stage 05-R preserved `0005_resource_organisation.sql` and repository transaction/locking logic unchanged, so prior Codex 5-run stress verification remains applicable alongside the final `52/52` integration run. See [`10-independent-review-remediation.md`](10-independent-review-remediation.md).
