# Stage 20 — Legal, Support and Launch Checklist

## Explicit Owner Decision — Public Legal Pages Deferred

By explicit owner decision in Stage 20:

- **Removed:** `/privacy` (`PrivacyPage`), `/terms` (`TermsPage`), `/contact` (`ContactPage`), `apps/web/src/pages/LegalPages.tsx`, `apps/web/src/stage19.test.tsx`, and all footer/navigation links across `HomeFooter.tsx` and `Layout.tsx`.
- **Not-found behavior:** Navigating to `/privacy`, `/terms`, or `/contact` renders the existing `Page not found` view (covered by regression test in `apps/web/src/App.test.tsx`).
- **Preserved:** Creator section and approved social links (`Instagram`, `LinkedIn`, `WhatsApp`), homepage design, PWA install controls, authentication/security controls, AI opt-in consent & privacy explanations, email preference controls, and internal security/privacy engineering documentation.
- **No legal compliance claim:** Public-facing Privacy Policy, Terms of Use, Contact page, and dedicated security disclosure email remain **DEFERRED**. SaveDue makes no claim of verified GDPR, DPDP Act, CCPA, or other regulatory compliance.

## Public-Launch Blockers vs. Private-Beta Readiness

| Item                                                                | Private Beta Status   | Unrestricted Public Launch Status |
| ------------------------------------------------------------------- | --------------------- | --------------------------------- |
| `BETA_ALLOWLIST_ENABLED=true` active                                | Required & Active     | Must stay ON until blockers clear |
| Shared Render proxy IP rate-limit bucket (`AUTH_TRUST_PROXY=false`) | Accepted (small beta) | **BLOCKER (`S20-BLK-01`)**        |
| Public Privacy Policy, Terms of Use & Contact page                  | Deferred by owner     | **DEFERRED / Owner decision**     |
| Dedicated public security vulnerability contact email               | Not configured        | **Required before public launch** |
| Live `/internal/ops/metrics` & Render/Neon usage verification       | Owner check pending   | Required before public launch     |
| Off-provider encrypted production backup & restore drill            | Owner check pending   | Required before public launch     |
| Physical-device PWA verification (Android/iOS/Windows)              | NOT VERIFIED          | Recommended before install promo  |

## Sequential Owner Verification Checklist

1. **Sync Git & verify deployed SHA:** Run `git fetch origin`; confirm `origin/main` matches the commit currently deployed on Render Dashboard.
2. **Verify CI & merge PR cleanly:** Push approved `feature-testing` commit, confirm GitHub Actions CI passes (all jobs including clean-checkout `npm test`, PostgreSQL integration, migration history `0001`–`0019`, bundle-leak check, and Playwright E2E), then merge to `main` and deploy manually (`autoDeploy: false`).
3. **Check live production metrics:** Call `GET /internal/ops/metrics` with `OPS_METRICS_SECRET` (kept out of Git/logs). Confirm API memory/container peak well below `512 MB`, zero unexpected 5xx spikes, healthy DB pool, zero stuck leases, and review any historical dead-letter rows without deleting them.
4. **Verify Render & Neon free-tier burn:** Check Render instance-hour usage (watching `744/750 hrs/mo` with 24/7 `5-min` UptimeRobot pings), Neon storage (`1 GB` cap) & CU-hours (`100 CU-hrs/mo`), Brevo daily send volume (`300/day` cap), and Groq RPD/TPD (`100 RPD` / `200K TPD`).
5. **Run off-provider encrypted backup drill:** Create an encrypted backup via `scripts/db-prod-backup.mjs backup --confirm-production-backup` (storing `.enc` outside Git/Render), record passphrase securely, and restore into a **separate empty disposable database** (never production!) using `01-prepare-restore-roles.sql` + `02-verify-privileges-and-rls.sql`.
6. **Confirm removed routes post-deploy:** Visit `/privacy`, `/terms`, and `/contact` on production and verify `Page not found` renders with zero broken footer links.
7. **Complete physical-device PWA checks:** Test Chrome (Android), Safari (iPhone/iPad), Chrome (Windows), and Edge (Windows) per `07-pwa-acceptance-and-device-matrix.md`.
8. **Before lifting `BETA_ALLOWLIST_ENABLED`:** Resolve `S20-BLK-01` (verified proxy-IP rate limiting without blindly trusting spoofable headers), revisit deferred legal/contact pages and security contact email, and issue explicit owner launch sign-off.
