# Stage 22 / 22-R — Google Search Console & Production Launch Runbook

> **Important:** No DNS records, Render environment variables, or Google Search Console settings were modified during Stage 22 or Stage 22-R. Complete these steps only after independent review approval, merge to `main`, and production deployment. Local verification does **not** mean pages are already indexed by Google.

## 1. Pre-Verification Production Checks

1. **Verify Render environment variables** for the live SaveDue web service:
   - `NODE_ENV=production`
   - `APP_PUBLIC_ORIGIN=https://savedue.online` (exact HTTPS apex origin)
   - `SERVE_STATIC_WEB=true`
   - Note: `render.yaml` already runs `npm ci --include=dev && npm run build`, which generates and validates `dist/seo/home.html` and `dist/seo/extension.html`. Server startup fails closed if either file is missing or malformed.
2. **Confirm canonical-domain consolidation:**
   - **Preferred canonical host:** `https://savedue.online`
   - **Legacy Render host (`https://savedue-private-beta.onrender.com`):** Automatically serves `X-Robots-Tag: noindex, nofollow`, rewritten `<meta name="robots" content="noindex, nofollow" />`, `robots.txt` (`Allow: /`, no `Sitemap:` so crawlers can observe `noindex`), and `404` for `/sitemap.xml` — even if a client spoofs `X-Forwarded-Host: savedue.online`.
   - **`https://www.savedue.online/`:** Baseline check hit a TLS/client error. Verify Hostinger DNS and Render Custom Domains so `www.savedue.online` terminates TLS cleanly and `301`-redirects to `https://savedue.online`.
3. **Smoke-test live endpoints after deployment:**
   - `curl -sI https://savedue.online/` → `200`, **no** `X-Robots-Tag`, strict `Content-Security-Policy`
   - `curl -s https://savedue.online/robots.txt` → `Allow: /` and `Sitemap: https://savedue.online/sitemap.xml`
   - `curl -s https://savedue.online/sitemap.xml` → `200`, `application/xml; charset=utf-8`, lists `/` and `/extension`
   - `curl -sI https://savedue.online/extension/` → `301` `Location: /extension`
   - `curl -sI "https://savedue.online/extension/?utm_source=smoke"` → `301` `Location: /extension?utm_source=smoke`
   - `curl -sI https://savedue.online/extension//` → `404` + `X-Robots-Tag: noindex, nofollow`
   - `curl -sI https://savedue.online/privacy` → `404` + `X-Robots-Tag: noindex, nofollow`
   - `curl -sI https://savedue.online/sign-in` → `200` + `X-Robots-Tag: noindex, nofollow`
   - `curl -sI https://savedue-private-beta.onrender.com/` → `200` + **`X-Robots-Tag: noindex, nofollow`**
   - `curl -s https://savedue-private-beta.onrender.com/robots.txt` → `Allow: /` (no `Sitemap:`)
   - `curl -sI https://savedue-private-beta.onrender.com/sitemap.xml` → `404` + `X-Robots-Tag: noindex, nofollow`

## 2. Google Search Console Domain Property Setup

1. Open [Google Search Console](https://search.google.com/search-console) with the owner Google account.
2. Click **Add property** → **Domain** → enter `savedue.online` (no protocol or path).
3. Copy the real `google-site-verification=...` TXT record value provided by Google Search Console _(never use a fabricated placeholder)_.

## 3. Add DNS TXT Record in Hostinger

1. Hostinger → **Domains** → `savedue.online` → **DNS / Nameservers**.
2. Add record:
   - **Type:** `TXT`
   - **Name / Host:** `@`
   - **TXT Value:** paste the exact `google-site-verification=...` value
   - **TTL:** default (`3600` or lower)
3. Leave existing `A`, `CNAME`, `MX`, SPF, DKIM, and DMARC records untouched.
4. Wait for propagation (typically 5–30 minutes; occasionally up to 24 hours), then click **Verify** in Google Search Console.
5. Keep the TXT record permanently.

## 4. Submit Sitemap & Request Indexing

1. In Google Search Console → **Sitemaps**, submit `sitemap.xml` (`https://savedue.online/sitemap.xml`).
2. Confirm status is **Success** with **2 discovered pages** (`/` and `/extension`).
3. Use **URL Inspection** → **Test Live URL** → **Request Indexing** for:
   - `https://savedue.online/`
   - `https://savedue.online/extension`
4. Optional post-deploy spot check: run [Google Rich Results Test](https://search.google.com/test/rich-results) and social preview validators (LinkedIn, X, WhatsApp).

## 5. Monitoring Cadence

- **Week 1–2:** Check **Indexing / Pages** for unexpected URLs (especially `savedue-private-beta.onrender.com` — confirm excluded by `noindex`), soft-404s, or canonical mismatches.
- **Month 1+:** Monitor **Performance** (queries, impressions, clicks, CTR). Natural indexing typically takes several days to weeks after submission.
