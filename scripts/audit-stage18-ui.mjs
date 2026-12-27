/* global document, window */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { chromium, firefox, webkit } from "playwright";
import {
  assertSameTestDatabaseTarget,
  closeDatabasePool,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestOwnerDatabaseConfig,
  verifyOwnerDatabaseConnection,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import {
  assertHttpStatus,
  assertIsolatedTestTarget,
  buildSanitizedChildEnv,
  getFreePort,
  loadDisallowedDevEnv,
  runWithCleanup,
  stopChild,
  waitForHttp,
  withVerifiedClient,
} from "./stage18-verify-utils.mjs";

const REPO_ROOT = process.cwd();
const SCREENSHOT_DIR = path.join(REPO_ROOT, "docs/stages/stage-18/screenshots");
const DEFAULT_OUT_FILE = path.join(
  REPO_ROOT,
  "docs/stages/stage-18/benchmarks/stage18-r2-ui-audit.json",
);
const VIEWPORT_WIDTHS = [320, 360, 390, 768, 1024, 1280, 1440];

const ERROR_TEXT_RE =
  /unexpected response format|unable to load|could not load|something went wrong|page update available/i;

export function loadValidatedUiAuditConfig(repoRoot = REPO_ROOT, currentEnv = process.env) {
  if (currentEnv.NODE_ENV === "production") {
    throw new Error("Refusing to run audit-stage18-ui when NODE_ENV=production.");
  }
  const testFileEnv = readScopedEnvFile(".env.test", { rootDir: repoRoot });
  const testEnv = { ...testFileEnv, ...currentEnv };
  const disallowedEnv = loadDisallowedDevEnv(repoRoot, currentEnv);

  const appConfig = loadTestDatabaseConfig(testEnv, disallowedEnv);
  const migUrl = loadTestMigrationDatabaseUrl(testEnv, disallowedEnv);
  const ownerConfig = loadTestOwnerDatabaseConfig(testEnv, disallowedEnv);
  assertSameTestDatabaseTarget(appConfig.connectionString, migUrl);

  const appTarget = assertIsolatedTestTarget(
    appConfig.connectionString,
    testEnv,
    "DATABASE_TEST_URL",
  );
  const migTarget = assertIsolatedTestTarget(migUrl, testEnv, "DATABASE_TEST_MIGRATION_URL");
  const ownerTarget = assertIsolatedTestTarget(
    ownerConfig.connectionString,
    testEnv,
    "DATABASE_TEST_OWNER_URL",
  );

  return { appConfig, migUrl, ownerConfig, appTarget, migTarget, ownerTarget };
}

export function evaluateAuditOutcome(report) {
  const failures = [];
  if (!report.allPopulatedVerified) failures.push("Not all routes passed populated verification.");
  if (report.totalAxeViolations > 0) failures.push(`Axe violations: ${report.totalAxeViolations}.`);
  if (report.totalOverflowFailures > 0)
    failures.push(`Viewport overflow failures: ${report.totalOverflowFailures}.`);
  if (report.totalPageErrors > 0) failures.push(`Browser page errors: ${report.totalPageErrors}.`);
  if (
    !report.chunkRecoveryCheck?.recoveryAlertShown ||
    report.chunkRecoveryCheck?.unhandledPageErrors > 0
  ) {
    failures.push("Chunk recovery check failed.");
  }
  for (const [browserName, outcome] of Object.entries(report.crossBrowser ?? {})) {
    if (outcome.status !== "PASS" || outcome.overflow320 || outcome.pageErrors > 0) {
      failures.push(`Cross-browser check failed for ${browserName}: ${outcome.status}.`);
    }
  }
  return { ok: failures.length === 0, failures };
}

async function checkOverflows(page) {
  return page.evaluate(() => {
    const docOverflow =
      document.documentElement.scrollWidth > window.innerWidth + 1
        ? { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }
        : null;
    const internal = [];
    const candidates = document.querySelectorAll(
      "main, section, table, pre, code, [role='region']",
    );
    for (const el of candidates) {
      const style = window.getComputedStyle(el);
      if (style.overflowX === "auto" || style.overflowX === "scroll") continue;
      if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) {
        internal.push({
          tag: el.tagName.toLowerCase(),
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        });
      }
    }
    return {
      docOverflow,
      internalOverflowCount: internal.length,
      internalSample: internal.slice(0, 3),
    };
  });
}

