# Security Policy

> **Project status:** Stage 20 — Final Acceptance, Deployment and Launch Readiness (`SaveDue`, internal package identifier `saved-resources`). SaveDue is currently deployed as a **restricted private beta** (`BETA_ALLOWLIST_ENABLED=true`) on single-origin HTTPS (Render Free + Neon PostgreSQL 18 with `FORCE ROW LEVEL SECURITY` and 4 least-privilege roles). Unrestricted public registration remains closed pending resolution of shared proxy-IP rate limiting (`S20-BLK-01`). Stages 14 (import/export), 15 (browser extension), semantic search, Web Share Target, and public legal/contact pages remain deferred.

## Reporting a Vulnerability

A dedicated public security contact email address and coordinated disclosure SLA have **not yet been established** and **must be configured before any unrestricted public launch**.

Until a dedicated security contact is configured:

- Do **not** disclose suspected security vulnerabilities in public issues, pull requests, or discussions.
- Report findings privately to the repository maintainers through your approved private communication channel (or GitHub Private Vulnerability Reporting once enabled on the remote repository).

When submitting a report, please include:

- A concise summary of the issue and potential impact.
- Steps or a minimal proof of concept to reproduce the issue.
- Affected files, endpoints, or configuration settings.
- Any suggested remediation, if known.

## Supported Versions

Only the active release branch is maintained during restricted private beta. No unrestricted public production SLA is offered.

## Security Controls & Documented Tradeoffs

- Never commit real secrets, tokens, API keys, credentials, database dumps, or `.env` files.
- Never place backend secrets in frontend `VITE_*` variables.
- Passwords enforce a `10`-character minimum / `128`-character maximum with curated weak-password screening and OWASP `scrypt` (`N=32768, r=8, p=3`); MFA/2FA is intentionally excluded for private beta.
- Service worker caching strictly allowlists public build-hashed static assets (`savedue-static-<hash>`) and never stores HTML navigations, API responses, credentials, tokens, URLs, or private notes.
- See [`docs/security/threat-model.md`](docs/security/threat-model.md), [`docs/security/privacy-and-data-handling.md`](docs/security/privacy-and-data-handling.md), and [`docs/stages/stage-20/04-final-security-and-privacy-assessment.md`](docs/stages/stage-20/04-final-security-and-privacy-assessment.md).
