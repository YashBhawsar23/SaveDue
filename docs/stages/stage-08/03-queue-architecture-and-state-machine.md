# 03 — Queue Architecture and State Machine

## 1. Component Boundaries

```mermaid
flowchart LR
  subgraph Producer["API / Domain Producer (app role)"]
    TX["withUserTransaction()"]
    ENQ["enqueueJob(tx, input)"]
  end

  subgraph PG["PostgreSQL 18 (app.background_jobs)"]
    TBL["FORCE RLS + Composite FK<br/>(user_id, resource_id)"]
  end

  subgraph Worker["Worker Process (worker role)"]
    REC["reclaimExpiredLeases()"]
    CLM["claimJobs() SKIP LOCKED"]
    ENG["Execution Engine<br/>(AbortSignal + Heartbeat)"]
    REG["Explicit Handler Registry"]
    INS["inspectQueueStats()"]
  end

  TX --> ENQ --> TBL
  REC --> TBL
  CLM --> TBL
  ENG --> REG
  ENG -->|"renew / succeed / fail (fenced)"| TBL
  INS --> TBL
```

- Producers run inside existing user-scoped transactions (`withUserTransaction`) using the `app` role; jobs and domain rows commit or roll back atomically.
- Workers run as a separate process using the dedicated restricted `worker` role (`DATABASE_WORKER_URL`), claiming **strictly 1 job per available execution slot** (`batchSize: 1`) and never holding open DB transactions during handler execution.
- Immediately before invoking any handler, `verifyClaimedJobFenceForStart()` acquires a `FOR SHARE` row lock and checks `lease_expires_at > clock_timestamp()`.
- Frontend bundles import zero worker or PostgreSQL code.

## 2. Explicit Execution Outcomes (Stage 08-R)

Mutually exclusive worker-side outcomes prevent late settlement or timeout/shutdown races from recording false success:

- `succeeded`, `retried`, `dead_letter`, `timed_out_retried`, `timed_out_dead_letter`, `lease_lost`, `skipped_stale_before_start`, `budget_expired_abandoned`, `shutdown_abandoned`, `unresolved_non_cooperative`.

## 2. Job State Machine

```mermaid
stateDiagram-v2
  [*] --> queued: enqueueJob (app role)
  queued --> cancelled: cancelQueuedJob (app role)
  queued --> running: claimJobs (worker role, lease_token issued)
  running --> succeeded: completeJobSucceeded (fenced)
  running --> queued: transient fail / lease expired (attempts < max)
  running --> dead_letter: permanent fail / UNSUPPORTED_JOB_TYPE / attempts exhausted
  succeeded --> [*]
  dead_letter --> [*]
  cancelled --> [*]
```

Database `CHECK` constraint `chk_bg_jobs_state_consistency` enforces exact column invariants for every state (lease fields required iff `running`, `completed_at` required iff terminal, `last_error_code` required for `dead_letter`, `attempt_count <= max_attempts`).

## 3. Delivery Guarantees

1. **At-least-once execution** (never exactly-once external side effects).
2. **Exclusive ownership of a valid unexpired lease** via unique `lease_token` + `lease_owner` + database `now()`.
3. **Idempotent committed business effects** via `verifyLeaseOwnershipTx(tx, fence)` for future handlers.
