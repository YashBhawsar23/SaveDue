# Stage 12 / 12-R — Security and Privacy Verification

- **Cross-account isolation:** Bob receives uniform `404` on Alice's notification `GET` and `POST .../read` endpoints and empty `/api/notifications`.
- **Database role isolation (live verified on PostgreSQL `18.6`):**
  - `saved_resources_app` receives `42501` when attempting `INSERT` into `app.notifications`, `UPDATE` on `app.notification_deliveries`, or `EXECUTE` on any worker RPC (including `cleanup_expired_unsubscribe_tokens`).
  - `saved_resources_worker` receives `42501` on direct reads/writes to `app.notifications`, `app.notification_deliveries`, `app.email_delivery_quotas`, `app.email_unsubscribe_tokens`, `app.reminders`, `app.users`, and `app.personal_notes`, and cannot invoke `confirm_email_unsubscribe_token` or `revoke_user_unsubscribe_tokens`.
  - All 9 `SECURITY DEFINER` functions verified with `prosecdef = true`, `search_path = pg_catalog, app`, and `PUBLIC` revoked.
  - All 5 Stage 12 tables (`notifications`, `notification_deliveries`, `email_delivery_quotas`, `email_unsubscribe_tokens`, `user_preferences`) verified with `relrowsecurity = true` and `relforcerowsecurity = true`.
- **Payload & template privacy:** Queue payloads verified free of private notes, saved URLs, query secrets, and recipient emails. Plain-text email templates are generic by design and never include user-entered titles, private notes, or saved URLs (canary URL+token preserved strictly in-app).
- **Origin validation:** `validateTrustedAppOrigin()` rejects userinfo, non-root paths, query strings, fragments, and non-HTTP(S) schemes in `REMINDER_APP_PUBLIC_ORIGIN` and `buildReminderEmailTemplate()`.
- **Provider security:** `BrevoReminderEmailAdapter` uses a fixed HTTPS endpoint, `redirect: "error"`, `16 KiB` response cap, strict timeout, response-body disposal on unused streams, conservative `ambiguous` handling for all `5xx` and missing-`messageId` `2xx`, and never leaks API keys into returned results or logs.
- **XSS safety:** Notification titles render strictly as React text nodes (verified with `<script>alert(1)</script>` in `stage12.test.tsx`).
- **CSRF & caching:** Authenticated notification routes enforce session-context headers, `requireVerifiedAuth`, `enforceOriginCheck` on mutations, rate limits, and `Cache-Control: no-store`.
- **Frontend bundle leak scan:** `apps/web/dist` scanned clean (`WEB_BUNDLE_LEAK_CHECK=CLEAN`) for backend/provider secrets and internal DB identifiers.
- **Local outbox safety:** Writes mode `0o600` files inside gitignored `.local/email-outbox/`, forbidden in `production`.
