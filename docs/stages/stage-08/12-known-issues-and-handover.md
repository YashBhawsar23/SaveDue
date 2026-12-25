# 12 — Known Issues and Handover

## 1. Known Issues & Limitations

| ID     | Severity | Description                                                                                                               | Status / Mitigation                                                                       |
| ------ | -------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| S8-K01 | Info     | Remote CI (`S8-53`) has not yet run on GitHub Actions.                                                                    | **NOT VERIFIED** until authorised commit/push/PR/merge.                                   |
| S8-K02 | Info     | Hosted free-tier scheduled execution (e.g. Cloudflare Workers Cron Triggers) is designed only, not deployed/tested.       | **NOT VERIFIED**; deferred to future deployment stage.                                    |
| S8-K03 | Info     | Stage 08 ships an empty default production handler registry; no resource-extraction producers are wired yet.              | Intentional per Stage 08 scope; Stage 09 wires extraction jobs.                           |
| S8-K04 | Low      | Pre-existing uncommitted private-beta deployment prep edits exist in the working tree alongside Stage 08.                 | Preserved intact per owner constraint; decide commit grouping before push.                |
| S8-K05 | Info     | Non-cooperative JS handlers ignoring `AbortSignal` cannot be forcibly halted inside Node's event loop via `Promise.race`. | Worker refuses to mark success or release lease, exits `1`, and PG lease expiry recovers. |
| S8-K06 | Info     | `npm ci` emits a pre-existing notice about `esbuild@0.28.2` postinstall script outside `allowScripts`.                    | `npm audit` reports `0` vulnerabilities.                                                  |

## 2. Handover Notes for Stage 09

- Wire webpage extraction producers inside `withUserTransaction` using `enqueueJob(tx, { userId, resourceId, jobType, idempotencyKey, payload })`.
- Register extraction handler(s) explicitly in `apps/worker/src/index.ts` via `createJobHandlerRegistry()`.
- Perform durable result writes inside a transaction calling `verifyLeaseOwnershipTx(tx, fence)` before committing, and distinguish transient vs permanent SSRF/HTTP failures with `TransientJobError` / `PermanentJobError`.
- Keep all local `.env.worker`, `.env.admin`, and `.env.test` files strictly gitignored.
- **Note:** Do not modify migrations `0001`–`0008`; Stage 09 schema additions must start at `0009`.
- **Stage 08-R / 08-R2 / 08-R3 remediation:** See [13-independent-review-remediation.md](13-independent-review-remediation.md), [14-final-worker-lifecycle-correction.md](14-final-worker-lifecycle-correction.md), and [15-final-deadline-and-test-verification.md](15-final-deadline-and-test-verification.md). Call `verifyLeaseOwnershipTx(tx, fence)` before committing resource updates inside Stage 09 handlers (lock order: job row before resource row).
