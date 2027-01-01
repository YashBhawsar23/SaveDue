import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertSameTestDatabaseTarget,
  closeDatabasePool,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { Pool } from "pg";
import { emitServiceWorker } from "../../apps/web/pwa/build-sw.mjs";
import { createVerifiedTestDbGuard } from "../support/verified-test-db.js";

loadScopedEnvFile(".env.test");
const devEnvCheck: NodeJS.ProcessEnv = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...readScopedEnvFile(".env.worker"),
  ...process.env,
};
const testDbConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const testMigrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testDbConfig.connectionString, testMigrationUrl);

const SINGLE_ORIGIN_URL = "http://127.0.0.1:3005";
const UPGRADE_ORIGIN_URL = "http://127.0.0.1:3006";
const SCREENSHOTS_DIR = path.resolve("docs/stages/stage-19-1-pwa/screenshots");
const TEST_PASS = "Stage19_1_PWA_Pass_#191";
const CANARY_URL = "https://canary-private-url.example.invalid/secret-token-9f8e7d";
const CANARY_NOTE = "PRIVATE_CANARY_NOTE_DO_NOT_CACHE_9f8e7d";

const dbGuard = createVerifiedTestDbGuard();
let dbPool: Pool;
let migPool: Pool;
let apiProc: ChildProcess | undefined;
let upgradeProc: ChildProcess | undefined;
let outboxDir: string | undefined;
let upgradeDistDir: string | undefined;

async function waitForHttp(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Retry until ready.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function stopChild(proc: ChildProcess | undefined): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.pid === undefined) return Promise.resolve();
  return new Promise((resolve) => {
    proc.once("exit", () => resolve());
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/pid", String(proc.pid), "/t", "/f"], { stdio: "ignore" });
      killer.once("exit", () => resolve());
      killer.once("error", () => resolve());
    } else {
      try {
        process.kill(-proc.pid!, "SIGTERM");
      } catch {
        proc.kill("SIGTERM");
      }
      setTimeout(() => {
        try {
          if (proc.exitCode === null) process.kill(-proc.pid!, "SIGKILL");
        } catch {
          // Already exited.
        }
        resolve();
      }, 3000).unref();
    }
  });
}

async function expectNoSeriousAxeViolations(page: Page, context: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    serious.map((v) => ({
      id: v.id,
      nodes: v.nodes.map((n) => ({ target: n.target, html: n.html })),
    })),
    `Axe violations on ${context}`,
  ).toEqual([]);
}

async function registerVerifyAndSignIn(
  page: Page,
  request: APIRequestContext,
  name: string,
  email: string,
) {
  const signUp = await request.post(`${SINGLE_ORIGIN_URL}/api/auth/sign-up/email`, {
    headers: { origin: SINGLE_ORIGIN_URL },
    data: { name, email, password: TEST_PASS },
  });
  expect(signUp.status()).toBe(200);
  await dbPool.query("UPDATE app.users SET email_verified = true WHERE email = $1", [email]);

  await page.goto(`${SINGLE_ORIGIN_URL}/sign-in`);
  await page.getByLabel(/Email address/).fill(email);
  await page.getByLabel(/^Password/).fill(TEST_PASS);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/app\/dashboard$/);
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
}

async function waitForControllingServiceWorker(page: Page) {
  await expect
    .poll(
      async () =>
        page.evaluate(async () => {
          if (!("serviceWorker" in navigator)) return null;
          const reg = await navigator.serviceWorker.ready;
          return {
            scope: reg.scope,
            activeState: reg.active?.state ?? null,
          };
        }),
      { timeout: 15_000, message: "Service worker did not activate" },
    )
    .toMatchObject({
      scope: `${SINGLE_ORIGIN_URL}/`,
      activeState: "activated",
    });

  // Without aggressive clients.claim(), the service worker takes control on the next navigation.
  const hasControllerNow = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
  if (!hasControllerNow) {
    await page.reload();
  }
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
      timeout: 10_000,
      message: "Service worker did not control page after reload",
    })
    .toBe(true);
}

