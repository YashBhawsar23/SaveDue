# Stage 22 — Google Search Console & Production Launch Runbook

> **Important:** No DNS records, Render environment variables, or Google Search Console settings were modified during Stage 22. Complete these steps only after Stage 22 is reviewed, merged to `main`, and deployed to production.

## 1. Pre-Verification Production Checks

1. **Verify Render environment variables** for the live SaveDue web service:
   - `NODE_ENV=production`
   - `APP_PUBLIC_ORIGIN=https://savedue.online` (exact HTTPS apex origin; no Render subdomain)
   - `SERVE_STATIC_WEB=true`
2. **Verify `www.savedue.online` DNS & TLS redirect:**
   - The read-only baseline check returned a TLS/client error on `https://www.savedue.online/`.
   - Confirm in Hostinger DNS and Render Custom Domains that `www.savedue.online` resolves with valid TLS and performs a `301` redirect to `https://savedue.online` so duplicate hostnames cannot occur.
3. **Smoke-test live endpoints after deployment:**
   - `curl -sI https://savedue.online/` → `200`, `text/html; charset=utf-8`, **no** `X-Robots-Tag`, strict `Content-Security-Policy`
   - `curl -s https://savedue.online/robots.txt` → `Allow: /` and `Sitemap: https://savedue.online/sitemap.xml`
   - `curl -s https://savedue.online/sitemap.xml` → `200`, `application/xml; charset=utf-8`, lists `/` and `/extension`
   - `curl -sI https://savedue.online/extension/` → `301` `Location: /extension`
   - `curl -sI https://savedue.online/privacy` → `404` + `X-Robots-Tag: noindex, nofollow`
   - `curl -sI https://savedue.online/sign-in` → `200` + `X-Robots-Tag: noindex, nofollow`
   - `curl -sI https://savedue.online/og-image.png` → `200`, `image/png`
   - `curl -sI https://savedue-private-beta.onrender.com/` → if still accessible, verify Render redirect or `X-Robots-Tag: noindex, nofollow` (note: if `APP_PUBLIC_ORIGIN=https://savedue.online` on the same service, requests to the `.onrender.com` host still carry `canonical="https://savedue.online/"` — consider disabling direct `.onrender.com` indexing or redirecting at edge if desired).

## 2. Google Search Console Domain Property Setup

1. Open [Google Search Console](https://search.google.com/search-console) signed into the owner Google account.
2. Click **Add property** → select **Domain** (covers `https://savedue.online`, `http`, and any subdomains under one property).
3. Enter `savedue.online` (no protocol, no path).
4. Copy the exact `google-site-verification=...` TXT record value provided by Google Search Console.
   _(Do not use any placeholder or fabricated token.)_

## 3. Add DNS TXT Record in Hostinger

1. Sign in to Hostinger → **Domains** → `savedue.online` → **DNS / Nameservers**.
2. Add a new DNS record:
   - **Type:** `TXT`
   - **Name / Host:** `@`
   - **TXT Value:** paste the exact `google-site-verification=...` string from Google Search Console
   - **TTL:** default (`3600` or lower if available)
3. Do **not** modify existing `A`, `CNAME`, `MX`, SPF, DKIM, or DMARC records.
4. Wait for DNS propagation (usually 5–30 minutes; occasionally up to 24 hours).
5. Return to Google Search Console and click **Verify**.
6. Keep the TXT record in Hostinger permanently; removing it revokes Search Console verification.

## 4. Submit Sitemap & Request Indexing

1. In Google Search Console, open **Sitemaps**.
2. Enter `sitemap.xml` (full URL: `https://savedue.online/sitemap.xml`) and click **Submit**.
3. Confirm status updates to **Success** with **2 discovered pages** (`/` and `/extension`).
4. Use **URL Inspection** for:
   - `https://savedue.online/` → click **Test Live URL** → confirm prerendered content, canonical `https://savedue.online/`, valid `WebSite` / `WebApplication` structured data, and zero crawl errors → click **Request Indexing**.
   - `https://savedue.online/extension` → click **Test Live URL** → confirm canonical `https://savedue.online/extension` and `SoftwareApplication` structured data → click **Request Indexing**.

## 5. Post-Submission Monitoring Cadence

- **Week 1–2:** Check **Pages / Indexing** and **Sitemaps** reports for soft-404s, canonical mismatches, or unexpected indexed URLs.
- **Month 1+:** Review **Performance** (queries, impressions, CTR) and **Enhancements** for structured-data validity. Natural indexing typically takes several days to weeks after submission.
- **Social card spot check:** Share `https://savedue.online/` and `https://savedue.online/extension` in WhatsApp/LinkedIn/X preview tools after deploy to confirm `/og-image.png` renders crisply.
