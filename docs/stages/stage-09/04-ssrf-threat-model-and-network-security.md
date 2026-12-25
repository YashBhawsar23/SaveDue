# 04 — SSRF Threat Model and Network Security

## Threat Mitigations

| Threat                                  | Control Implemented                                                                                                                                                                                                                                                                                       |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Private / loopback / metadata IP access | Default-deny IPv4/IPv6 validator (`ip-policy.ts`) covering all RFC private, loopback, CGNAT, link-local, metadata, multicast, reserved, mapped, NAT64, Teredo, 6to4, ULA, entire IPv6 `2001::/23` IANA special-purpose parent block, RFC 9602 `5f00::/16`, and RFC 9637 `3fff::/20` documentation ranges. |
| Obfuscated numeric / encoded IPv4 hosts | Reuses `validateAndNormalizeResourceUrl` + rejects all direct IPv4/IPv6 literals for extraction.                                                                                                                                                                                                          |
| Internal / single-label hostnames       | Rejects single-label names, `localhost`, `.localhost`, `.local`, `.internal`, `.home.arpa`, `.lan`, `.localdomain`, `.arpa`, `.onion`, `.nip.io`, `.sslip.io`, `.xip.io`, `metadata.google.internal`, `metadata.goog`.                                                                                    |
| Mixed public/private DNS responses      | Validates **every** returned A/AAAA record; fails closed if **any** record is unsafe or empty. Bounds concurrent OS-level DNS lookups (`MAX_INFLIGHT_DNS = 8`).                                                                                                                                           |
| DNS rebinding (TOCTOU)                  | Resolves DNS once per hop; custom `lookup` callback returns ONLY the pinned validated IP; verifies non-empty `socket.remoteAddress` matches pinned IP on `connect`, `secureConnect`, and response (fails closed if missing/malformed/mismatched).                                                         |
| Environment proxy bypass                | `agent: false` on native `http.request`/`https.request` (ignores `HTTP_PROXY`/`HTTPS_PROXY` and disables cross-host pooling).                                                                                                                                                                             |
| Unsafe redirects / downgrade / loops    | Manual redirects (max `3`), rejects raw `Location` forbidden characters/whitespace/backslashes/credentials before URL normalization, loop detection, HTTPS→HTTP downgrade blocked, does not transfer query consent to redirects with different query parameters, applies host pacing per hop.             |
| TLS interception / spoofing             | Original hostname preserved for `Host`, TLS `servername` (SNI), and cert verification (`rejectUnauthorized: true`, `minVersion: "TLSv1.2"`).                                                                                                                                                              |
| Decompression bombs & binary downloads  | Requests `Accept-Encoding: identity`, rejects non-identity `Content-Encoding`, allows only `text/html` and `application/xhtml+xml`, enforces `16 KiB` header cap and live streaming byte cap (`1 MiB` default / `2 MiB` hard max).                                                                        |
| Sensitive URL / cookie / note leakage   | Fragments stripped before send; zero cookies/auth/notes sent; sensitive path/query heuristics block tokens/signed URLs/JWTs; query-bearing URLs require explicit owner consent.                                                                                                                           |

## Centralised Limits (`EXTRACTION_LIMITS`)

- DNS timeout: `2,000 ms` | Connect: `3,000 ms` | First byte: `5,000 ms` | Total network: `15,000 ms`
- Parse timeout: `5,000 ms` | Max redirects: `3` | Max headers: `16 KiB` | Max in-flight DNS: `8`
- Body: `1 MiB` default (`2 MiB` hard max) | Retry-After cap: `300,000 ms` (5 min)
- Worker extraction concurrency: `1` (dedicated semaphore, default) | Per-host spacing: `1,000 ms` (process-local monotonic pacer, applied on initial and redirect hops)
- Abuse caps: `20` requests/min/user (softly applied on auto-save/edit without blocking manual save/edit), `25` pending jobs/user, `500` global pending extraction jobs (`app.admit_extraction_capacity` advisory-locked admission), `30s` per-resource retry cooldown, `3` max attempts.

## Crawler Policy & Limitations

- Identifies as `SaveDueBot/0.1 (+https://github.com/YashBhawsar23/SaveDue; resource-extraction)`.
- Respects polite per-host minimum spacing (`1s`) and bounded `Retry-After` on `429`/`5xx`.
- Does **not** bypass CAPTCHAs, paywalls, bot protections, or login walls; does **not** fetch subresources (images/scripts/CSS/favicons).
- **Documented limitation:** Automatic `robots.txt` parsing is not implemented in Stage 09 (extraction is strictly user-initiated, single-document, non-crawling, rate-limited). Sensitive-URL heuristics cannot identify every private/secret URL.