function startSingleOriginProxy(webTargetUrl, apiTargetUrl) {
  const webTarget = new URL(webTargetUrl);
  const apiTarget = new URL(apiTargetUrl);
  const server = http.createServer((req, res) => {
    const reqUrl = req.url ?? "/";
    const isApi = reqUrl === "/api" || reqUrl.startsWith("/api/") || reqUrl.startsWith("/api?");
    const target = isApi ? apiTarget : webTarget;
    const headers = { ...req.headers, host: target.host };
    const proxyReq = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: reqUrl,
        method: req.method,
        headers,
        timeout: 10_000,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(res);
      },
    );
    proxyReq.on("timeout", () => proxyReq.destroy(new Error("Upstream proxy timeout")));
    proxyReq.on("error", (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "text/plain" });
        res.end(`Proxy error: ${err.message}`);
      } else {
        res.end();
      }
    });
    req.pipe(proxyReq);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Failed to bind single-origin proxy port.")));
        return;
      }
      resolve({ server, proxyUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeHttpServer(server) {
  if (!server) return Promise.resolve();
  server.closeAllConnections?.();
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

async function cleanupCreatedUsers(migPool, migIdentity, userIds) {
  if (userIds.length === 0) return;
  await withVerifiedClient(migPool, migIdentity, async (client) => {
    try {
      await client.query("BEGIN");
      for (const uid of userIds) {
        await client.query("SELECT set_config('app.current_user_id', $1, true)", [uid]);
        await client.query("DELETE FROM app.users WHERE id = $1", [uid]);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });
}

async function run() {
  const outFile = process.argv[2] ?? DEFAULT_OUT_FILE;
  loadScopedEnvFile(".env.test");
  const cfg = loadValidatedUiAuditConfig(REPO_ROOT, process.env);

  const migIdentity = {
    expectedDatabase: cfg.migTarget.database,
    expectedRole: cfg.migTarget.username,
    requireRestricted: true,
  };
  const appIdentity = {
    expectedDatabase: cfg.appTarget.database,
    expectedRole: cfg.appTarget.username,
    requireRestricted: true,
  };
  const ownerIdentity = {
    expectedDatabase: cfg.ownerTarget.database,
    expectedRole: cfg.ownerTarget.username,
  };

  const migPool = createDatabasePool(
    {
      connectionString: cfg.migUrl,
      poolMax: 2,
      connectTimeoutMs: 5000,
      queryTimeoutMs: 15000,
      idleTimeoutMs: 10000,
      readinessTimeoutMs: 2000,
    },
    { applicationName: "stage18r2-ui-audit-mig" },
  );
  const appPool = createDatabasePool(
    { ...cfg.appConfig, poolMax: 2 },
    { applicationName: "stage18r2-ui-audit-app" },
  );
  const ownerPool = createDatabasePool(
    { ...cfg.ownerConfig, poolMax: 1 },
    { applicationName: "stage18r2-ui-audit-owner" },
  );

  const runToken = crypto.randomUUID().slice(0, 8);
  const ownerEmail = `s18r2-owner-${runToken}@example.invalid`;
  const longUserEmail = `über-long-synthetic-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-${runToken}@example.invalid`;
  const pass = "maple river lantern quiet cloud";
  const createdUserIds = [];
  let apiProc;
  let webProc;
  let proxyServer = null;
  let activeBrowser = null;
  let outboxDir = null;

  await runWithCleanup(async () => {
    console.log("[audit] Verifying isolated DB identities (migrator, app, owner)...");
    await withVerifiedClient(migPool, migIdentity, async () => {});
    await withVerifiedClient(appPool, appIdentity, async () => {});
    await withVerifiedClient(ownerPool, ownerIdentity, async () => {}, {
      verifyFn: verifyOwnerDatabaseConnection,
    });

    const apiPort = await getFreePort("127.0.0.1");
    const webPort = await getFreePort("127.0.0.1");
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    const previewUrl = `http://127.0.0.1:${webPort}`;
    const startedProxy = await startSingleOriginProxy(previewUrl, apiUrl);
    proxyServer = startedProxy.server;
    const webUrl = startedProxy.proxyUrl;

    outboxDir = path.join(REPO_ROOT, ".tmp", `s18r2-ui-outbox-${runToken}`);
    fs.mkdirSync(outboxDir, { recursive: true });

    const baseApiOverrides = {
      NODE_ENV: "test",
      API_HOST: "127.0.0.1",
      API_PORT: String(apiPort),
      APP_PUBLIC_ORIGIN: webUrl,
      API_PUBLIC_ORIGIN: webUrl,
      BETTER_AUTH_SECRET: crypto.randomBytes(32).toString("hex"),
      DATABASE_URL: cfg.appConfig.connectionString,
      BETA_ALLOWLIST_ENABLED: "false",
      EMAIL_TRANSPORT: "local-outbox",
      EMAIL_OUTBOX_DIR: outboxDir,
      AI_PROVIDER: "disabled",
      REMINDER_EMAIL_TRANSPORT: "disabled",
      LOG_LEVEL: "error",
    };

    console.log(`[audit] Launching isolated Vite preview (${webUrl}) & API (${apiUrl})...`);
    const webSpawnErrRef = { error: null };
    webProc = spawn(
      process.platform === "win32" ? "cmd.exe" : "npx",
      process.platform === "win32"
        ? [
            "/d",
            "/s",
            "/c",
            "npx.cmd",
            "vite",
            "preview",
            "--host",
            "127.0.0.1",
            "--port",
            String(webPort),
            "--strictPort",
          ]
        : ["vite", "preview", "--host", "127.0.0.1", "--port", String(webPort), "--strictPort"],
      {
        cwd: path.join(REPO_ROOT, "apps/web"),
        env: buildSanitizedChildEnv(process.env, {
          API_HOST: "127.0.0.1",
          API_PORT: String(apiPort),
        }),
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    webProc.once("error", (err) => {
      webSpawnErrRef.error = err;
    });
    webProc.stderr?.on("data", (d) => process.stderr.write(`[web:stderr] ${d}`));
    await waitForHttp(previewUrl, {
      proc: webProc,
      spawnErrorRef: webSpawnErrRef,
      label: "web preview",
    });

    const api1SpawnErrRef = { error: null };
    apiProc = spawn("node", ["apps/api/dist/index.js"], {
      cwd: REPO_ROOT,
      env: buildSanitizedChildEnv(process.env, {
        ...baseApiOverrides,
        OWNER_ADMIN_ENABLED: "false",
      }),
      stdio: ["ignore", "ignore", "pipe"],
    });
    apiProc.once("error", (err) => {
      api1SpawnErrRef.error = err;
    });
    apiProc.stderr?.on("data", (d) => process.stderr.write(`[api1:stderr] ${d}`));
    await waitForHttp(`${apiUrl}/ready`, {
      proc: apiProc,
      spawnErrorRef: api1SpawnErrRef,
      label: "API phase 1",
    });

    const regOwner = await fetch(`${apiUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: webUrl },
      body: JSON.stringify({ name: "Stage18 Owner", email: ownerEmail, password: pass }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(regOwner.status, 200, "owner register");

    const ownerUserId = await withVerifiedClient(migPool, migIdentity, async (client) => {
      const r1 = await client.query(
        "UPDATE app.users SET email_verified = true WHERE lower(email) = lower($1) RETURNING id",
        [ownerEmail],
      );
      const uid = r1.rows[0]?.id;
      if (!uid) throw new Error("Failed to locate registered owner user.");
      createdUserIds.push(uid);

      const longId = `s18r2-long-${runToken}`;
      await client.query(
        "INSERT INTO app.users (id, name, email, email_verified, created_at, updated_at) VALUES ($1, 'Long User', $2, false, now(), now())",
        [longId, longUserEmail],
      );
      createdUserIds.push(longId);
      return uid;
    });

    console.log("[audit] Restarting isolated API with OWNER_ADMIN_ENABLED=true...");
    await stopChild(apiProc, { label: "API phase 1" });

    const api2SpawnErrRef = { error: null };
    apiProc = spawn("node", ["apps/api/dist/index.js"], {
      cwd: REPO_ROOT,
      env: buildSanitizedChildEnv(process.env, {
        ...baseApiOverrides,
        DATABASE_OWNER_URL: cfg.ownerConfig.connectionString,
        OWNER_ADMIN_ENABLED: "true",
        OWNER_USER_ID: ownerUserId,
        OWNER_EXPECTED_EMAIL: ownerEmail,
      }),
      stdio: ["ignore", "ignore", "pipe"],
    });
    apiProc.once("error", (err) => {
      api2SpawnErrRef.error = err;
    });
    apiProc.stderr?.on("data", (d) => process.stderr.write(`[api2:stderr] ${d}`));
    await waitForHttp(`${apiUrl}/ready`, {
      proc: apiProc,
      spawnErrorRef: api2SpawnErrRef,
      label: "API phase 2",
    });

    const signIn = await fetch(`${apiUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: webUrl },
      body: JSON.stringify({ email: ownerEmail, password: pass }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(signIn.status, 200, "owner sign-in");
    const setCookies = signIn.headers.getSetCookie();
    const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ");

    const catRes = await fetch(`${apiUrl}/api/categories`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: webUrl, cookie: cookieHeader },
      body: JSON.stringify({ name: "Engineering" }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(catRes.status, 201, "create category");
    const catId = (await catRes.json()).id;

    const tagRes = await fetch(`${apiUrl}/api/tags`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: webUrl, cookie: cookieHeader },
      body: JSON.stringify({ name: "accessibility" }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(tagRes.status, 201, "create tag");
    const tagId = (await tagRes.json()).id;

    const res1 = await fetch(`${apiUrl}/api/resources`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: webUrl, cookie: cookieHeader },
      body: JSON.stringify({
        url: "https://developer.mozilla.org/en-US/docs/Web/Accessibility/Guides/Understanding_WCAG",
        title: "Understanding WCAG 2.2 AA Contrast, Focus & Reflow (日本語テスト)",
        description:
          "Comprehensive practical guide covering keyboard navigation, visible focus rings, and 320px reflow.",
        note: "Verify screen-reader announcement before Stage 19.",
        categoryId: catId,
        tagIds: [tagId],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(res1.status, 201, "create resource 1");
    const res1Body = await res1.json();
    const res1Id = res1Body.id;

    const favRes = await fetch(`${apiUrl}/api/resources/${res1Id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: webUrl, cookie: cookieHeader },
      body: JSON.stringify({ isFavourite: true, expectedVersion: res1Body.version }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(favRes.status, 200, "favourite resource 1");

    const res2 = await fetch(`${apiUrl}/api/resources`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: webUrl, cookie: cookieHeader },
      body: JSON.stringify({
        url: "https://example.invalid/very/long/path/segment/with/documentation/reference/for/responsive/wrapping/check",
        title: "Long URL & Related Resource Suggestion Check",
        categoryId: catId,
        tagIds: [tagId],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(res2.status, 201, "create resource 2");

    await withVerifiedClient(migPool, migIdentity, async (client) => {
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.current_user_id', $1, true)", [ownerUserId]);
        const remIns = await client.query(
          `INSERT INTO app.reminders (id, user_id, resource_id, due_at, scheduled_timezone, status, created_at, updated_at)
             VALUES (gen_random_uuid(), $1, $2, now() + interval '2 days', 'UTC', 'scheduled', now(), now())
             RETURNING id`,
          [ownerUserId, res1Id],
        );
        await client.query(
          `INSERT INTO app.notifications (id, user_id, resource_id, reminder_id, kind, occurrence_key, title, due_at, scheduled_timezone, reminder_version, read_at, created_at)
             VALUES (gen_random_uuid(), $1, $2, $3, 'reminder_due', $4, 'Reminder: Review WCAG 2.2 AA guide', now() + interval '2 days', 'UTC', 1, NULL, now())`,
          [ownerUserId, res1Id, remIns.rows[0].id, `s18r2-notif-${runToken}`],
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    });

    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

    const auditRoutes = [
      { path: "/", auth: false, expectText: "You saved it for a reason", shot: "01-home" },
      {
        path: "/register",
        auth: false,
        expectText: "No ads or third-party trackers",
        shot: "02-register",
      },
      {
        path: "/sign-in",
        auth: false,
        expectText: "Pick up where you left off",
        shot: "03-signin",
      },
      { path: "/forgot-password", auth: false, expectText: "Reset your password" },
      { path: "/verify-email-pending", auth: false, expectText: "Check your inbox" },
      {
        path: "/app/dashboard",
        auth: true,
        expectText: "Understanding WCAG 2.2 AA",
        shot: "04-dashboard",
      },
      { path: "/app", auth: true, expectText: "Understanding WCAG 2.2 AA", shot: "05-library" },
      { path: "/app/resources/new", auth: true, expectText: "Save link" },
      {
        path: `/app/resources/${res1Id}`,
        auth: true,
        expectText: "Verify screen-reader announcement",
        shot: "06-detail",
      },
      { path: "/app/reminders", auth: true, expectText: "Understanding WCAG 2.2 AA" },
      { path: "/app/notifications", auth: true, expectText: "Review WCAG 2.2 AA guide" },
      { path: "/app/categories", auth: true, expectText: "Engineering" },
      { path: "/app/tags", auth: true, expectText: "accessibility" },
      { path: "/settings", auth: true, expectText: "Stage18 Owner" },
      { path: "/settings/profile", auth: true, expectText: "Display name" },
      { path: "/settings/password", auth: true, expectText: "Current password" },
      { path: "/settings/sessions", auth: true, expectText: "Current device" },
      { path: "/settings/delete-account", auth: true, expectText: "Delete account" },
      { path: "/app/owner", auth: true, expectText: "über-long-synthetic-", shot: "07-owner" },
    ];

    activeBrowser = await chromium.launch();
    const routeResults = [];
    let totalOverflowChecks = 0;
    let totalOverflowFailures = 0;
    let totalAxeScans = 0;

    for (const r of auditRoutes) {
      console.log(`[audit:chromium] ${r.path}`);
      const ctx = await activeBrowser.newContext({ viewport: { width: 1440, height: 900 } });
      try {
        if (r.auth) {
          const cookiePairs = setCookies.map((sc) => {
            const [pair] = sc.split(";");
            const idx = pair.indexOf("=");
            return {
              name: pair.slice(0, idx),
              value: pair.slice(idx + 1),
              domain: "127.0.0.1",
              path: "/",
              httpOnly: true,
              sameSite: "Lax",
            };
          });
          await ctx.addCookies(cookiePairs);
        }

        const page = await ctx.newPage();
        const pageErrors = [];
        page.on("pageerror", (err) => pageErrors.push(String(err)));

        await page.goto(`${webUrl}${r.path}`, { waitUntil: "networkidle" });
        await page.getByText(r.expectText).first().waitFor({ timeout: 10_000 });
        await page.waitForTimeout(120);

        const bodyText = await page.evaluate(() => document.body.innerText);
        const hasUnexpectedError = ERROR_TEXT_RE.test(bodyText);
        if (hasUnexpectedError) {
          throw new Error(
            `Populated-state assertion failed on ${r.path}: unexpected error text found!`,
          );
        }

        const axe = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze();
        totalAxeScans += 1;

        if (r.shot) {
          await page.screenshot({
            path: path.join(SCREENSHOT_DIR, `${r.shot}-desktop.png`),
            fullPage: false,
          });
        }

        const overflowReport = {};
        for (const w of VIEWPORT_WIDTHS) {
          await page.setViewportSize({ width: w, height: 900 });
          await page.waitForTimeout(60);
          totalOverflowChecks += 1;
          const ov = await checkOverflows(page);
          if (ov.docOverflow || ov.internalOverflowCount > 0) {
            overflowReport[w] = ov;
            totalOverflowFailures += 1;
          }
          if (r.shot && w === 390) {
            await page.screenshot({
              path: path.join(SCREENSHOT_DIR, `${r.shot}-mobile.png`),
              fullPage: false,
            });
          }
          if (r.shot === "07-owner" && w === 320) {
            await page.screenshot({
              path: path.join(SCREENSHOT_DIR, "07-owner-mobile-320.png"),
              fullPage: false,
            });
            // Scroll directly to the visible registered-accounts directory entry (skipping hidden desktop table on 320px).
            const emailCandidates = await page.getByText("über-long-synthetic-").all();
            let visibleEmailLocator = null;
            for (const candidate of emailCandidates) {
              if (await candidate.isVisible()) {
                visibleEmailLocator = candidate;
                break;
              }
            }
            if (!visibleEmailLocator) {
              throw new Error(
                "Long Unicode email is not visible in the 320px owner directory view.",
              );
            }
            await visibleEmailLocator.scrollIntoViewIfNeeded();
            await page.waitForTimeout(80);
            await page.screenshot({
              path: path.join(SCREENSHOT_DIR, "07-owner-directory-mobile-320.png"),
              fullPage: false,
            });
          }
        }

        routeResults.push({
          path: r.path,
          populatedContentVerified: true,
          unexpectedErrorText: false,
          pageErrors: pageErrors.length,
          pageErrorSamples: pageErrors.slice(0, 3),
          axeViolations: axe.violations.map((v) => ({
            id: v.id,
            impact: v.impact,
            count: v.nodes.length,
          })),
          overflows: overflowReport,
        });
      } finally {
        await ctx.close();
      }
    }

    // Chunk-load recovery check (single reload guard already set -> bounded alert, zero unhandled errors).
    console.log("[audit:chromium] chunk recovery check");
    const chunkCtx = await activeBrowser.newContext({ viewport: { width: 1280, height: 800 } });
    let chunkCheck;
    try {
      const chunkPage = await chunkCtx.newPage();
      const chunkErrors = [];
      chunkPage.on("pageerror", (e) => chunkErrors.push(String(e)));
      await chunkPage.addInitScript(() => {
        window.sessionStorage.setItem("savedue:chunk-reload-attempted", "1");
      });
      await chunkPage.route("**/assets/PublicPages-*.js", (route) => route.abort("failed"));
      await chunkPage.goto(`${webUrl}/register`, { waitUntil: "domcontentloaded" });
      await chunkPage.getByRole("alert").waitFor({ timeout: 8_000 });
      const chunkAlertText = await chunkPage.getByRole("alert").innerText();
      chunkCheck = {
        recoveryAlertShown: /Page update available/i.test(chunkAlertText),
        unhandledPageErrors: chunkErrors.length,
      };
    } finally {
      await chunkCtx.close();
    }
    await activeBrowser.close();
    activeBrowser = null;

    // Sequential cross-browser verification including REAL authenticated navigation.
    const crossBrowser = {};
    for (const [name, launcher] of [
      ["chromium", chromium],
      ["firefox", firefox],
      ["webkit", webkit],
    ]) {
      console.log(`[audit:cross-browser] ${name} (public + authenticated dashboard/owner)...`);
      let b = null;
      try {
        b = await launcher.launch();
        activeBrowser = b;
        const ctx = await b.newContext({
          viewport: { width: 1280, height: 800 },
          reducedMotion: "reduce",
        });
        try {
          const page = await ctx.newPage();
          const errors = [];
          page.on("pageerror", (err) => errors.push(String(err)));

          await page.goto(`${webUrl}/`, { waitUntil: "networkidle" });
          await page
            .getByRole("heading", { level: 1, name: /You saved it for a reason/i })
            .waitFor({ timeout: 10_000 });

          await page.goto(`${webUrl}/register`, { waitUntil: "networkidle" });
          await page
            .getByRole("heading", { level: 1, name: "Create your account" })
            .waitFor({ timeout: 10_000 });

          // Sign in via real UI so session cookies work identically across all 3 engines.
          await page.goto(`${webUrl}/sign-in`, { waitUntil: "networkidle" });
          await page.getByLabel("Email address").fill(ownerEmail);
          await page.getByLabel("Password", { exact: true }).fill(pass);
          await page.getByRole("button", { name: "Sign in" }).click();
          await page.getByText("Understanding WCAG 2.2 AA").first().waitFor({ timeout: 12_000 });
          const dashOv320 = await (async () => {
            await page.setViewportSize({ width: 320, height: 800 });
            await page.waitForTimeout(80);
            return checkOverflows(page);
          })();

          await page.setViewportSize({ width: 1280, height: 800 });
          await page.goto(`${webUrl}/app/owner`, { waitUntil: "networkidle" });
          await page.getByText("über-long-synthetic-").first().waitFor({ timeout: 10_000 });
          await page.setViewportSize({ width: 320, height: 800 });
          await page.waitForTimeout(80);
          const ownerOv320 = await checkOverflows(page);

          const hasOverflow320 =
            dashOv320.docOverflow !== null ||
            dashOv320.internalOverflowCount > 0 ||
            ownerOv320.docOverflow !== null ||
            ownerOv320.internalOverflowCount > 0;

          crossBrowser[name] = {
            status: !hasOverflow320 && errors.length === 0 ? "PASS" : "FAIL",
            homeAndRegisterLoaded: true,
            authenticatedDashboardAndOwnerVerified: true,
            overflow320: hasOverflow320,
            pageErrors: errors.length,
          };
        } finally {
          await ctx.close();
        }
      } catch (err) {
        crossBrowser[name] = {
          status: "FAIL",
          homeAndRegisterLoaded: false,
          authenticatedDashboardAndOwnerVerified: false,
          overflow320: false,
          pageErrors: 0,
          error: String(err).slice(0, 300),
        };
      } finally {
        if (b) {
          await b.close();
          if (activeBrowser === b) activeBrowser = null;
        }
      }
    }

    const report = {
      capturedAt: new Date().toISOString(),
      totalRoutesAudited: routeResults.length,
      totalAxeScans,
      totalOverflowChecks,
      totalOverflowFailures,
      allPopulatedVerified: routeResults.every(
        (x) => x.populatedContentVerified && !x.unexpectedErrorText,
      ),
      totalAxeViolations: routeResults.reduce((s, x) => s + x.axeViolations.length, 0),
      totalOverflowRoutes: routeResults.filter((x) => Object.keys(x.overflows).length > 0).length,
      totalPageErrors: routeResults.reduce((s, x) => s + x.pageErrors, 0),
      chunkRecoveryCheck: chunkCheck,
      crossBrowser,
      routes: routeResults,
    };

    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
    console.log("[audit] Saved report:", outFile);

    const outcome = evaluateAuditOutcome(report);
    if (!outcome.ok) {
      throw new Error(`UI audit failed: ${outcome.failures.join(" | ")}`);
    }
  }, [
    {
      name: "close_active_browser",
      fn: async () => {
        if (activeBrowser) {
          await activeBrowser.close();
          activeBrowser = null;
        }
      },
    },
    { name: "close_proxy_server", fn: () => closeHttpServer(proxyServer) },
    { name: "stop_api", fn: () => stopChild(apiProc, { label: "UI audit API" }) },
    { name: "stop_web", fn: () => stopChild(webProc, { label: "UI audit web preview" }) },
    {
      name: "remove_outbox_dir",
      fn: () => {
        if (outboxDir) fs.rmSync(outboxDir, { recursive: true, force: true });
      },
    },
    {
      name: "cleanup_created_users",
      fn: () => cleanupCreatedUsers(migPool, migIdentity, createdUserIds),
    },
    { name: "close_owner_pool", fn: () => closeDatabasePool(ownerPool) },
    { name: "close_app_pool", fn: () => closeDatabasePool(appPool) },
    { name: "close_mig_pool", fn: () => closeDatabasePool(migPool) },
  ]);
  console.log("[audit] Completed cleanly.");
}

const isMain =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  await run();
}
