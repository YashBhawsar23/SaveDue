# 02 — Free-Tier Provider Comparison (`NFR-COST-001`)

> **Verification Note:** Limits reflect official provider documentation reviewed on **2026-12-24**. Free-tier terms change frequently; re-verify immediately prior to creating any account.

## 1. Backend API / Full-Stack Compute

| Provider               | Free Tier Limits                                                 | Commercial Use | Node/Fastify Fit | Key Caveats                                                                                 |
| ---------------------- | ---------------------------------------------------------------- | -------------- | ---------------- | ------------------------------------------------------------------------------------------- |
| **Render Free**        | 512 MB RAM, shared CPU, 750 instance-hours/month, HTTPS included | Allowed        | **Strong**       | Spins down after 15 min idle (~1 min cold start); ephemeral disk; no artificial keep-alives |
| **Vercel Hobby**       | Serverless Fluid Compute, 300s max timeout                       | **Prohibited** | Weak             | Strictly non-commercial/personal only; stateful Fastify server requires adapter rewrite     |
| **Cloudflare Workers** | 100k req/day, 10 ms CPU time limit                               | Allowed        | Poor for API     | 10 ms CPU limit is incompatible with OWASP `scrypt` (`N=32768, r=8, p=3`) password hashing  |

**Selection:** **Render Free** for the single Fastify web service (serving both `/api/*` and compiled `apps/web/dist` if single-origin remediation is implemented).

## 2. Static Frontend Hosting (Optional Alternative)

| Provider             | Free Tier Limits                                      | Commercial Use | Caveats                                                                  |
| -------------------- | ----------------------------------------------------- | -------------- | ------------------------------------------------------------------------ |
| **Cloudflare Pages** | Unlimited static bandwidth/requests, 500 builds/month | Allowed        | Best option if separating frontend; Pages Functions hit 10 ms CPU cap    |
| **Vercel Hobby**     | Static + serverless                                   | **Prohibited** | Non-commercial only; avoid as permanent SaaS foundation                  |
| **Render Static**    | Included alongside free services                      | Allowed        | Separate origin complicates `SameSite=Lax` cookies & CSRF unless proxied |

## 3. Managed PostgreSQL Database

| Provider           | Storage / Compute Limits                            | PG Versions | Custom Roles / RLS | Expiry / Pause Policy                                        | Backups               |
| ------------------ | --------------------------------------------------- | ----------- | ------------------ | ------------------------------------------------------------ | --------------------- |
| **Neon Free**      | 1 GB storage/project, 100 CU-hours/mo, 5 GB egress  | PG 14–19    | **Yes** (raw SQL)  | Scales to zero after 5 min idle; **does NOT expire/delete**  | 6-hour PITR history   |
| **Supabase Free**  | 500 MB DB quota (2 GB disk, read-only at 95%), 5 GB | PG 15–17    | Yes                | **Auto-pauses after 7 days** inactivity (1-yr manual resume) | **None** on Free plan |
| **Render PG Free** | 1 GB SSD                                            | Standard    | Yes                | **EXPIRES & DELETES after 30 days** (+14-day grace)          | Not suitable          |

**Selection:** **Neon Free** (explicitly select PostgreSQL 18; never use Render's expiring free PostgreSQL as primary database).

## 4. Transactional Email Delivery

| Provider        | Free Quota                              | Custom Domain Required?                                | Caveats                                                                              |
| --------------- | --------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| **Brevo Free**  | 300 emails/day (~9,000/mo), no overages | **No** (shared sender works out-of-box, lower trust)   | Forced "Sent with Brevo" footer; weaker deliverability without SPF/DKIM/DMARC domain |
| **Resend Free** | 3,000 emails/mo, 100 emails/day cap     | **Yes** for arbitrary users (`*.resend.dev` test only) | Best choice **once** a custom domain is owned; up to 3 verified domains on Free plan |

**Selection:**

- **No-domain restricted private beta:** **Brevo Free** HTTPS API adapter (expect occasional spam-folder placement; acceptable for owner + known invited testers).
- **Public / domain-verified future stage (Stage 12/19):** **Resend Free** with verified custom domain (SPF/DKIM/DMARC).
