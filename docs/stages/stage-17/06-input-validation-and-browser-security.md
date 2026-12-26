# Stage 17 — Input Validation and Browser Security

## 1. API Input Validation & Injection Resistance

- **SQL injection:** **PASS** — parameterised SQL throughout every repository; allowlisted `ORDER BY`; `ILIKE ... ESCAPE '\'`; strict UUID/cursor verification; `to_tsquery` receives only `/[\p{L}\p{N}]{3,}/gu` tokens joined with `|` as a bound parameter; `statement_timeout = 3000ms` on search.
- **Unknown-field handling:** **PASS** _(Fixed in Stage 17)_ — `SEC-S17-009` added `.strict()` to `notificationIdParamSchema`, `listNotificationsQuerySchema`, and `unsubscribeQuerySchema`, and introduced a dedicated strict `{ limit, cursor }` schema for `/api/categories` and `/api/tags`.
- **Error-response redaction:** **PASS** _(Fixed in Stage 17)_ — `SEC-S17-007` broadened `sensitive` in `app.setErrorHandler` to cover all `/api/*` routes (preventing non-prod raw validation messages on newer routes).
- **Malformed JSON & payload caps:** **PASS** — Fastify `bodyLimit: 256 KiB` globally (tighter 16 KiB per-route limit on `/api/auth/*` noted as defense-in-depth).

## 2. Browser Security & XSS / Storage Audit

- **XSS sinks (`dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `document.write`, `eval`, `new Function`, `srcDoc`):** **PASS** — `0` occurrences across `apps/web/src`.
- **External URLs & `target="_blank"`:** **PASS** — every external link gated by `validateAndNormalizeResourceUrl` (blocking `javascript:`, `data:`, embedded creds, ambiguous IPv4); all 4 `target="_blank"` links include `rel="noopener noreferrer"`.
- **Persistent storage:** **PASS** — `0` occurrences of `localStorage`, `sessionStorage`, `indexedDB`, `document.cookie`, `WebSocket`, `EventSource`, or `sendBeacon`.
- **`BroadcastChannel`:** **PASS** — emits only non-sensitive lifecycle event codes (`signed-out`, `signed-in`, `account-deleted`, `session-revoked`) + timestamp.
- **Security headers & CSP:** **PASS** _(Fixed in Stage 17)_ — `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, restrictive `Permissions-Policy`, HSTS in production, strict `default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; object-src 'none'`, and global `/api/*` `cache-control: no-store` + `pragma: no-cache` (`SEC-S17-007`).
- **Session-expiry handling across read queries:** **PASS** _(Fixed in Stage 17)_ — `SEC-S17-016` fixed `AppShell.tsx` to throw `ApiRequestError` (preventing automatic retries on `401/403/429`), moved originating-session `handleAuthExpiry` into `queryFn` across `AppShell`, `NotificationsPage`, `RemindersPage`, `EnrichmentPanel`, `AiPreferencesCard` (now showing an error `<Alert>` on load failure!), and `NotificationPreferencesCard`.
- **Token scrubbing & history integrity:** **PASS** _(Fixed in Stage 17)_ — `SEC-S17-017` scrubs `?token=` from `window.location` in `UnsubscribePage` and preserves `window.history.state` (`__srIdx`) in both `UnsubscribePage` and `ResetPasswordPage`.
- **Runtime error recovery:** **PASS** _(Fixed in Stage 17)_ — `SEC-S17-018` added zero-telemetry [`ErrorBoundary.tsx`](file:///F:/saved-resources/apps/web/src/components/ErrorBoundary.tsx) around `<AppRoutes />`.
- **Stale UI copy:** **PASS** _(Fixed in Stage 17)_ — `SEC-S17-020` updated outdated reminder delivery notice in `RemindersPage.tsx` and expanded `DeleteAccountPage` deletion inventory copy in `AccountPages.tsx`.
- **Search query URL privacy (`?q=`):** Documented honestly (`__srScope` history-state isolation prevents cross-session/foreign deep-link execution; `returnTo` strips query strings; `Referrer-Policy: no-referrer`).

## 3. Hosting-Dependent Headers (Stage 19 Verification Required)

Reverse-proxy TLS termination, `HSTS` on apex/edge, final `AUTH_TRUST_PROXY` / `TRUSTED_PROXY_CIDRS` behind Render's load balancer, and production `COOKIE_SECURE` transmission remain external Stage 19 checks.
