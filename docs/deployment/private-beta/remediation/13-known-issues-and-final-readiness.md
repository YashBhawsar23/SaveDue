# 13 — Known Issues and Final Readiness

## 1. Known Issues and Operational Caveats

| ID          | Severity | Description                                                                                                         | Status / Mitigation                                                                                   |
| ----------- | -------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| PB-KNOWN-01 | Info     | Real Render Free, Neon Free, Brevo Free, and public HTTPS edge behaviours have not yet been executed in the cloud.  | **NOT VERIFIED** — execute controlled owner provisioning per `11-manual-owner-setup-guide.md`.        |
| PB-KNOWN-02 | Low      | Brevo has no per-request API flag to disable open/click tracking.                                                   | Plain-text `textContent` avoids HTML pixels; owner must disable tracking globally in Brevo dashboard. |
| PB-KNOWN-03 | Low      | Render does not publish static inbound proxy CIDRs; `AUTH_TRUST_PROXY=false` treats all clients via shared peer IP. | Fail-closed against spoofed `X-Forwarded-For`; acceptable for restricted private beta.                |
| PB-KNOWN-04 | Info     | Neon Free provides a 6-hour PITR window only.                                                                       | Owner must schedule manual offline encrypted `pg_dump -Fc` backups.                                   |
| PB-KNOWN-05 | Info     | `npm run test:coverage` hits the default `5000ms` timeout on `stage06r2.test.tsx:677` (`5195ms`) under v8 overhead. | Passes cleanly (`211/211`) with `--testTimeout=15000`; standard `npm run test` passes comfortably.    |
| PB-KNOWN-06 | Info     | Windows `SIGTERM` in `scripts/measure-prod-memory.mjs` terminates the child process with exit code `null`.          | Expected Win32 signal semantics; verify POSIX graceful shutdown in Render deploy logs.                |
| PB-KNOWN-07 | Info     | `npm ci` reports `esbuild@0.28.2` postinstall script outside `allowScripts`.                                        | Pre-existing tooling warning; `npm audit` reports `0` vulnerabilities.                                |

## 2. Preserved Baselines

- Git branch: `feature-testing` fast-forwarded to approved Stage 07 main merge `9000965` (no commits, pushes, or merges performed during this preparation stage).
- Original 11 read-only assessment docs under `docs/deployment/private-beta/` preserved intact.
- Migrations `0001`–`0006` unmodified byte-for-byte.
- `package-lock.json` unmodified (zero new dependencies).
- Local isolated PostgreSQL `18.6` stopped cleanly; system PostgreSQL (`5432`) untouched.

## 3. Final Readiness Classification

**`READY FOR INDEPENDENT REVIEW AND CONTROLLED CLOUD PROVISIONING`**

All `DEPLOY-01` through `DEPLOY-10` local implementation, security hardening, managed-role simulation, `pg_dump`/`pg_restore` drill, standalone memory measurement, single-origin Chromium CSP verification, automated test suites (`211/211` unit, `59/59` live PostgreSQL integration, `4/4` Chromium E2E, `0` audit vulnerabilities), documentation, and secure review archive checks pass. No cloud resources have been provisioned and no Git commits/pushes have been made.
