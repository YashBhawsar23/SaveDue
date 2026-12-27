# Stage 18 — Known Limitations and Stage 19 Handover

## Remaining Local Limitations

- **Cross-browser scope:** Chromium ran the full 14-test authenticated E2E suite; Firefox 162.0.1 and WebKit 27.2 passed public homepage, `/register`, `320px` overflow, and reduced-motion verification (`audit-stage18-ui.mjs`).
- **Assistive tech:** Automated `axe-core` WCAG 2.2 AA (`0` violations across 19 populated routes + 14 E2E tests) does not substitute for live NVDA/VoiceOver/TalkBack and physical mobile device testing.
- **Laboratory vs field metrics:** All CWV (`FCP`/`LCP`/`CLS`) and RSS numbers are local Windows laboratory figures, not real-user field metrics or Linux 512 MB container measurements.
- **Related resources at 10k active rows:** Interleaved A/B benchmarking confirmed Stage 18 pre-aggregation improved latency from `746.75 ms` (`141,657` hits) to **`481.62 ms` (`2,127` hits, `1.55×` faster, `66.6×` fewer buffer hits)**; defer stored `tsvector`/GIN until real user libraries justify write/storage overhead.
- **`npm ci`:** Not re-run because zero dependencies or `package-lock.json` entries changed.

## Stage 19 Production Infrastructure Handover Checklist

1. Re-measure API + worker peak RSS on the actual Linux `512 MB` host (keep worker separate or enforce `EXTRACTION_CONCURRENCY=1`; never run continuous 30s polling against Neon Free — schedule `--mode=batch` and `--mode=cleanup` via external cron).
2. Provision least-privilege PostgreSQL roles (`migrator`, `app`, `worker`, optional `owner`), apply migrations `0001`–`0018`, confirm PITR/backup restore drill, and enforce zero-spend billing caps (`NFR-COST-001`).
3. Verify Render/proxy CIDRs before enabling `AUTH_TRUST_PROXY=true`, verify HTTPS/HSTS and `Secure`/`HttpOnly`/`SameSite=Lax` cookies, and redact `?q=` query strings in ingress logs where supported.
4. Confirm live Brevo sender DNS (`SPF`/`DKIM`/`DMARC`) and Groq ZDR/free-tier quota terms before enabling production email/AI.
5. Complete owner decisions `OD-S17-01..03`, `OD-S17-06`, add `/privacy`, `/terms`, `/contact` before public launch, and securely delete superseded `F:\saved-resources-stage-06-r2-review.zip` (`S6-KI-07`).

## Handover Status

Stage 18 and Stage 18-R are **complete locally and ready for independent review**. No commit, push, merge, deployment, or Stage 19 work has been performed.