test.describe("Stage 19.1 — Real-browser production PWA verification", () => {
  test.setTimeout(150_000);

  test.beforeAll(async () => {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
    outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "savedue-e2e-s19-1-"));
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "saved-resources-e2e-s19-1" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "saved-resources-e2e-s19-1-mig" },
        ),
      expectedRuntime: parseEffectiveConnectionTarget(testDbConfig.connectionString),
      expectedMigration: parseEffectiveConnectionTarget(testMigrationUrl),
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    dbPool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    migPool = createDatabasePool(
      { ...testDbConfig, connectionString: testMigrationUrl },
      { applicationName: "saved-resources-e2e-s19-1-mig-query" },
    );
    const expectedMig = parseEffectiveConnectionTarget(testMigrationUrl);
    await verifyConnectedDatabaseIdentity(migPool, {
      expectedDatabase: expectedMig.database,
      expectedRole: expectedMig.username,
      requireRestricted: true,
    });
    await dbPool.query("DELETE FROM app.users WHERE email LIKE 's19-1-pwa-%@example.invalid'");

    const secret =
      process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32
        ? process.env.BETTER_AUTH_SECRET
        : "playwright_stage19_1_secret_value_0123456789abcdef";

    apiProc = spawn(process.execPath, ["apps/api/dist/index.js"], {
      cwd: process.cwd(),
      detached: process.platform !== "win32",
      stdio: "ignore",
      env: {
        ...process.env,
        NODE_ENV: "development",
        LOG_LEVEL: "silent",
        API_HOST: "127.0.0.1",
        API_PORT: "3005",
        SERVE_STATIC_WEB: "true",
        WEB_DIST_DIR: path.resolve("apps/web/dist"),
        DATABASE_URL: testDbConfig.connectionString,
        BETTER_AUTH_SECRET: secret,
        APP_PUBLIC_ORIGIN: SINGLE_ORIGIN_URL,
        API_PUBLIC_ORIGIN: SINGLE_ORIGIN_URL,
        EMAIL_TRANSPORT: "local-outbox",
        EMAIL_OUTBOX_DIR: outboxDir,
        AUTH_RATE_LIMIT_SIGN_IN_MAX: "40",
        AUTH_RATE_LIMIT_REGISTER_MAX: "40",
        AUTH_RATE_LIMIT_EMAIL_MAX: "20",
        RESOURCE_RATE_LIMIT_WRITE_MAX: "500",
        RESOURCE_RATE_LIMIT_READ_MAX: "500",
      },
    });
    await waitForHttp(`${SINGLE_ORIGIN_URL}/ready`);
  });

  test.afterAll(async () => {
    await dbGuard.cleanup({
      closeResources: async () => {
        await Promise.allSettled([stopChild(apiProc), stopChild(upgradeProc)]);
        if (migPool) await closeDatabasePool(migPool);
        if (outboxDir) fs.rmSync(outboxDir, { recursive: true, force: true });
        if (upgradeDistDir) fs.rmSync(upgradeDistDir, { recursive: true, force: true });
      },
      destructiveCleanup: async () => {
        dbGuard.assertVerified();
        await dbPool.query("DELETE FROM app.users WHERE email LIKE 's19-1-pwa-%@example.invalid'");
      },
      closePool: async () => {
        if (dbPool) await closeDatabasePool(dbPool);
      },
    });
  });

  test("verifies manifest, SW scope, cache canary privacy, offline fallback, auth/shortcuts, Quick Save, multi-account isolation & screenshots", async ({
    browser,
    request,
  }) => {
    const suffix = randomUUID().slice(0, 8);
    const emailA = `s19-1-pwa-a-${suffix}@example.invalid`;
    const emailB = `s19-1-pwa-b-${suffix}@example.invalid`;

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    const cspViolations: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error" && /content security policy/i.test(msg.text())) {
        cspViolations.push(msg.text());
      }
    });

    // 1. Homepage loads via Fastify production build, manifest & icons resolve, SW registers & controls.
    await page.goto(`${SINGLE_ORIGIN_URL}/`);
    await expect(
      page.getByRole("heading", { level: 1, name: /You saved it for a reason/i }),
    ).toBeVisible();
    await waitForControllingServiceWorker(page);
    await expectNoSeriousAxeViolations(page, "pwa-home-desktop");

    // Verify manifest & every referenced icon load with exact MIME types.
    const manifestResp = await request.get(`${SINGLE_ORIGIN_URL}/manifest.webmanifest`);
    expect(manifestResp.status()).toBe(200);
    expect(manifestResp.headers()["content-type"]).toBe("application/manifest+json; charset=utf-8");
    const manifest = (await manifestResp.json()) as {
      icons: Array<{ src: string }>;
      shortcuts: Array<{ url: string; icons?: Array<{ src: string }> }>;
    };
    for (const src of [
      "/icons/apple-touch-icon.png",
      ...manifest.icons.map((i) => i.src),
      ...manifest.shortcuts.flatMap((s) => (s.icons ?? []).map((i) => i.src)),
    ]) {
      const r = await request.get(`${SINGLE_ORIGIN_URL}${src}`);
      expect(r.status(), src).toBe(200);
      expect(r.headers()["content-type"], src).toBe("image/png");
    }

    // 2. Unauthenticated shortcuts redirect cleanly to sign-in with safe returnTo.
    for (const sc of manifest.shortcuts) {
      await page.goto(`${SINGLE_ORIGIN_URL}${sc.url}`);
      await expect(page).toHaveURL(new RegExp(`/sign-in\\?returnTo=${encodeURIComponent(sc.url)}`));
    }

    // 3. Sign in as Account A, verify app-level beforeinstallprompt capture on /app/dashboard survives nav to /settings,
    //    and save a resource with private canary URL & note via Quick Save on reload.
    await registerVerifyAndSignIn(page, request, "PWA Alice", emailA);
    await page.evaluate(() => {
      const ev = new Event("beforeinstallprompt", { cancelable: true }) as Event & {
        prompt?: () => Promise<void>;
        userChoice?: Promise<{ outcome: string; platform: string }>;
      };
      ev.prompt = async () => {};
      ev.userChoice = Promise.resolve({ outcome: "dismissed", platform: "web" });
      window.dispatchEvent(ev);
    });
    await page.reload();
    const qsExpanded = page.getByTestId("floating-quick-save-expanded");
    await expect(qsExpanded).toBeVisible();
    await qsExpanded.getByLabel(/Link URL/i).fill(CANARY_URL);
    await qsExpanded.getByRole("button", { name: "Add a private note" }).click();
    await qsExpanded.getByLabel(/Private note/i).fill(CANARY_NOTE);
    await qsExpanded.getByRole("button", { name: /^Save link$/i }).click();
    await expect(qsExpanded).toHaveCount(0);
    await expect(page.getByTestId("floating-quick-save-collapsed")).toBeVisible();

    // Navigating internally must NOT reopen Quick Save.
    await page.getByRole("link", { name: "Library", exact: true }).click();
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
    await expect(page.getByText("canary-private-url.example.invalid").first()).toBeVisible();
    await expect(page.getByTestId("floating-quick-save-expanded")).toHaveCount(0);

    // Verify app-level install prompt captured prior to /settings mount is preserved across navigation.
    await page.evaluate(() => {
      const ev = new Event("beforeinstallprompt", { cancelable: true }) as Event & {
        prompt?: () => Promise<void>;
        userChoice?: Promise<{ outcome: string; platform: string }>;
      };
      ev.prompt = async () => {};
      ev.userChoice = Promise.resolve({ outcome: "dismissed", platform: "web" });
      window.dispatchEvent(ev);
    });
    await page.getByRole("link", { name: "Account Settings", exact: true }).click();
    const installHeading = page.getByRole("heading", { level: 2, name: "Install SaveDue" });
    await expect(installHeading).toBeVisible();
    await expect(page.getByRole("button", { name: "Install SaveDue" })).toBeVisible();
    await installHeading.scrollIntoViewIfNeeded();
    await expectNoSeriousAxeViolations(page, "pwa-settings-install-desktop");
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "01-settings-install-desktop.png"),
      fullPage: false,
    });
    await page.setViewportSize({ width: 320, height: 800 });
    await installHeading.scrollIntoViewIfNeeded();
    await expectNoSeriousAxeViolations(page, "pwa-settings-install-mobile-320");
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "02-settings-install-mobile-320.png"),
      fullPage: false,
    });
    await page.setViewportSize({ width: 1280, height: 800 });

    // 5. Direct Cache Storage + persistent storage privacy canary audit!
    const storageAudit = await page.evaluate(
      async ({ canaryUrl, canaryNote, email }) => {
        const cacheNames = await caches.keys();
        const entries: Array<{ cache: string; path: string; leaked: boolean }> = [];
        const needles = [canaryUrl, canaryNote, email, "secret-token-9f8e7d"];
        for (const name of cacheNames) {
          const cache = await caches.open(name);
          const keys = await cache.keys();
          for (const req of keys) {
            const url = new URL(req.url);
            const res = await cache.match(req);
            let body = "";
            if (
              res &&
              /text|json|javascript|css|html/i.test(res.headers.get("content-type") || "")
            ) {
              body = await res.text();
            }
            const leaked = needles.some((n) => url.href.includes(n) || body.includes(n));
            entries.push({ cache: name, path: url.pathname + url.search, leaked });
          }
        }
        const localVals = Object.entries(localStorage)
          .map(([k, v]) => `${k}:${v}`)
          .join(" ");
        const sessionVals = Object.entries(sessionStorage)
          .map(([k, v]) => `${k}:${v}`)
          .join(" ");
        const webStorageLeaked = needles.some(
          (n) => localVals.includes(n) || sessionVals.includes(n),
        );
        return { cacheNames, entries, webStorageLeaked };
      },
      { canaryUrl: CANARY_URL, canaryNote: CANARY_NOTE, email: emailA },
    );

    expect(storageAudit.cacheNames.length).toBeGreaterThanOrEqual(1);
    expect(storageAudit.cacheNames.every((n) => n.startsWith("savedue-static-"))).toBe(true);
    expect(storageAudit.entries.some((e) => e.leaked)).toBe(false);
    expect(storageAudit.entries.some((e) => e.path.startsWith("/api"))).toBe(false);
    expect(storageAudit.entries.some((e) => e.path === "/" || e.path === "/index.html")).toBe(
      false,
    );
    expect(storageAudit.entries.some((e) => e.path.includes("?"))).toBe(false);
    expect(storageAudit.webStorageLeaked).toBe(false);

    // 6. While already open & offline: saving via Quick Save must NOT falsely succeed and must preserve draft input.
    await page.getByTestId("floating-quick-save-collapsed").click();
    const qsOpen = page.getByTestId("floating-quick-save-expanded");
    const offlineDraftUrl = "https://offline-draft.example.invalid/keep-me";
    await qsOpen.getByLabel(/Link URL/i).fill(offlineDraftUrl);
    await context.setOffline(true);
    await qsOpen.getByRole("button", { name: /^Save link$/i }).click();
    await expect(qsOpen.getByRole("alert")).toBeVisible();
    await expect(qsOpen.getByLabel(/Link URL/i)).toHaveValue(offlineDraftUrl);

    // 7. Offline navigation fallback renders branded offline screen under strict CSP; Try again recovers online.
    const offlineNavRes = await page.goto(`${SINGLE_ORIGIN_URL}/app`);
    expect(offlineNavRes?.status()).toBe(503);
    await expect(page.getByRole("heading", { level: 1, name: "You're offline." })).toBeVisible();
    await expect(
      page.getByText(
        "SaveDue needs an internet connection to access your library and save new links.",
      ),
    ).toBeVisible();
    await expectNoSeriousAxeViolations(page, "pwa-offline-desktop");
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "03-offline-fallback-desktop.png"),
      fullPage: false,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "04-offline-fallback-mobile-390.png"),
      fullPage: false,
    });
    await page.setViewportSize({ width: 1280, height: 800 });

    // Restore connectivity and click Try again.
    await context.setOffline(false);
    await page.getByRole("link", { name: "Try again" }).click();
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
    await expect(page.getByText("canary-private-url.example.invalid").first()).toBeVisible();

    // 8. Sign out Account A -> Account B cannot see Account A's data through caches or client state.
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in/);
    await registerVerifyAndSignIn(page, request, "PWA Bob", emailB);
    await page.getByRole("link", { name: "Library", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
    await expect(page.getByText("canary-private-url.example.invalid")).toHaveCount(0);
    await expect(page.getByText(CANARY_NOTE)).toHaveCount(0);

    // 9. API errors never return offline HTML (even under SW control).
    const api404 = await page.evaluate(async () => {
      const res = await fetch("/api/nonexistent-pwa-route");
      return { status: res.status, contentType: res.headers.get("content-type") ?? "" };
    });
    expect(api404.status).toBe(404);
    expect(api404.contentType).toContain("application/json");

    expect(cspViolations).toEqual([]);
    await context.close();

    // 10. iOS Safari manual instructions screenshot & mobile Quick Save verification.
    const iosCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    });
    const iosPage = await iosCtx.newPage();
    await iosPage.goto(`${SINGLE_ORIGIN_URL}/sign-in`);
    await iosPage.getByLabel(/Email address/).fill(emailB);
    await iosPage.getByLabel(/^Password/).fill(TEST_PASS);
    await iosPage.getByRole("button", { name: "Sign in" }).click();
    await expect(iosPage).toHaveURL(/\/app\/dashboard$/);
    await iosPage.goto(`${SINGLE_ORIGIN_URL}/settings`);
    await expect(iosPage.getByTestId("floating-quick-save-expanded")).toBeVisible();
    await iosPage.screenshot({
      path: path.join(SCREENSHOTS_DIR, "05-mobile-quick-save-ios.png"),
      fullPage: false,
    });
    await iosPage.getByRole("button", { name: "Minimise quick save" }).click();
    const iosInstructions = iosPage.getByText(/Tap the Share button in Safari/i);
    await expect(iosInstructions).toBeVisible();
    await iosInstructions.scrollIntoViewIfNeeded();
    await expect(iosPage.getByRole("button", { name: "Install SaveDue" })).toHaveCount(0);
    await expectNoSeriousAxeViolations(iosPage, "pwa-ios-install-instructions");
    await iosPage.screenshot({
      path: path.join(SCREENSHOTS_DIR, "06-ios-install-instructions-mobile.png"),
      fullPage: false,
    });
    await iosCtx.close();
  });

  test("verifies Build A -> Build B waiting update lifecycle with authenticated unsaved Quick Save draft, real changed asset hash, failed update safety & cache cleanup", async ({
    browser,
    request,
  }) => {
    const suffix = randomUUID().slice(0, 8);
    const emailU = `s19-1-pwa-upd-${suffix}@example.invalid`;
    const draftUrl = "https://unsaved-draft.example.invalid/keep-across-update";
    const draftNote = "UNSAVED_NOTE_MUST_SURVIVE_UPDATE_191R";

    // Copy compiled web dist into an isolated temp directory so we can emit Build A -> Build B -> failed Build C safely.
    upgradeDistDir = fs.mkdtempSync(path.join(os.tmpdir(), "savedue-pwa-upgrade-"));
    fs.cpSync(path.resolve("apps/web/dist"), upgradeDistDir, { recursive: true });
    const buildA = emitServiceWorker(upgradeDistDir);

    const secret =
      process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32
        ? process.env.BETTER_AUTH_SECRET
        : "playwright_stage19_1_upgrade_secret_0123456789abcdef";

    upgradeProc = spawn(process.execPath, ["apps/api/dist/index.js"], {
      cwd: process.cwd(),
      detached: process.platform !== "win32",
      stdio: "ignore",
      env: {
        ...process.env,
        NODE_ENV: "development",
        LOG_LEVEL: "silent",
        API_HOST: "127.0.0.1",
        API_PORT: "3006",
        SERVE_STATIC_WEB: "true",
        WEB_DIST_DIR: upgradeDistDir,
        DATABASE_URL: testDbConfig.connectionString,
        BETTER_AUTH_SECRET: secret,
        APP_PUBLIC_ORIGIN: UPGRADE_ORIGIN_URL,
        API_PUBLIC_ORIGIN: UPGRADE_ORIGIN_URL,
        EMAIL_TRANSPORT: "local-outbox",
        EMAIL_OUTBOX_DIR: outboxDir,
        AUTH_RATE_LIMIT_SIGN_IN_MAX: "40",
        AUTH_RATE_LIMIT_REGISTER_MAX: "40",
        AUTH_RATE_LIMIT_EMAIL_MAX: "20",
        RESOURCE_RATE_LIMIT_WRITE_MAX: "500",
        RESOURCE_RATE_LIMIT_READ_MAX: "500",
      },
    });
    await waitForHttp(`${UPGRADE_ORIGIN_URL}/ready`);

    // Create verified test user on the shared isolated PostgreSQL database.
    const signUp = await request.post(`${UPGRADE_ORIGIN_URL}/api/auth/sign-up/email`, {
      headers: { origin: UPGRADE_ORIGIN_URL },
      data: { name: "PWA Upgrader", email: emailU, password: TEST_PASS },
    });
    expect(signUp.status()).toBe(200);
    await dbPool.query("UPDATE app.users SET email_verified = true WHERE email = $1", [emailU]);

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pageA = await ctx.newPage();
    await pageA.goto(`${UPGRADE_ORIGIN_URL}/sign-in`);
    await expect
      .poll(
        async () =>
          pageA.evaluate(async () => {
            const reg = await navigator.serviceWorker.ready;
            return reg.active?.state === "activated";
          }),
        { timeout: 15_000 },
      )
      .toBe(true);

    // Sign in, then reload so SW controls pageA and Quick Save opens automatically with a clean draft.
    await pageA.getByLabel(/Email address/).fill(emailU);
    await pageA.getByLabel(/^Password/).fill(TEST_PASS);
    await pageA.getByRole("button", { name: "Sign in" }).click();
    await expect(pageA).toHaveURL(/\/app\/dashboard$/);
    await pageA.reload();
    await expect
      .poll(() => pageA.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
        timeout: 10_000,
      })
      .toBe(true);

    const qsDraft = pageA.getByTestId("floating-quick-save-expanded");
    await expect(qsDraft).toBeVisible();
    await qsDraft.getByLabel(/Link URL/i).fill(draftUrl);
    await qsDraft.getByRole("button", { name: "Add a private note" }).click();
    await qsDraft.getByLabel(/Private note/i).fill(draftNote);

    // Set a window sentinel to prove zero forced page reload occurs during waiting update.
    await pageA.evaluate(() => {
      (window as unknown as { __sdNoReloadSentinel?: string }).__sdNoReloadSentinel = "alive";
    });

    // Seed an unrelated origin cache to confirm SaveDue NEVER deletes unrelated caches.
    await pageA.evaluate(async () => {
      const c = await caches.open("unrelated-origin-cache");
      await c.put("/keep", new Response("keep-me"));
    });

    // Emit genuine Build B with a REAL new content-hashed JS asset and updated index.html (keeping Build A assets on disk).
    const origEntryJs = fs
      .readdirSync(path.join(upgradeDistDir, "assets"))
      .find((f) => /^index-.*\.js$/.test(f))!;
    const buildBEntryJs = "index-buildb-0000191r.js";
    fs.writeFileSync(
      path.join(upgradeDistDir, "assets", buildBEntryJs),
      fs.readFileSync(path.join(upgradeDistDir, "assets", origEntryJs), "utf8") +
        "\n/* stage-19-1-r-build-b */\n",
      "utf8",
    );
    const origIndexHtml = fs.readFileSync(path.join(upgradeDistDir, "index.html"), "utf8");
    fs.writeFileSync(
      path.join(upgradeDistDir, "index.html"),
      origIndexHtml.replace(origEntryJs, buildBEntryJs),
      "utf8",
    );
    const buildB = emitServiceWorker(upgradeDistDir);
    expect(buildB.buildVersion).not.toBe(buildA.buildVersion);
    expect(buildB.allowedPaths).toContain(`/assets/${buildBEntryJs}`);

    // Trigger SW update in Tab A: Build B MUST enter `waiting` without reloading Tab A or losing draft.
    await pageA.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration("/");
      await reg?.update();
    });
    await expect
      .poll(
        async () =>
          pageA.evaluate(async () => {
            const reg = await navigator.serviceWorker.getRegistration("/");
            return reg?.waiting?.state ?? null;
          }),
        { timeout: 15_000 },
      )
      .toBe("installed");

    // Verify Tab A had NO forced reload, session stayed valid, draft remained untouched, and update banner appeared.
    expect(
      await pageA.evaluate(
        () => (window as unknown as { __sdNoReloadSentinel?: string }).__sdNoReloadSentinel,
      ),
    ).toBe("alive");
    await expect(qsDraft.getByLabel(/Link URL/i)).toHaveValue(draftUrl);
    await expect(qsDraft.getByLabel(/Private note/i)).toHaveValue(draftNote);
    const updateNoticeText =
      "A new version of SaveDue is available. Save your work, then close all SaveDue tabs and reopen to update.";
    await expect(pageA.getByRole("status").filter({ hasText: updateNoticeText })).toBeVisible();
    await expect(pageA.getByRole("button", { name: /Update now/i })).toHaveCount(0);
    // Confirm Build A's cache remains intact during waiting period and draft was NOT submitted unexpectedly.
    const waitingCaches = await pageA.evaluate(() => caches.keys());
    expect(waitingCaches).toContain(`savedue-static-${buildA.buildVersion}`);
    expect(waitingCaches).toContain(`savedue-static-${buildB.buildVersion}`);
    await expect(pageA.getByText("unsaved-draft.example.invalid")).toHaveCount(0);

    // Screenshot the simplified authenticated workspace update banner cleanly.
    await pageA.screenshot({
      path: path.join(SCREENSHOTS_DIR, "07-update-banner-desktop.png"),
      fullPage: false,
    });

    // Verify public homepage NEVER displays the update banner while Build B waits.
    const pageB = await ctx.newPage();
    await pageB.goto(`${UPGRADE_ORIGIN_URL}/`);
    await expect(
      pageB.getByRole("heading", { level: 1, name: /You saved it for a reason/i }),
    ).toBeVisible();
    await expect(pageB.getByText(updateNoticeText)).toHaveCount(0);

    // Dismiss on Tab A and verify dismissal persists across ordinary reload for the same waiting version.
    await pageA.getByRole("button", { name: "Dismiss update notice" }).click();
    await expect(pageA.getByText(updateNoticeText)).toHaveCount(0);
    expect(await pageA.evaluate(() => localStorage.getItem("savedue-sw-dismissed-version"))).toBe(
      buildB.buildVersion,
    );
    await pageA.reload();
    await expect(pageA.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    await expect(pageA.getByText(updateNoticeText)).toHaveCount(0);

    // Close all controlled clients so Build B activates naturally and deletes Build A cache (preserving unrelated cache).
    await pageA.close();
    await pageB.close();
    const pageC = await ctx.newPage();
    await pageC.goto(`${UPGRADE_ORIGIN_URL}/`);
    await expect
      .poll(async () => pageC.evaluate(() => caches.keys()), { timeout: 15_000 })
      .toEqual(
        expect.arrayContaining([`savedue-static-${buildB.buildVersion}`, "unrelated-origin-cache"]),
      );
    const finalCaches = await pageC.evaluate(() => caches.keys());
    expect(finalCaches).not.toContain(`savedue-static-${buildA.buildVersion}`);
    expect(finalCaches).toContain("unrelated-origin-cache");

    // Once on Build B, stale dismissed version key is cleared cleanly.
    await expect
      .poll(() => pageC.evaluate(() => localStorage.getItem("savedue-sw-dismissed-version")), {
        timeout: 10_000,
      })
      .toBeNull();

    // Verify failed Build C update (missing precache asset) starts, reaches the
    // terminal `redundant` state, deletes Build C's partial cache, and leaves
    // Build B active & intact alongside the unrelated origin cache.
    const brokenAsset = path.join(upgradeDistDir, "assets", "missing-buildc.js");
    fs.writeFileSync(brokenAsset, "/* build-c-broken */", "utf8");
    const buildC = emitServiceWorker(upgradeDistDir);
    expect(buildC.buildVersion).not.toBe(buildB.buildVersion);
    fs.unlinkSync(brokenAsset); // Server will return 404 for this allowlisted asset during install.

    const failedInstallOutcome = await pageC.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration("/");
      if (!reg) {
        throw new Error("Expected active Build B service worker registration.");
      }
      const activeBefore = reg.active;
      const activeScriptBefore = activeBefore?.scriptURL ?? null;

      let sawUpdateFound = false;

      const installTerminalPromise = new Promise<ServiceWorkerState | "timeout">((resolve) => {
        const timeoutId = window.setTimeout(() => resolve("timeout"), 15_000);
        const onUpdateFound = () => {
          sawUpdateFound = true;
          const installing = reg.installing;
          if (!installing) {
            window.clearTimeout(timeoutId);
            reg.removeEventListener("updatefound", onUpdateFound);
            resolve("timeout");
            return;
          }
          const onStateChange = () => {
            if (installing.state === "redundant" || installing.state === "installed") {
              installing.removeEventListener("statechange", onStateChange);
              reg.removeEventListener("updatefound", onUpdateFound);
              window.clearTimeout(timeoutId);
              resolve(installing.state);
            }
          };
          if (installing.state === "redundant" || installing.state === "installed") {
            reg.removeEventListener("updatefound", onUpdateFound);
            window.clearTimeout(timeoutId);
            resolve(installing.state);
            return;
          }
          installing.addEventListener("statechange", onStateChange);
        };
        reg.addEventListener("updatefound", onUpdateFound);
      });

      await reg.update().catch(() => {});
      const terminalState = await installTerminalPromise;

      return {
        sawUpdateFound,
        terminalState,
        activeScriptBefore,
        activeScriptAfter: reg.active?.scriptURL ?? null,
        hasActiveController: Boolean(navigator.serviceWorker.controller),
      };
    });

    expect(failedInstallOutcome.sawUpdateFound).toBe(true);
    expect(failedInstallOutcome.terminalState).toBe("redundant");
    expect(failedInstallOutcome.activeScriptBefore).not.toBeNull();
    expect(failedInstallOutcome.activeScriptAfter).toBe(failedInstallOutcome.activeScriptBefore);
    expect(failedInstallOutcome.hasActiveController).toBe(true);

    // Confirm Build C's partial cache is deleted after waitUntil() settles,
    // while Build B and unrelated origin caches remain preserved.
    await expect
      .poll(async () => pageC.evaluate(() => caches.keys()), { timeout: 10_000 })
      .not.toContain(`savedue-static-${buildC.buildVersion}`);

    const afterFailedUpdate = await pageC.evaluate(async () => ({
      caches: await caches.keys(),
      hasActiveController: Boolean(navigator.serviceWorker.controller),
    }));
    expect(afterFailedUpdate.hasActiveController).toBe(true);
    expect(afterFailedUpdate.caches).toContain(`savedue-static-${buildB.buildVersion}`);
    expect(afterFailedUpdate.caches).not.toContain(`savedue-static-${buildC.buildVersion}`);
    expect(afterFailedUpdate.caches).toContain("unrelated-origin-cache");

    await ctx.close();
  });
});
