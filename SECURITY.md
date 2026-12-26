# Security Policy

> **Project status:** Stage 17 — Comprehensive Privacy, Security and Abuse Prevention Audit (`SaveDue`, internal package identifier `saved-resources`). Implemented features include authentication, PostgreSQL 18 persistence with `FORCE ROW LEVEL SECURITY` and least-privilege roles, URL/resource management, organisation, full-text search, durable background jobs, SSRF-hardened webpage extraction, opt-in AI enrichment, reminders, in-app notifications, opt-in reminder emails, dashboard, interactive homepage, and local related-resource discovery (migrations `0001`–`0015`). This repository is **not** yet deployed for general public use; Stage 14 (import/export), Stage 15 (browser extension), and semantic search remain deferred.

## Reporting a Vulnerability

A dedicated public security contact email address and coordinated disclosure SLA have **not yet been established** and **must be configured before any public deployment or external beta**.

Until a dedicated security contact is configured:

- Do **not** disclose suspected security vulnerabilities in public issues, pull requests, or discussions.
- Report findings privately to the repository maintainers through your organisation's approved private communication channel (or GitHub Private Vulnerability Reporting once enabled on the remote repository).

When submitting a report, please include:

- A concise summary of the issue and potential impact.
- Steps or a minimal proof of concept to reproduce the issue.
- Affected files, endpoints, or configuration settings.
- Any suggested remediation, if known.

## Supported Versions

Only the active development branch is currently maintained during pre-launch stage-gated development. No version is currently supported for production use.

## Security Expectations for Contributors

- Never commit real secrets, tokens, API keys, credentials, or `.env` files.
- Never place backend secrets in frontend `VITE_*` variables.
- Treat all future external webpage content, redirects, and AI outputs as untrusted input.
- Do not log raw secrets, session tokens, private notes, or unredacted personal data.
- See [`docs/security/threat-model.md`](docs/security/threat-model.md) and [`docs/security/privacy-and-data-handling.md`](docs/security/privacy-and-data-handling.md) for current security and privacy requirements.
