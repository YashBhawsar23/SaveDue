# Stage 20 — PWA Acceptance and Device Matrix

## Automated & Live Header Acceptance

| Requirement                                           | Status   | Evidence                                                                                                                 |
| ----------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------ |
| Valid manifest & 8 canonical PNG icons                | PASS     | Live `200` + `application/manifest+json; charset=utf-8` + `no-cache`; unit, API, and E2E verified.                       |
| Service worker scope `/` & CSP `worker-src`           | PASS     | Live `/sw.js` returns `Service-Worker-Allowed: /`, `no-cache`; CSP includes `worker-src 'self'; manifest-src 'self'`.    |
| Deterministic versioning (assets+template+policy)     | PASS     | Stage 19.1-R collision repro (`BEFORE_FIX COLLISION=true` → `AFTER_FIX COLLISION=false`) + unit tests.                   |
| App-level install capture (`beforeinstallprompt`)     | PASS     | `initPwaInstallListeners()` in `main.tsx`; unit + E2E verified across `/app/dashboard` → `/settings`.                    |
| App shortcuts (4 routes)                              | PASS     | `/app/resources/new`, `/app`, `/app/dashboard`, `/app/reminders` redirect signed-out users to `/sign-in`.                |
| Static-only Cache Storage & zero private data         | PASS     | Canary audit in `tests/e2e/stage19-1-pwa.spec.ts` verifies zero URLs/notes/emails/tokens/APIs/`index.html`.              |
| Runtime + install cache limits (`100` / `2M` / `10M`) | PASS     | Serialized `computeCacheUsage()` enforced on all write paths; tested in SW sandbox.                                      |
| Branded offline `503` + security headers              | PASS     | `Content-Security-Policy`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`. |
| Offline save honesty & draft retention                | PASS     | Error alert displayed, draft preserved, zero silent queue or false success.                                              |
| Safe waiting-worker updates & failed Build C          | PASS     | Real-browser E2E with authenticated unsaved Quick Save draft, real changed JS hash, failed Build C safety.               |
| Kill-switch retirement & rollback documented          | PASS     | `docs/stages/stage-19-1-pwa/07-deployment-update-and-rollback-runbook.md`.                                               |
| Web Share Target                                      | DEFERRED | Excluded cleanly per ADR-0026.                                                                                           |

## Physical-Device Verification Matrix

| Device / Browser        | OS Install   | Standalone Launch | App Shortcuts | Offline Fallback | Update Cycle | Status           |
| ----------------------- | ------------ | ----------------- | ------------- | ---------------- | ------------ | ---------------- |
| Chrome on Windows       | NOT VERIFIED | NOT VERIFIED      | NOT VERIFIED  | NOT VERIFIED     | NOT VERIFIED | **NOT VERIFIED** |
| Edge on Windows         | NOT VERIFIED | NOT VERIFIED      | NOT VERIFIED  | NOT VERIFIED     | NOT VERIFIED | **NOT VERIFIED** |
| Chrome on Android       | NOT VERIFIED | NOT VERIFIED      | NOT VERIFIED  | NOT VERIFIED     | NOT VERIFIED | **NOT VERIFIED** |
| Safari on iPhone / iPad | NOT VERIFIED | NOT VERIFIED      | N/A           | NOT VERIFIED     | NOT VERIFIED | **NOT VERIFIED** |

> Desktop Playwright emulation and UA spoofing do **not** verify native OS installation. Release implication: SaveDue remains safe to use as a normal website across all devices; installable-PWA claims for a specific OS should wait until the owner completes the checklist in `docs/stages/stage-19-1-pwa/06-installation-and-device-compatibility.md`.
