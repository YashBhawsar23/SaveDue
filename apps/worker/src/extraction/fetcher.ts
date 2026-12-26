import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import type { LookupAddress } from "node:dns";
import type { Socket } from "node:net";
import type { TLSSocket } from "node:tls";
import { performance } from "node:perf_hooks";
import {
  ALLOWED_EXTRACTION_CONTENT_TYPES,
  EXTRACTION_LIMITS,
  evaluateExtractionUrlEligibility,
  type ExtractionErrorCode,
} from "@saved-resources/shared/extraction";
import { normalizeIpForComparison, validatePublicRoutableIp } from "./ip-policy.js";

export interface DnsResolutionRecord {
  address: string;
  family: number;
}

export type DnsResolverFn = (hostname: string) => Promise<readonly DnsResolutionRecord[]>;

export interface SecureFetchLimits {
  dnsTimeoutMs?: number;
  connectTimeoutMs?: number;
  firstByteTimeoutMs?: number;
  totalTimeoutMs?: number;
  maxHeaderBytes?: number;
  maxBodyBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
}

export interface SecureFetchOptions {
  /** Initial owner consent flag for query-bearing URLs. */
  allowQueryParams?: boolean;
  /** External cancellation signal (worker timeout / lease loss / shutdown). */
  signal?: AbortSignal;
  /** Optional monotonic clock source (for deterministic tests). */
  nowMs?: () => number;
  /** Optional process-local host pacer invoked on redirect destination hops. */
  hostPacer?: {
    waitTurn(hostname: string, signal?: AbortSignal, deadlineMs?: number): Promise<void>;
  };
  /** Optional limit overrides (strictly clamped to hard maximums). */
  limits?: SecureFetchLimits;
  /**
   * Optional DNS resolver injection strictly for deterministic automated tests.
   * Never exposed via environment variables or production config.
   */
  __testDnsResolver?: DnsResolverFn;
  /**
   * Optional HTTP/HTTPS request module override strictly for unit tests that
   * verify IP pinning, Host/SNI, peer checks, redirects, and byte caps without
   * opening external network traffic.
   * Never exposed via environment variables or production config.
   */
  __testTransport?: {
    httpRequest: typeof http.request;
    httpsRequest: typeof https.request;
  };
  /**
   * Strictly test-only peer validator override (used ONLY by isolated loopback
   * TLS fixture tests where a real local server binds `127.0.0.1`).
   * Production callers cannot pass this via any config or env var.
   */
  __testIpValidator?: (
    ip: string,
  ) => { allowed: true; family: 4 | 6; normalizedIp: string } | { allowed: false; reason: string };
}

export interface SecureFetchSuccess {
  ok: true;
  finalUrl: string;
  finalHost: string;
  httpStatus: number;
  contentType: string;
  charset: string;
  bodyBytes: number;
  html: string;
  redirectCount: number;
  durationMs: number;
  hadQueryParams: boolean;
}

export interface SecureFetchFailure {
  ok: false;
  code: ExtractionErrorCode;
  retryable: boolean;
  httpStatus: number | null;
  retryAfterMs: number | null;
  durationMs: number;
}

export type SecureFetchResult = SecureFetchSuccess | SecureFetchFailure;

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const SUPPORTED_CHARSETS = new Map<string, string>([
  ["utf-8", "utf-8"],
  ["utf8", "utf-8"],
  ["us-ascii", "utf-8"],
  ["ascii", "utf-8"],
  ["iso-8859-1", "windows-1252"],
  ["latin1", "windows-1252"],
  ["windows-1252", "windows-1252"],
  ["cp1252", "windows-1252"],
]);

function fail(
  code: ExtractionErrorCode,
  retryable: boolean,
  startedAt: number,
  nowMs: () => number,
  extra: { httpStatus?: number | null; retryAfterMs?: number | null } = {},
): SecureFetchFailure {
  return {
    ok: false,
    code,
    retryable,
    httpStatus: extra.httpStatus ?? null,
    retryAfterMs: extra.retryAfterMs ?? null,
    durationMs: Math.max(0, Math.round(nowMs() - startedAt)),
  };
}

function defaultDnsResolver(hostname: string): Promise<readonly DnsResolutionRecord[]> {
  return dns.lookup(hostname, { all: true, verbatim: true });
}

