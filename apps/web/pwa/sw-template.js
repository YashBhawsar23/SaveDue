/* SaveDue Stage 19.1 — Lightweight Static-Only Service Worker (build-generated) */
/* Security invariants:
 * - No external scripts, no importScripts, no eval, no third-party requests.
 * - Strict exact-path static allowlist generated at build time (zero wildcard caching).
 * - Build version hashes allowlisted asset contents, this worker template, and cache policy.
 * - Never caches `/`, `/index.html`, document navigations, `/api/*`, `/internal/*`,
 *   `/health`, `/ready`, `/docs/*`, `/openapi.json`, query-bearing asset URLs,
 *   non-GET requests, redirects, opaque responses, non-200 responses, or
 *   responses carrying `private` / `no-store` Cache-Control directives.
 * - Enforces entry, per-asset, and aggregate byte budgets across all write paths.
 * - Never deletes an already-existing cache on failed install.
 * - Never calls `skipWaiting()` unconditionally or `clients.claim()` automatically;
 *   early activation is strictly gated behind the explicit, protocol-versioned
 *   cross-client safety probe (`SAVEDUE_ACTIVATE_UPDATE`).
 * - Only deletes obsolete `savedue-static-*` caches owned by SaveDue on activate.
 */

const BUILD_VERSION = __SAVEDUE_BUILD_VERSION__;
const CACHE_PREFIX = __SAVEDUE_CACHE_PREFIX__;
const CACHE_NAME = CACHE_PREFIX + BUILD_VERSION;
const OFFLINE_URL = "/offline.html";
const OFFLINE_CSP = __SAVEDUE_OFFLINE_CSP__;
const UPDATE_PROTOCOL_VERSION = 1;
const UPDATE_PROBE_TIMEOUT_MS = 1500;
const MAX_CANCELLED_REQUESTS = 64;

const ALLOWED_PATHS = new Set(__SAVEDUE_ALLOWED_PATHS__);
const NETWORK_FIRST_PATHS = new Set(__SAVEDUE_NETWORK_FIRST_PATHS__);

const MAX_CACHE_ENTRIES = __SAVEDUE_MAX_CACHE_ENTRIES__;
const MAX_ASSET_BYTES = __SAVEDUE_MAX_ASSET_BYTES__;
const MAX_TOTAL_CACHE_BYTES = __SAVEDUE_MAX_TOTAL_CACHE_BYTES__;

const EXCLUDED_EXACT_PATHS = new Set([
  "/api",
  "/internal",
  "/health",
  "/ready",
  "/docs",
  "/openapi.json",
]);

// Serialize Cache Storage writes within the worker instance so concurrent
// runtime updates cannot bypass the aggregate cache byte or entry budgets.
let cacheWriteChain = Promise.resolve();

function serializeCacheWrite(task) {
  const next = cacheWriteChain.then(task, task);
  cacheWriteChain = next.catch(() => {});
  return next;
}

function isExcludedPath(pathname) {
  if (EXCLUDED_EXACT_PATHS.has(pathname)) return true;
  if (pathname.startsWith("/api/")) return true;
  if (pathname.startsWith("/internal/")) return true;
  if (pathname.startsWith("/docs/")) return true;
  return false;
}

function getExpectedContentTypePrefixes(pathname) {
  const lower = pathname.toLowerCase();
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) {
    return ["text/javascript", "application/javascript"];
  }
  if (lower.endsWith(".css")) return ["text/css"];
  if (lower.endsWith(".html")) return ["text/html"];
  if (lower.endsWith(".webmanifest") || lower.endsWith(".json")) {
    return ["application/manifest+json", "application/json"];
  }
  if (lower.endsWith(".png")) return ["image/png"];
  if (lower.endsWith(".svg")) return ["image/svg+xml"];
  if (lower.endsWith(".woff2")) return ["font/woff2"];
  if (lower.endsWith(".woff")) return ["font/woff"];
  return [];
}

function hasDisallowedCacheControl(headerValue) {
  if (!headerValue) return false;
  const lower = headerValue.toLowerCase();
  return lower.includes("private") || lower.includes("no-store");
}

