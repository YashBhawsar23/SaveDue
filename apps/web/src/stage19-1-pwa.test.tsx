import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "./auth-context.js";
import { PwaInstallFooterButton, PwaInstallSettingsCard } from "./components/pwa/PwaInstallCard.js";
import { PwaUpdateBanner } from "./components/pwa/PwaUpdateBanner.js";
import { RouterProvider } from "./router.js";
import {
  __resetPwaPromptStateForTests,
  __setPwaReloadExecutorForTests,
  canRegisterServiceWorker,
  detectIosSafari,
  detectStandaloneMode,
  initPwaInstallListeners,
  initPwaUpdateCoordinator,
  registerServiceWorker,
  type BeforeInstallPromptEvent,
} from "./lib/pwa.js";
import {
  __resetUpdateSafetyForTests,
  beginActiveOperation,
  getLocalUpdateSafety,
  isUpdateReservationActive,
  matchesDiscardConfirmationSnapshot,
  releaseLocalUpdateReservation,
  reserveLocalUpdateActivation,
  setActiveOperation,
  setUnsavedWork,
} from "./lib/pwa-update-safety.js";
import { collectServiceWorkerManifest, emitServiceWorker } from "../pwa/build-sw.mjs";

const WEB_ROOT = path.resolve(import.meta.dirname, "..");
const PUBLIC_DIR = path.join(WEB_ROOT, "public");
const tempDirs: string[] = [];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  __resetPwaPromptStateForTests();
  __resetUpdateSafetyForTests();
  window.localStorage.clear();
  window.sessionStorage.clear();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createFakeWebDist() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-pwa-dist-"));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.mkdirSync(path.join(dir, "icons"), { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><html></html>", "utf8");
  fs.writeFileSync(path.join(dir, "manifest.webmanifest"), '{"name":"SaveDue"}', "utf8");
  fs.writeFileSync(path.join(dir, "offline.html"), "<!doctype html><h1>Offline</h1>", "utf8");
  fs.writeFileSync(path.join(dir, "offline.css"), "body{}", "utf8");
  fs.writeFileSync(path.join(dir, "assets", "index-abc123.js"), "console.log(1);", "utf8");
  fs.writeFileSync(path.join(dir, "assets", "index-abc123.css"), "body{}", "utf8");
  fs.writeFileSync(path.join(dir, "assets", "index-abc123.js.map"), "{}", "utf8");
  fs.writeFileSync(path.join(dir, "icons", "icon-192.png"), Buffer.from([137, 80, 78, 71]));
  return dir;
}

describe("Stage 19.1 — Web app manifest & branded icons", () => {
  it("contains valid required manifest fields, icons, shortcuts, and zero share_target or account tokens", () => {
    const manifestPath = path.join(PUBLIC_DIR, "manifest.webmanifest");
    const raw = fs.readFileSync(manifestPath, "utf8");
    const manifest = JSON.parse(raw) as Record<string, unknown>;

    expect(manifest.id).toBe("/");
    expect(manifest.name).toBe("SaveDue");
    expect(manifest.short_name).toBe("SaveDue");
    expect(manifest.lang).toBe("en");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.background_color).toBe("#fdf5e9");
    expect(manifest.theme_color).toBe("#fdf5e9");
    expect(String(manifest.description)).toMatch(/SaveDue/);
    expect(manifest).not.toHaveProperty("share_target");

    const icons = manifest.icons as Array<{ src: string; sizes: string; purpose: string }>;
    expect(icons.some((i) => i.sizes === "192x192" && i.purpose === "any")).toBe(true);
    expect(icons.some((i) => i.sizes === "512x512" && i.purpose === "any")).toBe(true);
    expect(icons.some((i) => i.sizes === "512x512" && i.purpose === "maskable")).toBe(true);
    for (const icon of icons) {
      expect(fs.existsSync(path.join(PUBLIC_DIR, icon.src.slice(1))), icon.src).toBe(true);
    }
    expect(fs.existsSync(path.join(PUBLIC_DIR, "icons", "apple-touch-icon.png"))).toBe(true);

    const shortcuts = manifest.shortcuts as Array<{
      name: string;
      url: string;
      icons?: Array<{ src: string }>;
    }>;
    expect(shortcuts.map((s) => s.url)).toEqual([
      "/app/resources/new",
      "/app",
      "/app/dashboard",
      "/app/reminders",
    ]);
    for (const sc of shortcuts) {
      expect(sc.url).not.toContain("?");
      for (const icon of sc.icons ?? []) {
        expect(fs.existsSync(path.join(PUBLIC_DIR, icon.src.slice(1))), icon.src).toBe(true);
      }
    }
  });

  it("keeps offline.html strictly CSP-safe (no inline script/style) and brand-aligned", () => {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, "offline.html"), "utf8");
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).toContain('href="/offline.css"');
    expect(html).toContain("You're offline.");
    expect(html).toContain("Try again");
    expect(fs.existsSync(path.join(PUBLIC_DIR, "offline.css"))).toBe(true);
  });
});