function parseContentTypeHeader(raw: string | undefined): {
  mimeType: string;
  charset: string | null;
} {
  if (!raw) return { mimeType: "", charset: null };
  const parts = raw.split(";");
  const mimeType = (parts[0] ?? "").trim().toLowerCase();
  let charset: string | null = null;
  for (let i = 1; i < parts.length; i += 1) {
    const part = parts[i]!.trim();
    const match = /^charset\s*=\s*"?([a-zA-Z0-9._-]+)"?$/i.exec(part);
    if (match?.[1]) {
      charset = match[1].toLowerCase();
      break;
    }
  }
  return { mimeType, charset };
}

function detectMetaCharset(buf: Buffer): string | null {
  // Inspect only the first 2 KiB as pure ASCII bytes to avoid allocating large strings.
  const sniff = buf.subarray(0, Math.min(buf.length, 2048)).toString("latin1");
  const m1 = /<meta\s+[^>]*charset\s*=\s*["']?\s*([a-zA-Z0-9._-]+)\s*["']?/i.exec(sniff);
  if (m1?.[1]) return m1[1].toLowerCase();
  const m2 =
    /<meta\s+[^>]*http-equiv\s*=\s*["']?content-type["']?[^>]*content\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9._-]+)/i.exec(
      sniff,
    );
  if (m2?.[1]) return m2[1].toLowerCase();
  return null;
}

export function parseRetryAfterMs(
  raw: string | string[] | undefined,
  maxMs: number = EXTRACTION_LIMITS.MAX_RETRY_AFTER_MS,
): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || typeof value !== "string") return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    const sec = Number(trimmed);
    if (!Number.isFinite(sec) || sec < 0) return null;
    return Math.min(maxMs, Math.round(sec * 1000));
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const delta = parsedDate - Date.now();
    return Math.min(maxMs, Math.max(0, Math.round(delta)));
  }
  return null;
}

// Bounded in-flight OS-level DNS resolution counter (FIX-S9R-06A).
// Prevents repeated DNS timeouts from accumulating unbounded unresolved OS lookups.
let activeDnsLookups = 0;

export function getActiveDnsLookupCount(): number {
  return activeDnsLookups;
}