function isCacheableStaticResponse(pathname, response) {
  if (!ALLOWED_PATHS.has(pathname)) return false;
  if (!response || response.status !== 200 || !response.ok) return false;
  if (response.type !== "basic") return false;
  if (response.redirected) return false;
  if (hasDisallowedCacheControl(response.headers.get("cache-control"))) return false;

  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  const allowedPrefixes = getExpectedContentTypePrefixes(pathname);
  if (allowedPrefixes.length === 0) return false;
  if (!allowedPrefixes.some((prefix) => contentType.startsWith(prefix))) return false;

  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > MAX_ASSET_BYTES) return false;
  }

  return true;
}

async function computeCacheUsage(cache, replacePathname) {
  const keys = await cache.keys();
  let entries = 0;
  let totalBytes = 0;

  for (const req of keys) {
    let keyPath;
    try {
      keyPath = new URL(req.url).pathname;
    } catch {
      keyPath = "";
    }
    if (keyPath === replacePathname) continue;
    entries += 1;
    const existing = await cache.match(req);
    if (existing) {
      const buf = await existing.clone().arrayBuffer();
      totalBytes += buf.byteLength;
    }
  }

  return { entries, totalBytes };
}

function boundedPut(cache, pathname, response, budgetState) {
  return serializeCacheWrite(async () => {
    if (!isCacheableStaticResponse(pathname, response)) return false;
    const buffer = await response.clone().arrayBuffer();
    const byteLength = buffer.byteLength;
    if (byteLength > MAX_ASSET_BYTES) return false;

    const usage = budgetState ?? (await computeCacheUsage(cache, pathname));
    if (usage.entries + 1 > MAX_CACHE_ENTRIES) return false;
    if (usage.totalBytes + byteLength > MAX_TOTAL_CACHE_BYTES) return false;

    await cache.put(pathname, response);
    if (budgetState) {
      budgetState.entries += 1;
      budgetState.totalBytes += byteLength;
    }
    return true;
  });
}

async function precacheAllowlist(cache) {
  const budgetState = { entries: 0, totalBytes: 0 };

  for (const pathname of ALLOWED_PATHS) {
    if (budgetState.entries >= MAX_CACHE_ENTRIES) break;
    const url = self.location.origin + pathname;
    const response = await fetch(url, {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      cache: "reload",
    });
    if (!isCacheableStaticResponse(pathname, response)) {
      throw new Error("SaveDue SW refused to precache unexpected response for " + pathname);
    }
    const stored = await boundedPut(cache, pathname, response, budgetState);
    if (!stored && pathname === OFFLINE_URL) {
      throw new Error("SaveDue SW failed to store required offline fallback.");
    }
    if (!stored) {
      throw new Error("SaveDue SW exceeded cache budget while precaching " + pathname);
    }
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      // Never delete or corrupt a cache already owned by an active or waiting worker.
      const cacheExisted = typeof caches.has === "function" ? await caches.has(CACHE_NAME) : false;
      const cache = await caches.open(CACHE_NAME);
      if (cacheExisted) {
        // Same-version reinstall/rollback: keep existing cache untouched if already complete.
        const existingOffline = await cache.match(OFFLINE_URL);
        if (existingOffline) {
          return;
        }
      }
      try {
        await precacheAllowlist(cache);
      } catch (err) {
        if (!cacheExisted) {
          await caches.delete(CACHE_NAME);
        }
        throw err;
      }
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      ),
  );
});

let activationInProgress = false;
const cancelledUpdateRequests = new Set();

function recordCancelledUpdateRequest(requestId) {
  if (typeof requestId !== "string" || requestId.length === 0) return;
  cancelledUpdateRequests.add(requestId);
  if (cancelledUpdateRequests.size > MAX_CANCELLED_REQUESTS) {
    const oldest = cancelledUpdateRequests.values().next().value;
    if (oldest !== undefined) cancelledUpdateRequests.delete(oldest);
  }
}

