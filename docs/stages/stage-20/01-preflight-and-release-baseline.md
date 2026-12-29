# Stage 20 — Preflight and Release Baseline

- **Date:** 2026-12-30
- **Repository:** `F:\saved-resources`
- **Active branch:** `feature-testing`
- **Starting HEAD:** `ce442e3c299a9f763a14f172e496651cc2a06a84` (`Fix PWA tests on clean CI checkout`)
- **Working tree at preflight:** Clean

## Git Branch & Deployment Reconciliation

| Reference / Environment              | Observed Commit / State                                                      | Evidence Classification                               |
| ------------------------------------ | ---------------------------------------------------------------------------- | ----------------------------------------------------- |
| Local `feature-testing`              | `ce442e3` (includes Stage 19.1, 19.1-R, CI test fix)                         | Independently verified locally                        |
| Local `origin/feature-testing`       | `ce442e3`                                                                    | Independently verified locally                        |
| Local `origin/main` ref              | `4af3a41` (`Merge pull request #27`) — **stale local ref**                   | Independently verified locally (not re-fetched live)  |
| Local `main` branch ref              | `ca48a2c` (`Merge pull request #25`) — **stale local ref**                   | Independently verified locally                        |
| Live Render (`savedue-private-beta`) | Serving Stage 19.1-R SW (`BUILD_VERSION=7ca757787b3b31b2`, `12,349 B`, CSP+) | Independently verified via read-only HTTPS GET checks |

> **Reconciliation note:** Local `main` and `origin/main` refs predate Stage 19.1, while the live Render service is already serving the hardened Stage 19.1-R service worker (`caches.has` and `OFFLINE_CSP` present) and strict CSP including `worker-src 'self'; manifest-src 'self'`. Before merging Stage 20, the owner should `git fetch origin` and confirm exact `origin/main` SHA in GitHub and Render Dashboard.

## Recent Milestone Lineage on `feature-testing`

- `4af3a41` — PR #27 (10-char password policy + expanded weak-password blocklist)
- `af6908a` → `c6b1789` → `3f5e0a8` — Floating Quick Save panel + focus & E2E fixes
- `8f3d6e1` — Integration test migration deadlock prevention (`ACCESS EXCLUSIVE` lock ordering)
- `9878d96` → `2c06dc0` — Homepage refinement & restored regression coverage
- `f2c3682` → `f50b47b` → `ce442e3` — Stage 19.1 PWA, Stage 19.1-R hardening, clean-checkout CI fix

## Database Migrations Present

19 versioned SQL migrations (`0001_foundation_schema.sql` through `0019_reminder_email_context_rpc.sql`). No new database migrations are introduced in Stage 20.
