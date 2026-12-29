import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PwaInstallFooterButton, PwaInstallSettingsCard } from "./components/pwa/PwaInstallCard.js";
import { PwaUpdateBanner } from "./components/pwa/PwaUpdateBanner.js";
import {
  __resetPwaPromptStateForTests,
  canRegisterServiceWorker,
  detectIosSafari,
  detectStandaloneMode,
  registerServiceWorker,
  type BeforeInstallPromptEvent,
} from "./lib/pwa.js";
import { collectServiceWorkerManifest, emitServiceWorker } from "../pwa/build-sw.mjs";

const WEB_ROOT = path.resolve(import.meta.dirname, "..");
const PUBLIC_DIR = path.join(WEB_ROOT, "public");
const tempDirs: string[] = [];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  __resetPwaPromptStateForTests();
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
    expect(swCodeOnly).not.toContain("skipWaiting(");
    expect(swCodeOnly).not.toContain("importScripts");
    expect(swCodeOnly).not.toContain("eval(");

    // Mutating an asset changes the deterministic build version.
    fs.writeFileSync(path.join(dist, "assets", "index-abc123.js"), "console.log(2);", "utf8");
    expect(collectServiceWorkerManifest(dist).buildVersion).not.toBe(first.buildVersion);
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
        match: async (key: string) => map.get(key),
        keys: async () => Array.from(map.keys()).map((k) => new Request(`https://app.test${k}`)),
      };
    };

    const cachesMock = {
      open: async (name: string) => makeCache(name),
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
    const cachedManifest = await store.get(expectedCacheName)!.get("/manifest.webmanifest")!.text();
    expect(cachedManifest).toBe('{"name":"SaveDue"}');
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
      render(<PwaUpdateBanner />);
      const banner = await screen.findByRole("status");
      expect(banner).toHaveTextContent(
        "A new version of SaveDue is ready. Save your work and reopen SaveDue to update.",
      );
      fireEvent.click(screen.getByRole("button", { name: "Dismiss update notice" }));
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    } finally {
      if (origSw) {
        Object.defineProperty(navigator, "serviceWorker", origSw);
      } else {
        delete (navigator as unknown as Record<string, unknown>).serviceWorker;
      }
    }
  });
});
