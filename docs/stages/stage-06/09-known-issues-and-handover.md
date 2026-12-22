# Stage 06 / 06-R / 06-R2 / 06-R3 — Known Issues and Handover

## 1. Known Issues & Limitations

| ID         | Severity        | Description                                                                                                                                           | Status / Mitigation                                                                                                                                                                           |
| ---------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `S6-KI-01` | Info            | Remote GitHub Actions Linux CI (`S6-65`) has not run yet because Stage 06-R3 stops before commit/push.                                                | Run after project-owner approval and push authorisation.                                                                                                                                      |
| `S6-KI-02` | Info            | Loaded-view filters (`All`, `Active`, `Favourites`, `Archived`) operate only on loaded cursor pages; full-archive search/filtering is Stage 07 scope. | Clearly labelled when more cursor pages remain.                                                                                                                                               |
| `S6-KI-03` | Info            | Browser-native `beforeunload` prompts cannot be custom-styled and may not run on forced crashes or mobile tab eviction.                               | Paired with in-app `DirtyGuardProvider` and real `history.go` `popstate` guard.                                                                                                               |
| `S6-KI-04` | Info            | Pre-existing npm 11 `allowScripts` warning for `esbuild@0.28.2`.                                                                                      | Unchanged; `npm audit` reports 0 vulnerabilities.                                                                                                                                             |
| `S6-KI-05` | Accepted        | **S3-39** Better Auth session-token storage exception remains unchanged with compensating controls.                                                   | Accepted by project owner in Stage 03.                                                                                                                                                        |
| `S6-KI-06` | Info            | `scripts/dev.mjs` can stall in non-interactive PowerShell sessions.                                                                                   | Unchanged; direct node/vite launchers and Playwright E2E run cleanly.                                                                                                                         |
| `S6-KI-07` | Action Required | Superseded `F:\saved-resources-stage-06-r2-review.zip` contains the pre-rotation `.env.admin` file (historical exposure).                             | All 5 local DB credentials rotated & permanent allowlist archive guard added (`scripts/review-archive.mjs`). **Project owner should securely delete or quarantine `stage-06-r2-review.zip`.** |

## 2. Ready-for-Review Checklist

- Stage 06-R3 findings (`FIX-S6R3-01` credential exposure + permanent archive guard, `FIX-S6R3-02` delayed mutation tests) resolved and verified.
- All 5 exposed project-local PostgreSQL credentials on `127.0.0.1:55432` rotated; old passwords rejected (`28P01`), new passwords accepted, data/RLS intact.
- Original `S6-01`–`S6-65` mapped individually (`64 PASS`, `1 NOT VERIFIED` = `S6-65`).
- Migrations `0001`–`0005` untouched; Stage 03 screenshots restored cleanly.
- Clean replacement archive created and independently verified at `F:\saved-resources-stage-06-r3-clean-review.zip`.
- Prior archives preserved untouched (owner must securely remove/quarantine superseded `stage-06-r2-review.zip`).
- No commit, push, merge, deployment, or Stage 07 work performed.