function probeControlledClient(client, requestId) {
  return new Promise((resolve) => {
    let settled = false;
    let channel = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      if (channel && channel.port1) {
        try {
          channel.port1.onmessage = null;
          channel.port1.close();
        } catch {
          // Ignore close errors on restricted environments.
        }
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({ clientId: client.id, safe: false, reason: "timeout" });
    }, UPDATE_PROBE_TIMEOUT_MS);

    try {
      channel = new MessageChannel();
      channel.port1.onmessage = (probeEvent) => {
        const reply = probeEvent.data;
        if (
          reply &&
          typeof reply === "object" &&
          reply.protocolVersion === UPDATE_PROTOCOL_VERSION &&
          reply.requestId === requestId &&
          reply.safe === true &&
          typeof reply.reservationId === "string" &&
          reply.reservationId.length > 0
        ) {
          finish({ clientId: client.id, safe: true, reason: "safe" });
          return;
        }
        finish({
          clientId: client.id,
          safe: false,
          reason:
            reply && typeof reply === "object" && typeof reply.reason === "string"
              ? reply.reason
              : "unsafe",
        });
      };
      client.postMessage(
        {
          type: "SAVEDUE_UPDATE_SAFETY_PROBE",
          protocolVersion: UPDATE_PROTOCOL_VERSION,
          targetVersion: BUILD_VERSION,
          requestId,
        },
        [channel.port2],
      );
    } catch {
      finish({ clientId: client.id, safe: false, reason: "probe_error" });
    }
  });
}

function releaseClientReservations(clientsList, requestId) {
  for (const client of clientsList) {
    try {
      client.postMessage({
        type: "SAVEDUE_RELEASE_UPDATE_RESERVATION",
        protocolVersion: UPDATE_PROTOCOL_VERSION,
        targetVersion: BUILD_VERSION,
        requestId,
      });
    } catch {
      // Best-effort release notification.
    }
  }
}

async function handleControlledActivationRequest(event) {
  const data = event.data;
  const replyPort = event.ports && event.ports[0];
  const reply = (payload) => {
    if (!replyPort) return;
    try {
      replyPort.postMessage(payload);
    } catch {
      // Ignore closed reply port.
    }
  };

  if (
    !data ||
    data.protocolVersion !== UPDATE_PROTOCOL_VERSION ||
    data.targetVersion !== BUILD_VERSION ||
    typeof data.requestId !== "string" ||
    data.requestId.length === 0 ||
    !replyPort
  ) {
    reply({
      ok: false,
      reason: "invalid_request",
      protocolVersion: UPDATE_PROTOCOL_VERSION,
      requestId: data && typeof data.requestId === "string" ? data.requestId : "",
    });
    return;
  }

  const requestId = data.requestId;
  if (activationInProgress) {
    reply({
      ok: false,
      reason: "already_activating",
      protocolVersion: UPDATE_PROTOCOL_VERSION,
      requestId,
    });
    return;
  }

  const senderId = event.source && typeof event.source.id === "string" ? event.source.id : null;
  if (!senderId || !self.clients || typeof self.clients.matchAll !== "function") {
    reply({
      ok: false,
      reason: "unsupported_clients",
      protocolVersion: UPDATE_PROTOCOL_VERSION,
      requestId,
    });
    return;
  }

  activationInProgress = true;
  cancelledUpdateRequests.delete(requestId);
  let siblingClients = [];

  try {
    // Inside a `waiting` service worker, existing tabs are controlled by the ACTIVE
    // worker (not yet by this waiting worker), so `includeUncontrolled: true` is
    // required by the W3C Service Worker spec to enumerate and probe every window tab.
    const initialClients = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    });
    if (!Array.isArray(initialClients) || initialClients.length === 0) {
      reply({
        ok: false,
        reason: "no_clients",
        protocolVersion: UPDATE_PROTOCOL_VERSION,
        requestId,
      });
      return;
    }

    const senderPresent = initialClients.some((c) => c.id === senderId);
    if (!senderPresent) {
      reply({
        ok: false,
        reason: "unknown_sender",
        protocolVersion: UPDATE_PROTOCOL_VERSION,
        requestId,
      });
      return;
    }

    siblingClients = initialClients.filter((c) => c.id !== senderId);
    const probeResults = await Promise.all(
      siblingClients.map((client) => probeControlledClient(client, requestId)),
    );

    const failed = probeResults.filter((r) => !r.safe);
    if (failed.length > 0) {
      releaseClientReservations(siblingClients, requestId);
      const anyUnresponsive = failed.some(
        (r) => r.reason === "timeout" || r.reason === "probe_error",
      );
      reply({
        ok: false,
        reason: anyUnresponsive ? "client_unresponsive" : "clients_blocked",
        protocolVersion: UPDATE_PROTOCOL_VERSION,
        requestId,
      });
      return;
    }

    if (cancelledUpdateRequests.has(requestId)) {
      releaseClientReservations(siblingClients, requestId);
      reply({
        ok: false,
        reason: "cancelled",
        protocolVersion: UPDATE_PROTOCOL_VERSION,
        requestId,
      });
      return;
    }

    const finalClients = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    });
    const allowedIds = new Set([senderId, ...probeResults.map((r) => r.clientId)]);
    const unexpectedClient = finalClients.some((c) => !allowedIds.has(c.id));
    if (unexpectedClient) {
      releaseClientReservations(siblingClients, requestId);
      reply({
        ok: false,
        reason: "clients_changed",
        protocolVersion: UPDATE_PROTOCOL_VERSION,
        requestId,
      });
      return;
    }

    if (cancelledUpdateRequests.has(requestId)) {
      releaseClientReservations(siblingClients, requestId);
      reply({
        ok: false,
        reason: "cancelled",
        protocolVersion: UPDATE_PROTOCOL_VERSION,
        requestId,
      });
      return;
    }

    reply({
      ok: true,
      protocolVersion: UPDATE_PROTOCOL_VERSION,
      requestId,
      version: BUILD_VERSION,
    });
    await self.skipWaiting();
  } catch {
    releaseClientReservations(siblingClients, requestId);
    reply({
      ok: false,
      reason: "activation_error",
      protocolVersion: UPDATE_PROTOCOL_VERSION,
      requestId,
    });
  } finally {
    activationInProgress = false;
    cancelledUpdateRequests.delete(requestId);
  }
}

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "GET_VERSION" && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: BUILD_VERSION, cacheName: CACHE_NAME });
    return;
  }
  if (data.type === "SAVEDUE_CANCEL_UPDATE_RESERVATION") {
    recordCancelledUpdateRequest(data.requestId);
    return;
  }
  if (data.type === "SAVEDUE_ACTIVATE_UPDATE") {
    event.waitUntil(handleControlledActivationRequest(event));
  }
});

