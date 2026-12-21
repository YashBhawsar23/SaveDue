# Security Policy

> **Project status:** Stage 01 — Engineering Foundation (`saved-resources`, temporary working title). This repository is **not** deployed for public use and does not yet implement authentication, database persistence, webpage retrieval, AI processing, or reminder delivery.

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
