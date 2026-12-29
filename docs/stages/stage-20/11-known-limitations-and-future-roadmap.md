# Stage 20 — Known Limitations and Future Roadmap

## Active Known Limitations

| ID           | Limitation                                                          | Impact                                                                      | Mitigation / Owner Path                                                                               |
| ------------ | ------------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `S20-BLK-01` | `AUTH_TRUST_PROXY=false` behind Render proxy                        | Independent users share proxy IP rate-limit bucket                          | Keep `BETA_ALLOWLIST_ENABLED=true`; resolve via verified proxy architecture before public launch      |
| `S20-L01`    | Homepage marquee has no manual Play/Pause control (req. #3)         | Potential **WCAG 2.2 SC 2.2.2** limitation despite `prefers-reduced-motion` | Accepted visual decision; document honestly (axe does not verify SC 2.2.2)                            |
| `S20-L02`    | 10-character single-factor password policy, no MFA/2FA              | Lower entropy ceiling than 15-char or MFA                                   | Mitigated by expanded blocklist, OWASP scrypt (`N=32768, r=8, p=3`), and rate limits                  |
| `S20-L03`    | Physical-device PWA checks (`Android`/`iOS`/`Windows`) unverified   | Real OS install/shortcuts/offline behavior not confirmed on hardware        | Owner runs checklist in `07-pwa-acceptance-and-device-matrix.md`                                      |
| `S20-L04`    | Live authenticated `/internal/ops/metrics` & prod backup unverified | Current prod queue/RSS & real prod restore drill not executed by agent      | Owner executes steps 3–5 in `09-legal-support-and-launch-checklist.md`                                |
| `S20-L05`    | Render Free `750 hrs/mo` tight under 24/7 `5-min` UptimeRobot pings | `~744 hrs/mo` leaves only `~6 hrs/mo` headroom in a 31-day month            | Avoid additional free services in the workspace; consider relaxing ping interval if headroom tightens |
| `S20-L06`    | Public legal pages (`/privacy`, `/terms`, `/contact`) deferred      | No published legal policies or public security email yet                    | Owner-deferred; revisit before unrestricted public launch                                             |
| `S20-L07`    | Local `main`/`origin/main` refs stale vs live Render deployment     | Local refs show PR #25/#27 while live serves Stage 19.1-R SW                | Owner runs `git fetch origin` and confirms Render deployed SHA                                        |

## Explicitly Deferred Product Scope

- **Stage 14:** Bookmark import and CSV/JSON/account-data export.
- **Stage 15:** Browser extension (Manifest V3).
- **Stage 16 (deferred portion):** Semantic embeddings and `pgvector` vector search.
- **Stage 19.1 (deferred portion):** Web Share Target (`POST /share-target`), browser push notifications, offline resource storage/creation, and Background Sync.
- **Public legal/support pages:** `/privacy`, `/terms`, `/contact`, and dedicated security contact email.
- **Commercial / mobile:** Monetisation, billing, and native iOS/Android apps.
