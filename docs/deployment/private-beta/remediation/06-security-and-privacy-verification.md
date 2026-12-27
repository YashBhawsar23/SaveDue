# 06 — Security and Privacy Verification

## 1. Security Headers and Strict CSP (`DEPLOY-09`)

Production and static-serving responses emit hardened security headers via `apps/api/src/app.ts` and `apps/api/src/static-web.ts`:

| Header                      | Observed Value (Verified Locally)                                                                                                                                                                    |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `content-security-policy`   | `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'` |
| `x-content-type-options`    | `nosniff`                                                                                                                                                                                            |
| `x-frame-options`           | `DENY`                                                                                                                                                                                               |
| `referrer-policy`           | `no-referrer`                                                                                                                                                                                        |
| `permissions-policy`        | `camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()`                                                                                                                   |
| `strict-transport-security` | Enabled in `NODE_ENV=production` (`max-age=31536000; includeSubDomains`)                                                                                                                             |
| `cache-control` (API/404)   | `no-store` (confirmed on unknown `/api/does-not-exist` `404` JSON response)                                                                                                                          |
| `cache-control` (HTML)      | `no-cache` on `index.html` SPA fallback                                                                                                                                                              |
| `cache-control` (assets)    | `public, max-age=31536000, immutable` on `/assets/*`                                                                                                                                                 |

### Real Chromium Single-Origin CSP Verification

Tested against compiled `apps/api/dist/index.js` serving compiled `apps/web/dist` across `/`, `/sign-in`, `/register`, and `/app` (redirecting to `/sign-in?returnTo=%2Fapp`):

- **CSP violations:** `0` across all 4 routes (zero `unsafe-inline` scripts or `unsafe-eval`).
- **Stylesheet & rendering check:** 1 stylesheet loaded; submit button rendered cleanly (`rgb(15, 92, 78)`) under `style-src 'self'`.
- **Page errors:** `0`.
- **Expected console entries:** 5 unauthenticated `GET /api/me -> 401 (Unauthorized)` probes only.
- **Edge routes:** `/api/does-not-exist` → JSON `404` (`NOT_FOUND`, `no-store`); `/assets/index.js.map` → `404`; `/docs` (disabled) → `404`; `POST /sign-in` → `405`.

## 2. Authentication, Data Isolation and Proxy Trust

- **Better Auth + accepted `S3-39` exception:** Preserved unchanged.
- **Source maps:** `build.sourcemap = false` in `apps/web/vite.config.ts`; zero `.map` files in `apps/web/dist`.
- **No dev runtime or local paths in frontend bundle:** Fixed Vite 8 `envDir` leak so `apps/web/dist/assets/*.js` contains zero `jsxDEV`, `jsx-dev-runtime`, or `saved-resources` strings.
- **Proxy trust (`DEPLOY-05`):** `AUTH_TRUST_PROXY=false`; Render does not publish static inbound CIDRs. Spoofed `X-Forwarded-For` headers cannot bypass IP rate limits (verified by integration test).
- **Allowlist privacy (`DEPLOY-02`):** Allowlist is strictly server-side, never bundled into frontend code, returns enumeration-safe generic responses, and immediately revokes removed sessions with `403 BETA_ACCESS_RESTRICTED`.
- **Brevo email privacy (`DEPLOY-01`):** Plain-text `textContent` only, fixed HTTPS host, `redirect: "error"`, sanitised error metadata with zero secrets/tokens/recipients/bodies logged.

## 3. Residual Risks and Cloud Controls (`NOT VERIFIED`)

- Live HSTS header delivery and TLS termination on Render Free edge proxy: **NOT VERIFIED**.
- Live Neon Free TLS certificate validation (`sslmode=verify-full`) and `neon_superuser` exclusion: **NOT VERIFIED**.
- Global disablement of Brevo open/click tracking in the Brevo web dashboard: **NOT VERIFIED** (manual owner step).
- Single-origin shared-IP rate-limit contention behind Render's shared proxy under real traffic: **NOT VERIFIED**.