describe("Stage 19.1 — Service worker builder & strict runtime cache policy", () => {
  it("generates deterministic build-versioned allowlist excluding index.html, root, and source maps", () => {
    const dist = createFakeWebDist();
    const first = collectServiceWorkerManifest(dist);
    const second = collectServiceWorkerManifest(dist);
    expect(first.buildVersion).toMatch(/^[0-9a-f]{16}$/);
    expect(second.buildVersion).toBe(first.buildVersion);
    expect(first.allowedPaths).toContain("/assets/index-abc123.js");
    expect(first.allowedPaths).toContain("/assets/index-abc123.css");
    expect(first.allowedPaths).toContain("/icons/icon-192.png");
    expect(first.allowedPaths).toContain("/manifest.webmanifest");
    expect(first.allowedPaths).toContain("/offline.html");
    expect(first.allowedPaths).toContain("/offline.css");
    expect(first.allowedPaths).not.toContain("/index.html");
    expect(first.allowedPaths).not.toContain("/");
    expect(first.allowedPaths).not.toContain("/assets/index-abc123.js.map");

    const emitted = emitServiceWorker(dist);
    const swText = fs.readFileSync(emitted.outPath, "utf8");
    const swCodeOnly = swText.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(swText).not.toContain("__SAVEDUE_");
    expect(swCodeOnly).not.toContain("clients.claim");
    expect(swCodeOnly).not.toContain("importScripts");
    expect(swCodeOnly).not.toContain("eval(");
    // skipWaiting must occur EXACTLY once, strictly inside the explicit activation protocol handler.
    const skipMatches = swCodeOnly.match(/skipWaiting\(/g) ?? [];
    expect(skipMatches).toHaveLength(1);
    expect(swCodeOnly).toContain("SAVEDUE_ACTIVATE_UPDATE");
    expect(swCodeOnly).toContain("SAVEDUE_UPDATE_SAFETY_PROBE");

    // Mutating an asset changes the deterministic build version.
    fs.writeFileSync(path.join(dist, "assets", "index-abc123.js"), "console.log(2);", "utf8");
    const assetChanged = collectServiceWorkerManifest(dist);
    expect(assetChanged.buildVersion).not.toBe(first.buildVersion);

    // Worker-only template change with identical assets MUST produce a distinct BUILD_VERSION.
    const tpl1 = path.join(dist, "sw-template-1.js");
    const tpl2 = path.join(dist, "sw-template-2.js");
    const baseTemplate = fs.readFileSync(path.join(WEB_ROOT, "pwa", "sw-template.js"), "utf8");
    fs.writeFileSync(tpl1, baseTemplate, "utf8");
    fs.writeFileSync(tpl2, `${baseTemplate}\n// worker-only revision\n`, "utf8");
    const w1 = emitServiceWorker(dist, tpl1);
    const w2 = emitServiceWorker(dist, tpl2);
    expect(w1.buildVersion).not.toBe(w2.buildVersion);
    // Identical inputs remain strictly deterministic.
    expect(emitServiceWorker(dist, tpl2).buildVersion).toBe(w2.buildVersion);
  });

  it("enforces request bypass, response rejection, offline fallback, and cache cleanup in an isolated SW sandbox", async () => {
    const dist = createFakeWebDist();
    const emitted = emitServiceWorker(dist);
    const swSource = fs.readFileSync(emitted.outPath, "utf8");

    const store = new Map<string, Map<string, Response>>();
    store.set("unrelated-origin-cache", new Map([["/keep", new Response("keep")]]));
    store.set("savedue-static-0000000000000000", new Map([["/old", new Response("old")]]));

    const makeCache = (name: string) => {
      if (!store.has(name)) store.set(name, new Map());
      const map = store.get(name)!;
      return {
        put: async (key: string, value: Response) => {
          map.set(key, value);
        },
        match: async (key: string | Request) => {
          const pathname = typeof key === "string" ? key : new URL(key.url).pathname;
          const hit = map.get(pathname);
          return hit ? hit.clone() : undefined;
        },
        keys: async () => Array.from(map.keys()).map((k) => new Request(`https://app.test${k}`)),
      };
    };

    const cachesMock = {
      open: async (name: string) => makeCache(name),
      has: async (name: string) => store.has(name),
      keys: async () => Array.from(store.keys()),
      delete: async (name: string) => store.delete(name),
    };

    const listeners = new Map<string, (event: unknown) => void>();
    const asBasic = (res: Response) => {
      Object.defineProperty(res, "type", { value: "basic" });
      return res;
    };
    let fetchHandler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = async (
      input,
    ) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      if (url.pathname.endsWith(".js")) {
        return asBasic(
          new Response("console.log(1);", {
            status: 200,
            headers: { "content-type": "text/javascript; charset=utf-8" },
          }),
        );
      }
      if (url.pathname.endsWith(".css")) {
        return asBasic(
          new Response("body{}", {
            status: 200,
            headers: { "content-type": "text/css; charset=utf-8" },
          }),
        );
      }
      if (url.pathname.endsWith(".html")) {
        return asBasic(
          new Response("<!doctype html><h1>Offline</h1>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
        );
      }
      if (url.pathname.endsWith(".webmanifest")) {
        return asBasic(
          new Response('{"name":"SaveDue"}', {
            status: 200,
            headers: { "content-type": "application/manifest+json; charset=utf-8" },
          }),
        );
      }
      if (url.pathname.endsWith(".png")) {
        return asBasic(
          new Response(new Uint8Array([137, 80, 78, 71]), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
        );
      }
      return asBasic(new Response("not found", { status: 404 }));
    };

    const sandbox = {
      self: {
        location: { origin: "https://app.test" },
        addEventListener: (type: string, cb: (event: unknown) => void) => {
          listeners.set(type, cb);
        },
        skipWaiting: () => {
          throw new Error("skipWaiting must never be called automatically");
        },
      },
      caches: cachesMock,
      fetch: (input: RequestInfo | URL, init?: RequestInit) => fetchHandler(input, init),
      URL,
      Request,
      Response,
      Headers,
      Set,
      Number,
      Promise,
      Error,
    };

    vm.runInNewContext(swSource, sandbox);

    // 1. Install caches exact allowlist into versioned SaveDue cache.
    let waitPromise: Promise<unknown> | undefined;
    listeners.get("install")!({
      waitUntil: (p: Promise<unknown>) => {
        waitPromise = p;
      },
    });
    await waitPromise;
    const expectedCacheName = `savedue-static-${emitted.buildVersion}`;
    expect(store.has(expectedCacheName)).toBe(true);
    expect(store.get(expectedCacheName)!.has("/offline.html")).toBe(true);
    expect(store.get(expectedCacheName)!.has("/index.html")).toBe(false);

    // 2. Activate deletes obsolete savedue-static-* cache only, preserves unrelated cache.
    listeners.get("activate")!({
      waitUntil: (p: Promise<unknown>) => {
        waitPromise = p;
      },
    });
    await waitPromise;
    expect(store.has("savedue-static-0000000000000000")).toBe(false);
    expect(store.has("unrelated-origin-cache")).toBe(true);
    expect(store.has(expectedCacheName)).toBe(true);

    // 3. Excluded paths, mutations, query strings, Authorization, and cross-origin MUST bypass SW.
    const dispatchFetch = (request: Request) => {
      let responded: Promise<Response> | null = null;
      listeners.get("fetch")!({
        request,
        respondWith: (p: Promise<Response>) => {
          responded = p;
        },
      });
      return responded;
    };

    expect(dispatchFetch(new Request("https://app.test/api/resources"))).toBeNull();
    expect(dispatchFetch(new Request("https://app.test/internal/worker/dispatch"))).toBeNull();
    expect(dispatchFetch(new Request("https://app.test/health"))).toBeNull();
    expect(dispatchFetch(new Request("https://app.test/ready"))).toBeNull();
    expect(dispatchFetch(new Request("https://app.test/docs"))).toBeNull();
    expect(dispatchFetch(new Request("https://app.test/openapi.json"))).toBeNull();
    expect(
      dispatchFetch(new Request("https://app.test/assets/index-abc123.js?token=secret")),
    ).toBeNull();
    expect(
      dispatchFetch(
        new Request("https://app.test/assets/index-abc123.js", {
          headers: { authorization: "Bearer secret" },
        }),
      ),
    ).toBeNull();
    expect(
      dispatchFetch(new Request("https://app.test/api/resources", { method: "POST" })),
    ).toBeNull();
    expect(dispatchFetch(new Request("https://evil.test/assets/index-abc123.js"))).toBeNull();

    // 4. Navigation HTTP 401/500 passes through untouched; network rejection returns offline.html (503).
    const makeNavRequest = (url: string) =>
      ({
        method: "GET",
        url,
        mode: "navigate",
        headers: new Headers(),
      }) as unknown as Request;

    fetchHandler = async () => new Response("Unauthorized", { status: 401 });
    const nav401 = await dispatchFetch(makeNavRequest("https://app.test/app"))!;
    expect(nav401.status).toBe(401);

    fetchHandler = async () => {
      throw new TypeError("Failed to fetch");
    };
    const navOffline = await dispatchFetch(makeNavRequest("https://app.test/app"))!;
    expect(navOffline.status).toBe(503);
    expect(navOffline.headers.get("cache-control")).toBe("no-store");
    expect(navOffline.headers.get("x-content-type-options")).toBe("nosniff");
    expect(navOffline.headers.get("referrer-policy")).toBe("no-referrer");
    const offlineCsp = navOffline.headers.get("content-security-policy") ?? "";
    expect(offlineCsp).toContain("default-src 'self'");
    expect(offlineCsp).toContain("script-src 'self'");
    expect(offlineCsp).toContain("style-src 'self'");
    expect(offlineCsp).toContain("frame-ancestors 'none'");
    expect(offlineCsp).not.toContain("unsafe-inline");
    expect(offlineCsp).not.toContain("unsafe-eval");
    expect(await navOffline.text()).toContain("Offline");

    // 5. Rejects caching responses marked `private` or `no-store`.
    fetchHandler = async () =>
      asBasic(
        new Response('{"name":"Secret"}', {
          status: 200,
          headers: {
            "content-type": "application/manifest+json; charset=utf-8",
            "cache-control": "private, no-store",
          },
        }),
      );
    const manifestRes = await dispatchFetch(new Request("https://app.test/manifest.webmanifest"))!;
    expect(await manifestRes.text()).toContain("Secret");
    const cachedManifest = await store
      .get(expectedCacheName)!
      .get("/manifest.webmanifest")!
      .clone()
      .text();
    expect(cachedManifest).toBe('{"name":"SaveDue"}');

    // 6. Runtime cache writes enforce the aggregate 10 MiB budget per version.
    const existingCache = store.get(expectedCacheName)!;
    // Seed 9.5 MiB into the active cache; a 1 MiB runtime update must NOT be cached.
    existingCache.set(
      "/assets/filler-1.js",
      asBasic(
        new Response(new Uint8Array(9.5 * 1024 * 1024), {
          status: 200,
          headers: { "content-type": "text/javascript; charset=utf-8" },
        }),
      ),
    );
    const bigManifest = JSON.stringify({ name: "Oversized", pad: "x".repeat(1024 * 1024) });
    fetchHandler = async () =>
      asBasic(
        new Response(bigManifest, {
          status: 200,
          headers: { "content-type": "application/manifest+json; charset=utf-8" },
        }),
      );
    const overBudgetRes = await dispatchFetch(
      new Request("https://app.test/manifest.webmanifest"),
    )!;
    expect(await overBudgetRes.text()).toBe(bigManifest);
    // Cache retains previous smaller manifest instead of exceeding 10 MiB aggregate budget.
    expect(await existingCache.get("/manifest.webmanifest")!.clone().text()).toBe(
      '{"name":"SaveDue"}',
    );
  });

  it("never deletes an existing active/waiting cache on failed reinstall and cleans up only new partial caches", async () => {
    const dist = createFakeWebDist();
    const emitted = emitServiceWorker(dist);
    const swSource = fs.readFileSync(emitted.outPath, "utf8");
    const cacheName = `savedue-static-${emitted.buildVersion}`;

    const runInstall = async (
      store: Map<string, Map<string, Response>>,
      fetchImpl: (input: RequestInfo | URL) => Promise<Response>,
    ) => {
      const makeCache = (name: string) => {
        if (!store.has(name)) store.set(name, new Map());
        const map = store.get(name)!;
        return {
          put: async (key: string, value: Response) => {
            map.set(key, value);
          },
          match: async (key: string) => map.get(key),
          keys: async () => Array.from(map.keys()).map((k) => new Request(`https://app.test${k}`)),
        };
      };
      const listeners = new Map<string, (event: unknown) => void>();
      vm.runInNewContext(swSource, {
        self: {
          location: { origin: "https://app.test" },
          addEventListener: (type: string, cb: (event: unknown) => void) => listeners.set(type, cb),
        },
        caches: {
          open: async (name: string) => makeCache(name),
          has: async (name: string) => store.has(name),
          keys: async () => Array.from(store.keys()),
          delete: async (name: string) => store.delete(name),
        },
        fetch: fetchImpl,
        URL,
        Request,
        Response,
        Headers,
        Set,
        Number,
        Promise,
        Error,
      });
      let waitPromise: Promise<unknown> | undefined;
      listeners.get("install")!({
        waitUntil: (p: Promise<unknown>) => {
          waitPromise = p;
        },
      });
      await waitPromise;
    };

    // Case A: Brand-new version fails mid-install -> partial cache deleted; unrelated cache kept.
    const storeA = new Map<string, Map<string, Response>>();
    storeA.set("savedue-static-prev", new Map([["/offline.html", new Response("prev")]]));
    await expect(
      runInstall(storeA, async () => new Response("boom", { status: 500 })),
    ).rejects.toThrow();
    expect(storeA.has(cacheName)).toBe(false);
    expect(storeA.has("savedue-static-prev")).toBe(true);

    // Case B: Existing cache already present without offline.html and reinstall fails -> NOT deleted.
    const storeB = new Map<string, Map<string, Response>>();
    storeB.set(cacheName, new Map([["/assets/index-abc123.js", new Response("keep-me")]]));
    await expect(
      runInstall(storeB, async () => new Response("boom", { status: 500 })),
    ).rejects.toThrow();
    expect(storeB.has(cacheName)).toBe(true);
    expect(storeB.get(cacheName)!.has("/assets/index-abc123.js")).toBe(true);
  });
});

describe("Stage 19.1 — PWA registration, install prompt, iOS guidance, and update banner", () => {
  it("gates service worker registration strictly to prod, secure context, and supported browsers", async () => {
    expect(
      canRegisterServiceWorker({
        isProd: false,
        hasWindow: true,
        isSecureContext: true,
        hasServiceWorker: true,
      }),
    ).toBe(false);
    expect(
      canRegisterServiceWorker({
        isProd: true,
        hasWindow: true,
        isSecureContext: false,
        hasServiceWorker: true,
      }),
    ).toBe(false);
    expect(
      canRegisterServiceWorker({
        isProd: true,
        hasWindow: true,
        isSecureContext: true,
        hasServiceWorker: false,
      }),
    ).toBe(false);
    expect(
      canRegisterServiceWorker({
        isProd: true,
        hasWindow: true,
        isSecureContext: true,
        hasServiceWorker: true,
      }),
    ).toBe(true);

    // Default test env is non-prod, so registerServiceWorker safely returns null.
    await expect(registerServiceWorker()).resolves.toBeNull();
  });

  it("detects standalone mode and iOS Safari accurately", () => {
    expect(
      detectStandaloneMode({
        matchMedia: () => ({ matches: true }) as MediaQueryList,
        navigator: {} as Navigator,
      }),
    ).toBe(true);
    expect(
      detectStandaloneMode({
        matchMedia: () => ({ matches: false }) as MediaQueryList,
        navigator: { standalone: true } as unknown as Navigator,
      }),
    ).toBe(true);
    expect(
      detectIosSafari({
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        platform: "iPhone",
        maxTouchPoints: 5,
      }),
    ).toBe(true);
    expect(
      detectIosSafari({
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1",
        platform: "iPhone",
        maxTouchPoints: 5,
      }),
    ).toBe(false);
  });

  it("handles native install availability, dismissal, acceptance, appinstalled, and zero persistent storage", async () => {
    render(
      <>
        <PwaInstallFooterButton />
        <PwaInstallSettingsCard />
      </>,
    );

    // Unsupported by default: no fake Install SaveDue button.
    expect(screen.queryByRole("button", { name: "Install SaveDue" })).not.toBeInTheDocument();
    expect(screen.getByText(/works right in your browser/i)).toBeInTheDocument();

    // Native prompt fires -> buttons appear -> user dismisses.
    const dismissPrompt = vi.fn().mockResolvedValue(undefined);
    const ev1 = new Event("beforeinstallprompt") as BeforeInstallPromptEvent;
    Object.assign(ev1, {
      prompt: dismissPrompt,
      userChoice: Promise.resolve({ outcome: "dismissed", platform: "web" }),
    });
    act(() => {
      window.dispatchEvent(ev1);
    });
    const buttons = screen.getAllByRole("button", { name: "Install SaveDue" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]!);
    await waitFor(() => {
      expect(dismissPrompt).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/prompt dismissed/i)).toBeInTheDocument();
    });
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    // Prompt fires again -> user accepts -> appinstalled confirms installation.
    const acceptPrompt = vi.fn().mockResolvedValue(undefined);
    const ev2 = new Event("beforeinstallprompt") as BeforeInstallPromptEvent;
    Object.assign(ev2, {
      prompt: acceptPrompt,
      userChoice: Promise.resolve({ outcome: "accepted", platform: "web" }),
    });
    act(() => {
      window.dispatchEvent(ev2);
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Install SaveDue" })[1]!);
    await waitFor(() => {
      expect(acceptPrompt).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Installation accepted/i)).toBeInTheDocument();
    });
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    expect(screen.getByText("Installed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Install SaveDue" })).not.toBeInTheDocument();
  });

  it("captures beforeinstallprompt at app level before install UI mounts, stays StrictMode-safe, and prevents duplicate prompts", async () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    initPwaInstallListeners();
    initPwaInstallListeners();
    initPwaInstallListeners();
    const bipAdds = addSpy.mock.calls.filter(([type]) => type === "beforeinstallprompt").length;
    expect(bipAdds).toBe(1);

    const promptFn = vi
      .fn()
      .mockImplementation(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
    const ev = new Event("beforeinstallprompt") as BeforeInstallPromptEvent;
    Object.assign(ev, {
      prompt: promptFn,
      userChoice: Promise.resolve({ outcome: "accepted", platform: "web" }),
    });
    // Dispatched before ANY install UI component mounts (e.g. while on /app/dashboard or /sign-in).
    window.dispatchEvent(ev);

    render(<PwaInstallSettingsCard />);
    const btn = screen.getByRole("button", { name: "Install SaveDue" });
    expect(btn).toBeVisible();
    // Rapid double click triggers native prompt at most once.
    fireEvent.click(btn);
    fireEvent.click(btn);
    await waitFor(() => {
      expect(promptFn).toHaveBeenCalledTimes(1);
    });
  });

  it("shows concise manual instructions for iOS Safari without a fake native install button", () => {
    const origUa = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    });
    try {
      render(<PwaInstallSettingsCard />);
      expect(screen.queryByRole("button", { name: "Install SaveDue" })).not.toBeInTheDocument();
      expect(screen.getByText(/Tap the Share button in Safari/i)).toBeInTheDocument();
      expect(screen.getByText(/Add to Home Screen/i)).toBeInTheDocument();
    } finally {
      if (origUa) Object.defineProperty(navigator, "userAgent", origUa);
    }
  });

  it("displays calm update banner when waiting worker exists and allows dismissing without reloading", async () => {
    const origSw = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: { state: "activated" },
        getRegistration: async () => ({
          waiting: { state: "installed" },
          installing: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
      },
    });
    try {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(
          JSON.stringify({
            user: {
              id: "u1",
              name: "Alice",
              email: "alice@example.com",
              emailVerified: true,
              image: null,
              createdAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
            session: { id: "s1", expiresAt: "2027-01-01T00:00:00.000Z" },
            preferences: { timezone: "UTC" },
            isOwner: false,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      window.history.replaceState(null, "", "/app/dashboard");
      setUnsavedWork("quick-save", true);
      render(
        <RouterProvider>
          <AuthProvider>
            <PwaUpdateBanner />
          </AuthProvider>
        </RouterProvider>,
      );
      const banner = await screen.findByRole("status");
      expect(banner).toHaveTextContent(
        "A new version of SaveDue is available. Save any unfinished work before updating.",
      );
      expect(screen.getByRole("button", { name: "Update now" })).toBeVisible();
      expect(screen.getByRole("button", { name: "Later" })).toBeVisible();

      // Clicking Update now while dirty requires explicit discard confirmation.
      fireEvent.click(screen.getByRole("button", { name: "Update now" }));
      expect(
        await screen.findByRole("heading", { name: "Discard unsaved work and update?" }),
      ).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.getByRole("status")).toBeVisible();

      // Clicking Later dismisses the banner without reloading or clearing unsaved work.
      fireEvent.click(screen.getByRole("button", { name: "Later" }));
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      expect(getLocalUpdateSafety().dirty).toBe(true);
    } finally {
      if (origSw) {
        Object.defineProperty(navigator, "serviceWorker", origSw);
      } else {
        delete (navigator as unknown as Record<string, unknown>).serviceWorker;
      }
    }
  });

  it("never shows the update banner on the public homepage or unauthenticated auth pages", async () => {
    const origSw = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: { state: "activated" },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        getRegistration: async () => ({
          waiting: { state: "installed" },
          installing: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
      },
    });
    try {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
      for (const route of ["/", "/sign-in", "/register", "/forgot-password"]) {
        window.history.replaceState(null, "", route);
        setUnsavedWork("auth-signin", route !== "/");
        render(
          <RouterProvider>
            <AuthProvider>
              <PwaUpdateBanner />
            </AuthProvider>
          </RouterProvider>,
        );
        await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
        cleanup();
      }
    } finally {
      if (origSw) {
        Object.defineProperty(navigator, "serviceWorker", origSw);
      } else {
        delete (navigator as unknown as Record<string, unknown>).serviceWorker;
      }
    }
  });

  it("blocks Update now during active submissions and prevents repeated reloads for the same build version", async () => {
    const origSw = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    const reloadSpy = vi.fn();
    let controllerChangeCb: (() => void) | null = null;
    const swMock = {
      controller: { state: "activated" },
      addEventListener: (type: string, cb: () => void) => {
        if (type === "controllerchange") controllerChangeCb = cb;
      },
      removeEventListener: vi.fn(),
      getRegistration: async () => ({
        waiting: { state: "installed" },
        installing: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: swMock,
    });
    __setPwaReloadExecutorForTests(reloadSpy);
    try {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(
          JSON.stringify({
            user: {
              id: "u1",
              name: "Alice",
              email: "alice@example.com",
              emailVerified: true,
              image: null,
              createdAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
            session: { id: "s1", expiresAt: "2027-01-01T00:00:00.000Z" },
            preferences: { timezone: "UTC" },
            isOwner: false,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      window.history.replaceState(null, "", "/app/dashboard");
      setActiveOperation("quick-save-submit", true);
      initPwaUpdateCoordinator();
      render(
        <RouterProvider>
          <AuthProvider>
            <PwaUpdateBanner />
          </AuthProvider>
        </RouterProvider>,
      );

      expect(await screen.findByRole("status")).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Update now" }));
      expect(
        await screen.findByText("Please wait for the current action to finish before updating."),
      ).toBeVisible();

      // controllerchange MUST NOT reload while an operation is in progress.
      controllerChangeCb?.();
      expect(reloadSpy).not.toHaveBeenCalled();

      // Once safe, controllerchange reloads strictly once per document lifecycle.
      setActiveOperation("quick-save-submit", false);
      controllerChangeCb?.();
      controllerChangeCb?.();
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    } finally {
      if (origSw) {
        Object.defineProperty(navigator, "serviceWorker", origSw);
      } else {
        delete (navigator as unknown as Record<string, unknown>).serviceWorker;
      }
    }
  });

  it("enforces two-phase cross-client safety census, sibling-generated cancellation, and concurrent activation fencing inside SW", async () => {
    const dist = createFakeWebDist();
    const emitted = emitServiceWorker(dist);
    const swSource = fs.readFileSync(emitted.outPath, "utf8");

    const runProtocolScenario = async (scenario: {
      siblingBehavior:
        | "safe"
        | "dirty"
        | "timeout"
        | "add_client_mid_probe"
        | "dirty_before_commit"
        | "add_client_before_commit";
      wrongTargetVersion?: boolean;
      cancelMidProbe?: boolean;
      cancelWithWrongVersion?: boolean;
    }) => {
      let skipWaitingCalls = 0;
      const listeners = new Map<string, (event: unknown) => void>();
      const released: Array<{ id: string; requestId: string; targetVersion: string }> = [];
      let matchAllCalls = 0;
      let cancelTrigger: (() => void) | null = null;
      let commitCalls = 0;

      const makeClient = (id: string, isSender = false) => ({
        id,
        postMessage: (msg: Record<string, unknown>, ports?: MessagePort[]) => {
          if (msg.type === "SAVEDUE_RELEASE_UPDATE_RESERVATION") {
            released.push({
              id,
              requestId: String(msg.requestId),
              targetVersion: String(msg.targetVersion),
            });
            return;
          }
          if (msg.type === "SAVEDUE_UPDATE_SAFETY_PROBE" && ports?.[0]) {
            if (!isSender && scenario.cancelMidProbe && cancelTrigger) {
              cancelTrigger();
            }
            if (!isSender && scenario.siblingBehavior === "timeout") return;
            const reply =
              !isSender && scenario.siblingBehavior === "dirty"
                ? {
                    protocolVersion: 2,
                    targetVersion: msg.targetVersion,
                    requestId: msg.requestId,
                    safe: false,
                    reason: "dirty",
                  }
                : {
                    protocolVersion: 2,
                    targetVersion: msg.targetVersion,
                    requestId: msg.requestId,
                    safe: true,
                  };
            ports[0].postMessage(reply);
            return;
          }
          if (msg.type === "SAVEDUE_UPDATE_COMMIT_CHECK" && ports?.[0]) {
            commitCalls += 1;
            const reply =
              !isSender && scenario.siblingBehavior === "dirty_before_commit"
                ? {
                    protocolVersion: 2,
                    targetVersion: msg.targetVersion,
                    requestId: msg.requestId,
                    commit: false,
                    reason: "dirty",
                  }
                : {
                    protocolVersion: 2,
                    targetVersion: msg.targetVersion,
                    requestId: msg.requestId,
                    commit: true,
                  };
            ports[0].postMessage(reply);
          }
        },
      });

      const sender = makeClient("tab-sender", true);
      const sibling = makeClient("tab-sibling", false);

      vm.runInNewContext(swSource, {
        self: {
          location: { origin: "https://app.test" },
          addEventListener: (type: string, cb: (event: unknown) => void) => listeners.set(type, cb),
          skipWaiting: async () => {
            skipWaitingCalls += 1;
          },
          clients: {
            matchAll: async (opts?: { type?: string; includeUncontrolled?: boolean }) => {
              // Waiting service workers MUST pass includeUncontrolled: true per the W3C SW spec.
              expect(opts).toEqual({ type: "window", includeUncontrolled: true });
              matchAllCalls += 1;
              if (scenario.siblingBehavior === "add_client_mid_probe" && matchAllCalls === 2) {
                return [sender, sibling, makeClient("tab-new")];
              }
              if (scenario.siblingBehavior === "add_client_before_commit" && matchAllCalls >= 3) {
                return [sender, sibling, makeClient("tab-late")];
              }
              return [sender, sibling];
            },
          },
        },
        caches: {},
        MessageChannel,
        setTimeout,
        clearTimeout,
        URL,
        Request,
        Response,
        Headers,
        Set,
        Number,
        Promise,
        Error,
      });

      const requestId = "req-test-1";
      cancelTrigger = () => {
        listeners.get("message")!({
          data: {
            type: "SAVEDUE_CANCEL_UPDATE_RESERVATION",
            protocolVersion: 2,
            targetVersion: scenario.cancelWithWrongVersion
              ? "ffffffffffffffff"
              : emitted.buildVersion,
            requestId,
          },
        });
      };

      const ch = new MessageChannel();
      const replyPromise = new Promise<Record<string, unknown>>((resolve) => {
        ch.port1.onmessage = (e) => resolve(e.data as Record<string, unknown>);
      });
      let waitPromise: Promise<unknown> | undefined;
      listeners.get("message")!({
        source: sender,
        data: {
          type: "SAVEDUE_ACTIVATE_UPDATE",
          protocolVersion: 2,
          targetVersion: scenario.wrongTargetVersion ? "deadbeefdeadbeef" : emitted.buildVersion,
          requestId,
        },
        ports: [ch.port2],
        waitUntil: (p: Promise<unknown>) => {
          waitPromise = p;
        },
      });
      await waitPromise;
      const reply = await replyPromise;
      ch.port1.close();
      return { reply, skipWaitingCalls, released, commitCalls };
    };

    const safeRes = await runProtocolScenario({ siblingBehavior: "safe" });
    expect(safeRes.reply.ok).toBe(true);
    expect(safeRes.commitCalls).toBe(2);
    expect(safeRes.skipWaitingCalls).toBe(1);

    const dirtyRes = await runProtocolScenario({ siblingBehavior: "dirty" });
    expect(dirtyRes.reply).toMatchObject({ ok: false, reason: "clients_blocked" });
    expect(dirtyRes.skipWaitingCalls).toBe(0);
    expect(dirtyRes.released.map((r) => r.id)).toContain("tab-sibling");

    const commitDirtyRes = await runProtocolScenario({ siblingBehavior: "dirty_before_commit" });
    expect(commitDirtyRes.reply).toMatchObject({ ok: false, reason: "clients_blocked" });
    expect(commitDirtyRes.skipWaitingCalls).toBe(0);
    expect(commitDirtyRes.released.map((r) => r.id)).toContain("tab-sender");
    expect(commitDirtyRes.released.map((r) => r.id)).toContain("tab-sibling");

    const badVerRes = await runProtocolScenario({
      siblingBehavior: "safe",
      wrongTargetVersion: true,
    });
    expect(badVerRes.reply).toMatchObject({ ok: false, reason: "invalid_request" });
    expect(badVerRes.skipWaitingCalls).toBe(0);

    const cancelRes = await runProtocolScenario({
      siblingBehavior: "safe",
      cancelMidProbe: true,
    });
    expect(cancelRes.reply).toMatchObject({ ok: false, reason: "cancelled" });
    expect(cancelRes.skipWaitingCalls).toBe(0);

    // Cancellation targeting a different worker version must NOT cancel this activation.
    const wrongVerCancelRes = await runProtocolScenario({
      siblingBehavior: "safe",
      cancelMidProbe: true,
      cancelWithWrongVersion: true,
    });
    expect(wrongVerCancelRes.reply.ok).toBe(true);
    expect(wrongVerCancelRes.skipWaitingCalls).toBe(1);

    const raceClientRes = await runProtocolScenario({ siblingBehavior: "add_client_mid_probe" });
    expect(raceClientRes.reply).toMatchObject({ ok: false, reason: "clients_changed" });
    expect(raceClientRes.skipWaitingCalls).toBe(0);

    const lateClientRes = await runProtocolScenario({
      siblingBehavior: "add_client_before_commit",
    });
    expect(lateClientRes.reply).toMatchObject({ ok: false, reason: "clients_changed" });
    expect(lateClientRes.skipWaitingCalls).toBe(0);

    const timeoutRes = await runProtocolScenario({ siblingBehavior: "timeout" });
    expect(timeoutRes.reply).toMatchObject({ ok: false, reason: "client_unresponsive" });
    expect(timeoutRes.skipWaitingCalls).toBe(0);
  });

  it("reproduces real sibling-generated cancellation without prior waiting-worker discovery and rejects concurrent overlap", async () => {
    const dist = createFakeWebDist();
    const emitted = emitServiceWorker(dist);
    const swSource = fs.readFileSync(emitted.outPath, "utf8");

    const swListeners = new Map<string, (event: unknown) => void>();
    let siblingMessageListener: ((event: MessageEvent) => void) | null = null;
    let skipWaitingCalls = 0;

    // Sibling SW object intentionally does NOT expose registration.waiting (never discovered).
    const origSw = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: { state: "activated" },
        addEventListener: (type: string, cb: (event: MessageEvent) => void) => {
          if (type === "message") siblingMessageListener = cb;
        },
        removeEventListener: vi.fn(),
        getRegistration: async () => ({
          waiting: null,
          installing: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
      },
    });

    try {
      initPwaUpdateCoordinator();
      expect(siblingMessageListener).not.toBeNull();

      const postedCancellations: Array<Record<string, unknown>> = [];
      const waitingWorkerProxy = {
        postMessage: (msg: Record<string, unknown>) => {
          postedCancellations.push(msg);
          swListeners.get("message")!({ data: msg });
        },
      };

      const siblingClient = {
        id: "tab-sibling-real",
        postMessage: (msg: Record<string, unknown>, ports?: MessagePort[]) => {
          // Deliver the SW message straight into the REAL sibling coordinator handler.
          siblingMessageListener!({
            data: msg,
            ports: ports ?? [],
            source: waitingWorkerProxy,
          } as unknown as MessageEvent);

          // Immediately after Phase 1 probe reserves on sibling, simulate user typing in sibling!
          if (msg.type === "SAVEDUE_UPDATE_SAFETY_PROBE") {
            setUnsavedWork("sibling-quick-save", true);
          }
        },
      };
      const senderClient = {
        id: "tab-sender-real",
        postMessage: (msg: Record<string, unknown>, ports?: MessagePort[]) => {
          if (msg.type === "SAVEDUE_UPDATE_COMMIT_CHECK" && ports?.[0]) {
            ports[0].postMessage({
              protocolVersion: 2,
              targetVersion: emitted.buildVersion,
              requestId: msg.requestId,
              commit: true,
            });
          }
        },
      };

      vm.runInNewContext(swSource, {
        self: {
          location: { origin: "https://app.test" },
          addEventListener: (type: string, cb: (event: unknown) => void) =>
            swListeners.set(type, cb),
          skipWaiting: async () => {
            skipWaitingCalls += 1;
          },
          clients: {
            matchAll: async () => [senderClient, siblingClient],
          },
        },
        caches: {},
        MessageChannel,
        setTimeout,
        clearTimeout,
        URL,
        Request,
        Response,
        Headers,
        Set,
        Number,
        Promise,
        Error,
      });

      const requestId = "real-activation-req-42";
      const ch = new MessageChannel();
      const replyPromise = new Promise<Record<string, unknown>>((resolve) => {
        ch.port1.onmessage = (e) => resolve(e.data as Record<string, unknown>);
      });
      let waitPromise: Promise<unknown> | undefined;
      swListeners.get("message")!({
        source: senderClient,
        data: {
          type: "SAVEDUE_ACTIVATE_UPDATE",
          protocolVersion: 2,
          targetVersion: emitted.buildVersion,
          requestId,
        },
        ports: [ch.port2],
        waitUntil: (p: Promise<unknown>) => {
          waitPromise = p;
        },
      });
      await waitPromise;
      const reply = await replyPromise;
      ch.port1.close();

      // Sibling generated cancellation MUST carry the EXACT matching requestId & targetVersion!
      expect(postedCancellations).toHaveLength(1);
      expect(postedCancellations[0]).toMatchObject({
        type: "SAVEDUE_CANCEL_UPDATE_RESERVATION",
        protocolVersion: 2,
        targetVersion: emitted.buildVersion,
        requestId,
      });
      expect(reply).toMatchObject({ ok: false, reason: "cancelled" });
      expect(skipWaitingCalls).toBe(0);
    } finally {
      if (origSw) {
        Object.defineProperty(navigator, "serviceWorker", origSw);
      } else {
        delete (navigator as unknown as Record<string, unknown>).serviceWorker;
      }
    }
  });

  it("protects dirty-to-submitting transitions, scopes reservations & discard snapshots, and clears redundant waiting workers", async () => {
    // 1. Dirty -> submitting transition never reports false-safe.
    setUnsavedWork("dirty-guard", true);
    const releaseSubmit = beginActiveOperation("save-resource-submit");
    setUnsavedWork("dirty-guard", false);
    expect(getLocalUpdateSafety().safe).toBe(false);
    expect(getLocalUpdateSafety().busy).toBe(true);
    releaseSubmit();
    expect(getLocalUpdateSafety().safe).toBe(true);

    // 2. Concurrent reservations are strictly scoped by (requestId, targetVersion).
    expect(reserveLocalUpdateActivation("req-a", "ver-1")).toBe(true);
    expect(reserveLocalUpdateActivation("req-b", "ver-1")).toBe(true);
    expect(reserveLocalUpdateActivation("req-a", "ver-2")).toBe(true);
    releaseLocalUpdateReservation("req-a", "ver-1");
    // Unrelated concurrent reservations remain intact!
    expect(isUpdateReservationActive("ver-1", "req-a")).toBe(false);
    expect(isUpdateReservationActive("ver-1", "req-b")).toBe(true);
    expect(isUpdateReservationActive("ver-2", "req-a")).toBe(true);
    // Conflicting discard mode replacement rejected while req-b is active.
    expect(
      reserveLocalUpdateActivation("req-b", "ver-1", {
        discardSnapshot: { dirtySources: [], draftRevision: 0, targetVersion: "ver-1" },
      }),
    ).toBe(false);
    setUnsavedWork("check-keep", true);
    expect(isUpdateReservationActive("ver-1", "req-b")).toBe(false);
    expect(isUpdateReservationActive("ver-2", "req-a")).toBe(false);
    const captured = getLocalUpdateSafety();
    const discardSnap = {
      dirtySources: [...captured.dirtySources],
      draftRevision: captured.draftRevision,
      targetVersion: "ver-1",
    };
    expect(matchesDiscardConfirmationSnapshot(discardSnap, "ver-1")).toBe(true);
    expect(matchesDiscardConfirmationSnapshot(discardSnap, "ver-2")).toBe(false);
    // Starting an active operation invalidates discard snapshot immediately!
    const relOp = beginActiveOperation("api-mutation");
    expect(matchesDiscardConfirmationSnapshot(discardSnap, "ver-1")).toBe(false);
    relOp();
    // Adding a new draft invalidates discard snapshot immediately!
    setUnsavedWork("new-draft", true);
    expect(matchesDiscardConfirmationSnapshot(discardSnap, "ver-1")).toBe(false);
    setUnsavedWork("new-draft", false);
    setUnsavedWork("check-keep", false);

    // 3. Redundant waiting worker clears stale update banner immediately.
    let stateChangeCb: (() => void) | null = null;
    const fakeWaitingWorker = {
      state: "installed",
      addEventListener: (type: string, cb: () => void) => {
        if (type === "statechange") stateChangeCb = cb;
      },
      removeEventListener: vi.fn(),
      postMessage: (msg: Record<string, unknown>, ports?: MessagePort[]) => {
        if (msg.type === "GET_VERSION" && ports?.[0]) {
          ports[0].postMessage({ version: "bbbbbbbbbbbbbbbb" });
        }
      },
    };
    const origSw = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: { state: "activated" },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        getRegistration: async () => ({
          waiting: fakeWaitingWorker,
          installing: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
      },
    });
    try {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(
          JSON.stringify({
            user: {
              id: "u1",
              name: "Alice",
              email: "alice@example.com",
              emailVerified: true,
              image: null,
              createdAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
            session: { id: "s1", expiresAt: "2027-01-01T00:00:00.000Z" },
            preferences: { timezone: "UTC" },
            isOwner: false,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      window.history.replaceState(null, "", "/app/dashboard");
      setUnsavedWork("keep-dirty", true);
      render(
        <RouterProvider>
          <AuthProvider>
            <PwaUpdateBanner />
          </AuthProvider>
        </RouterProvider>,
      );
      expect(await screen.findByRole("status")).toBeVisible();
      act(() => {
        fakeWaitingWorker.state = "redundant";
        stateChangeCb?.();
      });
      await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    } finally {
      if (origSw) {
        Object.defineProperty(navigator, "serviceWorker", origSw);
      } else {
        delete (navigator as unknown as Record<string, unknown>).serviceWorker;
      }
    }
  });

  it("retains older-build cache while a live client executes it, serves stale hashed assets read-only, and prunes cleanly afterwards", async () => {
    const dist = createFakeWebDist();
    const emitted = emitServiceWorker(dist);
    const swSource = fs.readFileSync(emitted.outPath, "utf8");
    const activeCacheName = `savedue-static-${emitted.buildVersion}`;
    const buildAVersion = "aaaaaaaaaaaaaaaa";
    const buildACacheName = `savedue-static-${buildAVersion}`;
    const ancientCacheName = "savedue-static-0000000000000000";

    const store = new Map<string, Map<string, Response>>();
    store.set("unrelated-origin-cache", new Map([["/keep", new Response("keep")]]));
    store.set(activeCacheName, new Map([["/offline.html", new Response("offline")]]));
    store.set(
      buildACacheName,
      new Map([
        [
          "/assets/lazy-builda.js",
          new Response("export const ok = true;", {
            status: 200,
            headers: { "content-type": "text/javascript; charset=utf-8" },
          }),
        ],
      ]),
    );
    store.set(ancientCacheName, new Map([["/assets/ancient.js", new Response("old")]]));

    const makeCache = (name: string) => {
      if (!store.has(name)) store.set(name, new Map());
      const map = store.get(name)!;
      return {
        put: async (key: string, value: Response) => {
          map.set(key, value);
        },
        match: async (key: string | Request) => {
          const pathname = typeof key === "string" ? key : new URL(key.url).pathname;
          const hit = map.get(pathname);
          return hit ? hit.clone() : undefined;
        },
        keys: async () => Array.from(map.keys()).map((k) => new Request(`https://app.test${k}`)),
      };
    };

    let reportedBuild = buildAVersion;
    const listeners = new Map<string, (event: unknown) => void>();
    vm.runInNewContext(swSource, {
      self: {
        location: { origin: "https://app.test" },
        addEventListener: (type: string, cb: (event: unknown) => void) => listeners.set(type, cb),
        clients: {
          matchAll: async () => [
            {
              id: "live-tab-a",
              postMessage: (msg: Record<string, unknown>, ports?: MessagePort[]) => {
                if (msg.type === "SAVEDUE_GET_CLIENT_BUILD" && ports?.[0]) {
                  ports[0].postMessage({
                    protocolVersion: 2,
                    buildVersion: reportedBuild,
                  });
                }
              },
            },
          ],
        },
      },
      caches: {
        open: async (name: string) => makeCache(name),
        has: async (name: string) => store.has(name),
        keys: async () => Array.from(store.keys()),
        delete: async (name: string) => store.delete(name),
      },
      fetch: async () => new Response("not found", { status: 404 }),
      MessageChannel,
      setTimeout,
      clearTimeout,
      URL,
      Request,
      Response,
      Headers,
      Set,
      Number,
      Promise,
      Error,
    });

    // Activate: retains Build A (live client), deletes unreferenced ancient cache, preserves unrelated.
    let waitPromise: Promise<unknown> | undefined;
    listeners.get("activate")!({
      waitUntil: (p: Promise<unknown>) => {
        waitPromise = p;
      },
    });
    await waitPromise;
    expect(store.has(buildACacheName)).toBe(true);
    expect(store.has(ancientCacheName)).toBe(false);
    expect(store.has("unrelated-origin-cache")).toBe(true);

    // Fetch obsolete Build A hashed asset while server returns 404 -> served read-only from Build A cache.
    let responded: Promise<Response> | null = null;
    listeners.get("fetch")!({
      request: new Request("https://app.test/assets/lazy-builda.js"),
      respondWith: (p: Promise<Response>) => {
        responded = p;
      },
    });
    expect(responded).not.toBeNull();
    const fallbackRes = await responded!;
    expect(fallbackRes.status).toBe(200);
    expect(await fallbackRes.text()).toBe("export const ok = true;");
    // Active cache remains clean (zero writes into Build B cache).
    expect(store.get(activeCacheName)!.has("/assets/lazy-builda.js")).toBe(false);

    // Query-bearing or Authorization-bearing hashed asset requests MUST still bypass SW.
    let bypassed: Promise<Response> | null = null;
    listeners.get("fetch")!({
      request: new Request("https://app.test/assets/lazy-builda.js?secret=1"),
      respondWith: (p: Promise<Response>) => {
        bypassed = p;
      },
    });
    expect(bypassed).toBeNull();

    // Once all clients move to active Build B, SAVEDUE_PRUNE_OBSOLETE_CACHES deletes Build A cache.
    reportedBuild = emitted.buildVersion;
    listeners.get("message")!({
      data: { type: "SAVEDUE_PRUNE_OBSOLETE_CACHES", protocolVersion: 2 },
      waitUntil: (p: Promise<unknown>) => {
        waitPromise = p;
      },
    });
    await waitPromise;
    expect(store.has(buildACacheName)).toBe(false);
    expect(store.has(activeCacheName)).toBe(true);
    expect(store.has("unrelated-origin-cache")).toBe(true);
  });

  it("never prunes a waiting or installing worker cache during SAVEDUE_PRUNE_OBSOLETE_CACHES", async () => {
    const dist = createFakeWebDist();
    const emitted = emitServiceWorker(dist);
    const swSource = fs.readFileSync(emitted.outPath, "utf8");
    const activeCacheName = `savedue-static-${emitted.buildVersion}`;
    const waitingCacheName = "savedue-static-bbbbbbbbbbbbbbbb";

    const store = new Map<string, Map<string, Response>>();
    store.set(activeCacheName, new Map([["/offline.html", new Response("offline")]]));
    store.set(waitingCacheName, new Map([["/offline.html", new Response("waiting-offline")]]));

    const listeners = new Map<string, (event: unknown) => void>();
    vm.runInNewContext(swSource, {
      self: {
        location: { origin: "https://app.test" },
        registration: { waiting: { state: "installed" }, installing: null },
        addEventListener: (type: string, cb: (event: unknown) => void) => listeners.set(type, cb),
        clients: { matchAll: async () => [] },
      },
      caches: {
        keys: async () => Array.from(store.keys()),
        delete: async (name: string) => store.delete(name),
      },
      MessageChannel,
      setTimeout,
      clearTimeout,
      URL,
      Request,
      Response,
      Headers,
      Set,
      Number,
      Promise,
      Error,
    });

    let waitPromise: Promise<unknown> | undefined;
    listeners.get("message")!({
      data: { type: "SAVEDUE_PRUNE_OBSOLETE_CACHES", protocolVersion: 2 },
      waitUntil: (p: Promise<unknown>) => {
        waitPromise = p;
      },
    });
    await waitPromise;
    expect(store.has(waitingCacheName)).toBe(true);
    expect(store.has(activeCacheName)).toBe(true);
  });
});