function hasForbiddenRawLocationChars(raw: string): boolean {
  if (raw.includes("\\")) return true;
  if (/\s/.test(raw)) return true;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < raw.length ? raw.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
      else return true;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

async function resolveDnsBounded(
  hostname: string,
  resolver: DnsResolverFn,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<
  | { ok: true; records: readonly DnsResolutionRecord[] }
  | { ok: false; code: ExtractionErrorCode; retryable: boolean }
> {
  if (signal?.aborted) {
    return { ok: false, code: "EXTRACTION_CANCELLED", retryable: true };
  }
  if (activeDnsLookups >= EXTRACTION_LIMITS.MAX_INFLIGHT_DNS) {
    return { ok: false, code: "DNS_TIMEOUT", retryable: true };
  }

  const waitMs = Math.max(1, Math.floor(timeoutMs));
  let timer: NodeJS.Timeout | undefined;
  let aborted = false;
  activeDnsLookups += 1;
  let slotReleased = false;
  const releaseSlot = () => {
    if (!slotReleased) {
      slotReleased = true;
      activeDnsLookups = Math.max(0, activeDnsLookups - 1);
    }
  };

  try {
    const res = await new Promise<readonly DnsResolutionRecord[]>((resolve, reject) => {
      const onAbort = () => {
        if (aborted) return;
        aborted = true;
        if (timer) clearTimeout(timer);
        reject(Object.assign(new Error("cancelled"), { code: "ABORT" }));
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      timer = setTimeout(() => {
        if (aborted) return;
        aborted = true;
        signal?.removeEventListener("abort", onAbort);
        reject(Object.assign(new Error("dns_timeout"), { code: "DNS_TIMEOUT" }));
      }, waitMs);

      Promise.resolve()
        .then(() => resolver(hostname))
        .then(
          (records) => {
            releaseSlot();
            if (timer) clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            if (!aborted) resolve(records);
          },
          (err) => {
            releaseSlot();
            if (timer) clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            if (!aborted) reject(err);
          },
        );
    });
    return { ok: true, records: res };
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === "ABORT") {
      return { ok: false, code: "EXTRACTION_CANCELLED", retryable: true };
    }
    if (code === "DNS_TIMEOUT" || code === "ETIMEOUT") {
      return { ok: false, code: "DNS_TIMEOUT", retryable: true };
    }
    if (code === "EAI_AGAIN" || code === "ESERVFAIL") {
      return { ok: false, code: "DNS_LOOKUP_FAILED", retryable: true };
    }
    // ENOTFOUND / ENODATA / unknown -> fail closed.
    return { ok: false, code: "DNS_LOOKUP_FAILED", retryable: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isTlsError(err: unknown): boolean {
  const code = (err as { code?: string })?.code ?? "";
  return (
    code.startsWith("ERR_TLS") ||
    code.startsWith("CERT_") ||
    code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ||
    code === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
    code === "SELF_SIGNED_CERT_IN_CHAIN" ||
    code === "HOSTNAME_MISMATCH" ||
    code === "ERR_TLS_CERT_ALTNAME_INVALID"
  );
}

/**
 * SSRF-resistant, IP-pinned, bounded HTTP/HTTPS HTML retriever.
 *
 * Security invariants:
 * - Zero `fetch()`, zero automatic redirects, zero environment proxy usage (`agent: false`).
 * - Resolves DNS once per hop (bounded `2s`), validates **every** returned A/AAAA record,
 *   fails closed on mixed/private/empty results.
 * - Pins the chosen validated IP via a custom `lookup` callback so Node never performs
 *   a second uncontrolled DNS lookup during connection establishment.
 * - Preserves original hostname for `Host` header, TLS SNI (`servername`), and strict
 *   TLS certificate verification (`rejectUnauthorized: true`, `minVersion: "TLSv1.2"`).
 * - Verifies actual connected `socket.remoteAddress` matches the pinned validated IP
 *   before permitting HTTP data flow.
 * - Enforces header cap (`16 KiB`), identity `Content-Encoding`, HTML/XHTML `Content-Type`,
 *   declared `Content-Length` check, AND live streaming byte cap (`1 MiB` default, `2 MiB` hard max).
 */
export async function secureFetchHtml(
  initialUrl: string,
  options: SecureFetchOptions = {},
): Promise<SecureFetchResult> {
  const nowMs = options.nowMs ?? (() => performance.now());
  const startedAt = nowMs();

  const limits = {
    dnsTimeoutMs: Math.min(
      EXTRACTION_LIMITS.DNS_TIMEOUT_MS,
      Math.max(50, Math.floor(options.limits?.dnsTimeoutMs ?? EXTRACTION_LIMITS.DNS_TIMEOUT_MS)),
    ),
    connectTimeoutMs: Math.min(
      EXTRACTION_LIMITS.CONNECT_TIMEOUT_MS,
      Math.max(
        50,
        Math.floor(options.limits?.connectTimeoutMs ?? EXTRACTION_LIMITS.CONNECT_TIMEOUT_MS),
      ),
    ),
    firstByteTimeoutMs: Math.min(
      EXTRACTION_LIMITS.FIRST_BYTE_TIMEOUT_MS,
      Math.max(
        50,
        Math.floor(options.limits?.firstByteTimeoutMs ?? EXTRACTION_LIMITS.FIRST_BYTE_TIMEOUT_MS),
      ),
    ),
    totalTimeoutMs: Math.min(
      EXTRACTION_LIMITS.TOTAL_NETWORK_TIMEOUT_MS,
      Math.max(
        50,
        Math.floor(options.limits?.totalTimeoutMs ?? EXTRACTION_LIMITS.TOTAL_NETWORK_TIMEOUT_MS),
      ),
    ),
    maxHeaderBytes: Math.min(
      EXTRACTION_LIMITS.MAX_RESPONSE_HEADER_BYTES,
      Math.max(
        1024,
        Math.floor(options.limits?.maxHeaderBytes ?? EXTRACTION_LIMITS.MAX_RESPONSE_HEADER_BYTES),
      ),
    ),
    maxBodyBytes: Math.min(
      EXTRACTION_LIMITS.HARD_MAX_BODY_BYTES,
      Math.max(
        1024,
        Math.floor(options.limits?.maxBodyBytes ?? EXTRACTION_LIMITS.DEFAULT_MAX_BODY_BYTES),
      ),
    ),
    maxRedirects: Math.min(
      EXTRACTION_LIMITS.MAX_REDIRECTS,
      Math.max(0, Math.floor(options.limits?.maxRedirects ?? EXTRACTION_LIMITS.MAX_REDIRECTS)),
    ),
    userAgent: options.limits?.userAgent ?? EXTRACTION_LIMITS.USER_AGENT,
  };

  const deadlineMs = startedAt + limits.totalTimeoutMs;
  const dnsResolver = options.__testDnsResolver ?? defaultDnsResolver;
  const ipValidator = options.__testIpValidator ?? validatePublicRoutableIp;
  const httpRequest = options.__testTransport?.httpRequest ?? http.request;
  const httpsRequest = options.__testTransport?.httpsRequest ?? https.request;

  let currentUrl = initialUrl;
  let hadHttps = false;
  let queryConsent = options.allowQueryParams === true;
  let initialOrigin: string;
  let initialQuerySearch: string;
  try {
    const parsedInitial = new URL(initialUrl);
    initialOrigin = parsedInitial.origin;
    initialQuerySearch = parsedInitial.search;
  } catch {
    initialOrigin = "";
    initialQuerySearch = "";
  }
  // Query consent is strictly scoped to the originally authorised origin + query string
  // and is permanently revoked once a redirect crosses any other origin.
  let canCarryQueryConsent =
    options.allowQueryParams === true && initialOrigin.length > 0 && initialQuerySearch.length > 0;
  let redirectCount = 0;
  const visitedUrls = new Set<string>();

  while (true) {
    if (options.signal?.aborted) {
      return fail("EXTRACTION_CANCELLED", true, startedAt, nowMs);
    }
    const remainingTotalMs = Math.floor(deadlineMs - nowMs());
    if (remainingTotalMs <= 0) {
      return fail("TIMEOUT", true, startedAt, nowMs);
    }

    // Reapply full URL eligibility and privacy policy on initial URL AND every redirect hop.
    const eligibility = evaluateExtractionUrlEligibility(currentUrl, {
      allowQueryParams: queryConsent,
    });
    if (!eligibility.eligible) {
      if (redirectCount > 0) {
        return fail("UNSAFE_REDIRECT", false, startedAt, nowMs);
      }
      return fail(eligibility.code, false, startedAt, nowMs);
    }

    // Never allow HTTPS -> HTTP downgrade across redirects.
    if (hadHttps && eligibility.protocol === "http:") {
      return fail("UNSAFE_REDIRECT", false, startedAt, nowMs);
    }
    if (eligibility.protocol === "https:") {
      hadHttps = true;
    }

    // Detect redirect loops across visited canonical URLs (fragment-stripped).
    if (visitedUrls.has(eligibility.fetchUrl)) {
      return fail("REDIRECT_LOOP", false, startedAt, nowMs);
    }
    visitedUrls.add(eligibility.fetchUrl);

    // Bounded DNS resolution + all-record public IP validation.
    const dnsBudgetMs = Math.min(limits.dnsTimeoutMs, Math.floor(deadlineMs - nowMs()));
    if (dnsBudgetMs <= 0) {
      return fail("TIMEOUT", true, startedAt, nowMs);
    }
    const dnsResult = await resolveDnsBounded(
      eligibility.hostname,
      dnsResolver,
      dnsBudgetMs,
      options.signal,
    );
    if (!dnsResult.ok) {
      return fail(dnsResult.code, dnsResult.retryable, startedAt, nowMs);
    }
    if (!dnsResult.records || dnsResult.records.length === 0) {
      return fail("DNS_VALIDATION_FAILED", false, startedAt, nowMs);
    }

    // Validate EVERY returned DNS candidate — fail closed on mixed public/private results!
    const validated: Array<{ address: string; family: 4 | 6 }> = [];
    for (const rec of dnsResult.records) {
      const check = ipValidator(rec.address);
      if (!check.allowed) {
        return fail("DNS_VALIDATION_FAILED", false, startedAt, nowMs);
      }
      validated.push({ address: check.normalizedIp, family: check.family });
    }

    const pinned = validated[0]!;
    const pinnedNormalized = normalizeIpForComparison(pinned.address);
    if (!pinnedNormalized) {
      return fail("DNS_VALIDATION_FAILED", false, startedAt, nowMs);
    }

    const hopRemainingMs = Math.floor(deadlineMs - nowMs());
    if (hopRemainingMs <= 0) {
      return fail("TIMEOUT", true, startedAt, nowMs);
    }

    const parsedHop = new URL(eligibility.fetchUrl);
    const hopPath = `${parsedHop.pathname}${parsedHop.search}`;
    const isHttps = eligibility.protocol === "https:";
    const requestFn = isHttps ? httpsRequest : httpRequest;

    const hopResult = await new Promise<
      | { kind: "redirect"; location: string | undefined; httpStatus: number }
      | {
          kind: "success";
          httpStatus: number;
          contentType: string;
          charset: string;
          bodyBytes: number;
          html: string;
        }
      | { kind: "error"; failure: SecureFetchFailure }
    >((resolve) => {
      let settled = false;
      let receivedResponseHeaders = false;
      let connectTimer: NodeJS.Timeout | undefined;
      let firstByteTimer: NodeJS.Timeout | undefined;
      let totalTimer: NodeJS.Timeout | undefined;
      let req: http.ClientRequest | undefined;
      let activeSocket: Socket | undefined;

      const clearAll = () => {
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = undefined;
        }
        if (firstByteTimer) {
          clearTimeout(firstByteTimer);
          firstByteTimer = undefined;
        }
        if (totalTimer) {
          clearTimeout(totalTimer);
          totalTimer = undefined;
        }
        options.signal?.removeEventListener("abort", onAbort);
      };

      const finish = (
        value:
          | { kind: "redirect"; location: string | undefined; httpStatus: number }
          | {
              kind: "success";
              httpStatus: number;
              contentType: string;
              charset: string;
              bodyBytes: number;
              html: string;
            }
          | { kind: "error"; failure: SecureFetchFailure },
      ) => {
        if (settled) return;
        settled = true;
        clearAll();
        resolve(value);
      };

      const destroyActive = () => {
        try {
          req?.destroy();
        } catch {
          // ignore
        }
        try {
          activeSocket?.destroy();
        } catch {
          // ignore
        }
      };

      const onAbort = () => {
        destroyActive();
        finish({
          kind: "error",
          failure: fail("EXTRACTION_CANCELLED", true, startedAt, nowMs),
        });
      };

      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener("abort", onAbort, { once: true });

      const connectBudget = Math.min(limits.connectTimeoutMs, hopRemainingMs);
      const firstByteBudget = Math.min(limits.firstByteTimeoutMs, hopRemainingMs);

      totalTimer = setTimeout(() => {
        destroyActive();
        finish({ kind: "error", failure: fail("TIMEOUT", true, startedAt, nowMs) });
      }, hopRemainingMs);

      connectTimer = setTimeout(() => {
        destroyActive();
        finish({ kind: "error", failure: fail("TIMEOUT", true, startedAt, nowMs) });
      }, connectBudget);

      // Pinned custom lookup: returns ONLY the pre-validated IP address.
      // Never performs a second OS DNS query!
      const pinnedLookup = (
        _host: string,
        opts: { all?: boolean | undefined },
        cb: (
          err: NodeJS.ErrnoException | null,
          address: string | LookupAddress[],
          family?: number,
        ) => void,
      ) => {
        if (opts && opts.all) {
          cb(null, [{ address: pinned.address, family: pinned.family }]);
          return;
        }
        cb(null, pinned.address, pinned.family);
      };

      const reqOptions: https.RequestOptions = {
        protocol: eligibility.protocol,
        hostname: eligibility.hostname,
        port: eligibility.port,
        path: hopPath,
        method: "GET",
        // Disable connection pooling & environment proxy reuse completely.
        agent: false,
        lookup: pinnedLookup,
        maxHeaderSize: limits.maxHeaderBytes,
        headers: {
          Host: eligibility.hostname,
          "User-Agent": limits.userAgent,
          Accept: "text/html, application/xhtml+xml;q=0.9",
          "Accept-Encoding": "identity",
          Connection: "close",
        },
        ...(isHttps
          ? {
              servername: eligibility.hostname,
              rejectUnauthorized: true,
              minVersion: "TLSv1.2" as const,
            }
          : {}),
      };

      try {
        req = requestFn(reqOptions, (res) => {
          receivedResponseHeaders = true;
          if (connectTimer) {
            clearTimeout(connectTimer);
            connectTimer = undefined;
          }
          if (firstByteTimer) {
            clearTimeout(firstByteTimer);
            firstByteTimer = undefined;
          }

          // Fail closed on missing, malformed, or mismatched actual peer identity!
          const peerIp = res.socket?.remoteAddress;
          if (!peerIp) {
            res.destroy();
            destroyActive();
            finish({
              kind: "error",
              failure: fail("DNS_VALIDATION_FAILED", false, startedAt, nowMs),
            });
            return;
          }
          const peerNorm = normalizeIpForComparison(peerIp);
          const peerCheck = ipValidator(peerIp);
          if (!peerCheck.allowed || !peerNorm || peerNorm !== pinnedNormalized) {
            res.destroy();
            destroyActive();
            finish({
              kind: "error",
              failure: fail("DNS_VALIDATION_FAILED", false, startedAt, nowMs),
            });
            return;
          }

          const statusCode = res.statusCode ?? 0;

          if (REDIRECT_STATUS_CODES.has(statusCode)) {
            const locRaw = res.headers.location;
            const loc = Array.isArray(locRaw) ? locRaw[0] : locRaw;
            res.destroy();
            finish({ kind: "redirect", location: loc, httpStatus: statusCode });
            return;
          }

          if (statusCode === 429) {
            const retryAfterMs = parseRetryAfterMs(res.headers["retry-after"]);
            res.destroy();
            finish({
              kind: "error",
              failure: fail("HTTP_RATE_LIMITED", true, startedAt, nowMs, {
                httpStatus: 429,
                retryAfterMs,
              }),
            });
            return;
          }

          if (
            statusCode === 401 ||
            statusCode === 403 ||
            statusCode === 407 ||
            statusCode === 451
          ) {
            res.destroy();
            finish({
              kind: "error",
              failure: fail("HTTP_ACCESS_RESTRICTED", false, startedAt, nowMs, {
                httpStatus: statusCode,
              }),
            });
            return;
          }

          if (statusCode === 404 || statusCode === 410) {
            res.destroy();
            finish({
              kind: "error",
              failure: fail("HTTP_NOT_FOUND", false, startedAt, nowMs, { httpStatus: statusCode }),
            });
            return;
          }

          if (statusCode >= 500) {
            const retryAfterMs = parseRetryAfterMs(res.headers["retry-after"]);
            res.destroy();
            finish({
              kind: "error",
              failure: fail("HTTP_SERVER_ERROR", true, startedAt, nowMs, {
                httpStatus: statusCode,
                retryAfterMs,
              }),
            });
            return;
          }

          if (statusCode < 200 || statusCode >= 300) {
            res.destroy();
            finish({
              kind: "error",
              failure: fail("HTTP_CLIENT_ERROR", false, startedAt, nowMs, {
                httpStatus: statusCode,
              }),
            });
            return;
          }

          // Reject any compressed or non-identity Content-Encoding (zero decompression bombs!).
          const encodingRaw = res.headers["content-encoding"];
          const contentEncoding = (
            Array.isArray(encodingRaw) ? encodingRaw[0] : (encodingRaw ?? "")
          )
            .trim()
            .toLowerCase();
          if (contentEncoding !== "" && contentEncoding !== "identity") {
            res.destroy();
            finish({
              kind: "error",
              failure: fail("UNSUPPORTED_CONTENT_ENCODING", false, startedAt, nowMs, {
                httpStatus: statusCode,
              }),
            });
            return;
          }

          // Allow ONLY HTML/XHTML content types.
          const ctHeaderRaw = res.headers["content-type"];
          const ctHeader = Array.isArray(ctHeaderRaw) ? ctHeaderRaw[0] : ctHeaderRaw;
          const { mimeType, charset: headerCharset } = parseContentTypeHeader(ctHeader);
          if (
            !ALLOWED_EXTRACTION_CONTENT_TYPES.includes(
              mimeType as (typeof ALLOWED_EXTRACTION_CONTENT_TYPES)[number],
            )
          ) {
            res.destroy();
            finish({
              kind: "error",
              failure: fail("UNSUPPORTED_CONTENT_TYPE", false, startedAt, nowMs, {
                httpStatus: statusCode,
              }),
            });
            return;
          }

          // Reject oversized declared Content-Length before buffering a single byte.
          const clRaw = res.headers["content-length"];
          const clStr = Array.isArray(clRaw) ? clRaw[0] : clRaw;
          if (clStr !== undefined) {
            const declared = Number(clStr.trim());
            if (!Number.isFinite(declared) || declared < 0 || declared > limits.maxBodyBytes) {
              res.destroy();
              finish({
                kind: "error",
                failure: fail("RESPONSE_TOO_LARGE", false, startedAt, nowMs, {
                  httpStatus: statusCode,
                }),
              });
              return;
            }
          }

          // Stream body with strict running byte counter (independent of Content-Length).
          const chunks: Buffer[] = [];
          let totalBytes = 0;

          res.on("data", (chunk: Buffer | string) => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.byteLength;
            if (totalBytes > limits.maxBodyBytes) {
              res.destroy();
              destroyActive();
              finish({
                kind: "error",
                failure: fail("RESPONSE_TOO_LARGE", false, startedAt, nowMs, {
                  httpStatus: statusCode,
                }),
              });
              return;
            }
            chunks.push(buf);
          });

          res.on("end", () => {
            if (settled) return;
            const rawBody = Buffer.concat(chunks, totalBytes);
            const rawCharset = headerCharset ?? detectMetaCharset(rawBody) ?? "utf-8";
            const decoderCharset = SUPPORTED_CHARSETS.get(rawCharset);
            if (!decoderCharset) {
              finish({
                kind: "error",
                failure: fail("UNSUPPORTED_CHARSET", false, startedAt, nowMs, {
                  httpStatus: statusCode,
                }),
              });
              return;
            }
            let html: string;
            try {
              html = new TextDecoder(decoderCharset, { fatal: false }).decode(rawBody);
            } catch {
              finish({
                kind: "error",
                failure: fail("UNSUPPORTED_CHARSET", false, startedAt, nowMs, {
                  httpStatus: statusCode,
                }),
              });
              return;
            }
            finish({
              kind: "success",
              httpStatus: statusCode,
              contentType: mimeType,
              charset: rawCharset,
              bodyBytes: totalBytes,
              html,
            });
          });

          res.on("aborted", () => {
            if (settled) return;
            finish({
              kind: "error",
              failure: fail("CONNECTION_FAILED", true, startedAt, nowMs, {
                httpStatus: statusCode,
              }),
            });
          });

          res.on("error", () => {
            if (settled) return;
            finish({
              kind: "error",
              failure: fail("CONNECTION_FAILED", true, startedAt, nowMs, {
                httpStatus: statusCode,
              }),
            });
          });
        });

        req.on("socket", (socket: Socket) => {
          activeSocket = socket;
          const verifyPeer = () => {
            const peerIp = socket.remoteAddress;
            if (!peerIp) return;
            const peerNorm = normalizeIpForComparison(peerIp);
            const peerCheck = ipValidator(peerIp);
            if (!peerCheck.allowed || (peerNorm && peerNorm !== pinnedNormalized)) {
              socket.destroy();
              destroyActive();
              finish({
                kind: "error",
                failure: fail("DNS_VALIDATION_FAILED", false, startedAt, nowMs),
              });
            }
          };
          socket.once("connect", () => {
            if (connectTimer) {
              clearTimeout(connectTimer);
              connectTimer = undefined;
            }
            verifyPeer();
            if (!settled && !receivedResponseHeaders && !firstByteTimer) {
              firstByteTimer = setTimeout(() => {
                destroyActive();
                finish({ kind: "error", failure: fail("TIMEOUT", true, startedAt, nowMs) });
              }, firstByteBudget);
            }
          });
          if (isHttps) {
            (socket as TLSSocket).once("secureConnect", verifyPeer);
          }
        });

        req.on("error", (err) => {
          if (settled) return;
          const errCode = (err as { code?: string })?.code;
          if (errCode === "HPE_HEADER_OVERFLOW") {
            finish({
              kind: "error",
              failure: fail("RESPONSE_TOO_LARGE", false, startedAt, nowMs),
            });
            return;
          }
          if (isTlsError(err)) {
            finish({
              kind: "error",
              failure: fail("TLS_VALIDATION_FAILED", false, startedAt, nowMs),
            });
            return;
          }
          finish({
            kind: "error",
            failure: fail("CONNECTION_FAILED", true, startedAt, nowMs),
          });
        });

        req.end();
      } catch (err) {
        if (isTlsError(err)) {
          finish({
            kind: "error",
            failure: fail("TLS_VALIDATION_FAILED", false, startedAt, nowMs),
          });
          return;
        }
        finish({
          kind: "error",
          failure: fail("CONNECTION_FAILED", true, startedAt, nowMs),
        });
      }
    });

    if (hopResult.kind === "error") {
      return hopResult.failure;
    }

    if (hopResult.kind === "success") {
      return {
        ok: true,
        finalUrl: eligibility.fetchUrl,
        finalHost: eligibility.hostname,
        httpStatus: hopResult.httpStatus,
        contentType: hopResult.contentType,
        charset: hopResult.charset,
        bodyBytes: hopResult.bodyBytes,
        html: hopResult.html,
        redirectCount,
        durationMs: Math.max(0, Math.round(nowMs() - startedAt)),
        hadQueryParams: eligibility.hasQueryParams,
      };
    }

    // Handle redirect hop manually with strict count, resolution, and privacy checks.
    redirectCount += 1;
    if (redirectCount > limits.maxRedirects) {
      return fail("TOO_MANY_REDIRECTS", false, startedAt, nowMs, {
        httpStatus: hopResult.httpStatus,
      });
    }
    if (!hopResult.location || hopResult.location.trim().length === 0) {
      return fail("UNSAFE_REDIRECT", false, startedAt, nowMs, {
        httpStatus: hopResult.httpStatus,
      });
    }

    // Recheck RAW Location string before WHATWG URL normalization can strip forbidden chars!
    const rawLocation = hopResult.location.replace(/^ +| +$/g, "");
    if (hasForbiddenRawLocationChars(rawLocation)) {
      return fail("UNSAFE_REDIRECT", false, startedAt, nowMs, {
        httpStatus: hopResult.httpStatus,
      });
    }

    let resolvedLocation: string;
    let nextParsed: URL;
    try {
      nextParsed = new URL(rawLocation, eligibility.fetchUrl);
      if (nextParsed.protocol !== "http:" && nextParsed.protocol !== "https:") {
        return fail("UNSAFE_REDIRECT", false, startedAt, nowMs, {
          httpStatus: hopResult.httpStatus,
        });
      }
      if (nextParsed.username !== "" || nextParsed.password !== "") {
        return fail("UNSAFE_REDIRECT", false, startedAt, nowMs, {
          httpStatus: hopResult.httpStatus,
        });
      }
      resolvedLocation = nextParsed.toString();
    } catch {
      return fail("UNSAFE_REDIRECT", false, startedAt, nowMs, {
        httpStatus: hopResult.httpStatus,
      });
    }

    // Bind query consent strictly to the originally authorised origin + query string.
    // Crossing any other origin permanently revokes query consent for the remainder
    // of the redirect chain (cannot be restored by redirecting back later).
    const nextSearch = nextParsed.search;
    if (nextParsed.origin !== initialOrigin) {
      canCarryQueryConsent = false;
    }
    if (nextSearch.length > 0) {
      const sameOriginAndQuery =
        canCarryQueryConsent &&
        nextParsed.origin === initialOrigin &&
        nextSearch === initialQuerySearch;
      if (!sameOriginAndQuery) {
        return fail("UNSAFE_REDIRECT", false, startedAt, nowMs, {
          httpStatus: hopResult.httpStatus,
        });
      }
      queryConsent = true;
    } else {
      queryConsent = false;
    }
    currentUrl = resolvedLocation;

    // Apply process-local host pacing on redirect destination hops when configured.
    if (options.hostPacer) {
      try {
        await options.hostPacer.waitTurn(
          nextParsed.hostname.toLowerCase().replace(/\.$/, ""),
          options.signal,
          deadlineMs,
        );
      } catch {
        if (options.signal?.aborted) {
          return fail("EXTRACTION_CANCELLED", true, startedAt, nowMs, {
            httpStatus: hopResult.httpStatus,
          });
        }
        return fail("TIMEOUT", true, startedAt, nowMs, { httpStatus: hopResult.httpStatus });
      }
    }
  }
}