async function handleNavigationRequest(request) {
  try {
    // Always fetch document navigations from network; never cache personalised HTML.
    return await fetch(request);
  } catch {
    // Only substitute the generic public offline page on genuine network failure.
    const cache = await caches.open(CACHE_NAME);
    const cachedOffline = await cache.match(OFFLINE_URL);
    if (!cachedOffline) {
      throw new Error("Network unavailable and offline fallback is not cached.");
    }
    const body = await cachedOffline.text();
    return new Response(body, {
      status: 503,
      statusText: "Service Unavailable",
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": OFFLINE_CSP,
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      },
    });
  }
}

async function handleNetworkFirstAsset(pathname) {
  const url = self.location.origin + pathname;
  try {
    const response = await fetch(url, {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      cache: "no-cache",
    });
    if (isCacheableStaticResponse(pathname, response)) {
      const cache = await caches.open(CACHE_NAME);
      await boundedPut(cache, pathname, response.clone(), null);
    }
    return response;
  } catch (err) {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(pathname);
    if (cached) return cached;
    throw err;
  }
}

async function handleCacheFirstAsset(pathname) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(pathname);
  if (cached) return cached;

  const url = self.location.origin + pathname;
  const response = await fetch(url, {
    method: "GET",
    credentials: "omit",
    redirect: "error",
  });
  if (isCacheableStaticResponse(pathname, response)) {
    await boundedPut(cache, pathname, response.clone(), null);
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Strictly same-origin only.
  if (url.origin !== self.location.origin) return;

  // Never intercept API, internal, health, ready, docs, or OpenAPI endpoints.
  if (isExcludedPath(url.pathname)) return;

  // Never intercept requests carrying Authorization headers.
  if (request.headers.has("authorization")) return;

  // Document navigations: network-only with offline.html fallback on network rejection.
  if (request.mode === "navigate") {
    event.respondWith(handleNavigationRequest(request));
    return;
  }

  // Never cache or match static assets with query strings.
  if (url.search !== "") return;

  // Strictly exact allowlisted public static paths only.
  if (!ALLOWED_PATHS.has(url.pathname)) return;

  if (NETWORK_FIRST_PATHS.has(url.pathname)) {
    event.respondWith(handleNetworkFirstAsset(url.pathname));
    return;
  }

  event.respondWith(handleCacheFirstAsset(url.pathname));
});
