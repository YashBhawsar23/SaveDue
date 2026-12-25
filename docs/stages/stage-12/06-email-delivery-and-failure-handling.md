# Stage 12 / 12-R — Email Delivery and Failure Handling

## 1. Provider-Independent Adapter (`apps/worker/src/notifications/email-adapter.ts`)

Completely independent of uncommitted private-beta email files and separate from Better Auth account/security emails.

| Transport      | Use                                | Notes                                                                                   |
| -------------- | ---------------------------------- | --------------------------------------------------------------------------------------- |
| `disabled`     | Safe default                       | Zero outbound email; in-app notifications unaffected                                    |
| `memory`       | Automated unit/integration tests   | Forbidden when `NODE_ENV=production`                                                    |
| `local-outbox` | Local dev (`.local/email-outbox/`) | Mode `0o600` files inside gitignored dir; forbidden when `NODE_ENV=production`          |
| `brevo`        | Zero-cost HTTPS candidate          | Fixed endpoint `https://api.brevo.com/v3/smtp/email`, `redirect: "error"`, `16 KiB` cap |

## 2. Failure & Ambiguity Classification

- **`accepted`:** Valid bounded 2xx JSON object containing a non-empty sanitised string `messageId`. Provider acceptance is **not** guaranteed inbox placement.
- **`retryable_failure`:** Definitively non-accepted errors (`429` with capped `Retry-After`, pre-connect `ENOTFOUND` / `EAI_AGAIN` / `ECONNREFUSED`). Retried with bounded exponential backoff + jitter.
- **`permanent_failure`:** `400`/`401`/`403`/`404`/`422`, invalid API key/sender, or unexpected redirect. Stops retrying immediately.
- **`ambiguous`:** Request timeout, abort in flight, mid-flight socket reset, **all `5xx` responses (including `503` with `Retry-After`)**, empty/malformed/oversized 2xx responses, or missing/blank `messageId`. Halts automatic retry to avoid duplicate emails.
- Unused response bodies on non-2xx/redirect/oversized paths are disposed via `response.body?.cancel().catch(() => {})`.
- Sends `List-Unsubscribe: <unsubscribeUrl>` only (omits unsupported `List-Unsubscribe-Post: List-Unsubscribe=One-Click`).
- **No locks across HTTP:** `reserve_email_delivery()` commits before `adapter.send()`; `finalize_email_delivery()` locks and revalidates active lease + `processing_fence_token` with fresh `clock_timestamp()` after.
- **Unavoidable boundary:** Once an email has been handed to an external provider, SaveDue cannot recall it.

## 3. Privacy-Preserving Generic Plain-Text Template

Includes SaveDue display name, formatted scheduled local time + timezone, authenticated `/app/reminders` link, `/settings` link, and confirmation-gated `/unsubscribe?token=...` link. **Never** includes user-entered titles, private notes, saved URLs, query strings, extracted text, or AI output. App origin is validated strictly with `validateTrustedAppOrigin()` (rejecting userinfo, paths, queries, fragments).

## 4. Shared Durable Quotas & Deferral

Atomic PostgreSQL buckets (`global:day`, `global:hour`, `user:<id>:day`) enforced inside `reserve_email_delivery()` prevent multiple concurrent worker processes from bypassing limits. Exhausted deliveries transition to `quota_deferred` until window rollover **without** consuming queue retry attempts. Expired buckets are pruned by `worker:cleanup`.
