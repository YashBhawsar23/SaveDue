import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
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
import type { Pool } from "pg";
import { createVerifiedTestDbGuard } from "../support/verified-test-db.js";

loadScopedEnvFile(".env.test");
const devEnvCheck: NodeJS.ProcessEnv = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...process.env,
};
const testDbConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const testMigrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testDbConfig.connectionString, testMigrationUrl);

const expectedTestTarget = parseEffectiveConnectionTarget(testDbConfig.connectionString);
const expectedMigTarget = parseEffectiveConnectionTarget(testMigrationUrl);

const API_URL = "http://127.0.0.1:3001";
const WEB_URL = "http://127.0.0.1:5173";
const SCREENSHOTS_DIR = path.resolve("docs/stages/stage-07/screenshots");

const PASS_A = "cedar harbor lantern quiet pine";
const PASS_B = "amber meadow compass silver rain";

let pool: Pool;
let apiProc: ChildProcess | undefined;
let webProc: ChildProcess | undefined;
let outboxDir: string | undefined;
const dbGuard = createVerifiedTestDbGuard();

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

function readLatestOutboxLink(email: string, kind: "email_verification"): string {
  if (!outboxDir) throw new Error("Outbox not initialised.");
  const files = fs
    .readdirSync(outboxDir)
    .filter((f) => f.endsWith(".json") && f.includes(kind))
    .sort()
    .reverse();
  for (const file of files) {
    const msg = JSON.parse(fs.readFileSync(path.join(outboxDir, file), "utf8")) as {
      to: string;
      actionUrl?: string;
    };
    if (msg.to.toLowerCase() === email.toLowerCase() && msg.actionUrl) return msg.actionUrl;
  }
  throw new Error(`No outbox ${kind} message for ${email}`);
}

async function waitForOutboxLink(email: string, timeoutMs = 8000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      return readLatestOutboxLink(email, "email_verification");
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  return readLatestOutboxLink(email, "email_verification");
}

async function expectNoSeriousAxe(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  const severe = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    severe,
    `Axe violations on ${label}: ${JSON.stringify(severe.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })))}`,
  ).toEqual([]);
}

async function expectNoOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow, `Horizontal overflow: ${label}`).toBe(false);
}

async function wipeTestData() {
  dbGuard.assertVerified();
  await pool.query("DELETE FROM app.rate_limits");
  await pool.query("DELETE FROM app.verifications");
  await pool.query("DELETE FROM app.sessions");
  await pool.query("DELETE FROM app.accounts");
  await pool.query("DELETE FROM app.users");
}

async function registerVerifyAndSignIn(page: Page, name: string, email: string, password: string) {
  await page.goto("/register");
  await page.getByLabel(/Display name/).fill(name);
  await page.getByLabel(/Email address/).fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeVisible();
  const verifyLink = await waitForOutboxLink(email);
  await page.goto(verifyLink);
  await expect(page.getByRole("heading", { level: 1, name: "Email verified" })).toBeVisible();
  await page.goto("/sign-in");
  await page.getByLabel(/Email address/).fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

test.beforeAll(async () => {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-s7-e2e-outbox-"));

  const acquired = await dbGuard.verifyAndAcquire({
    createRuntimePool: () => createDatabasePool(testDbConfig, { applicationName: "sr-s7-e2e" }),
    createMigrationPool: () =>
      createDatabasePool(
        { ...testDbConfig, connectionString: testMigrationUrl },
        { applicationName: "sr-s7-e2e-mig" },
      ),
    expectedRuntime: expectedTestTarget,
    expectedMigration: expectedMigTarget,
    verifyIdentity: verifyConnectedDatabaseIdentity,
    closePool: closeDatabasePool,
  });
  pool = acquired.runtimePool;
  await runMigrationsUp({ databaseUrl: testMigrationUrl });
  await wipeTestData();

  const secret =
    process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32
      ? process.env.BETTER_AUTH_SECRET
      : "stage07_e2e_ephemeral_secret_with_entropy_123456";

  apiProc = spawn(process.execPath, ["apps/api/dist/index.js"], {
    cwd: process.cwd(),
    detached: process.platform !== "win32",
    stdio: "ignore",
    env: {
      ...process.env,
      NODE_ENV: "development",
      LOG_LEVEL: "silent",
      API_HOST: "127.0.0.1",
      API_PORT: "3001",
      DATABASE_URL: testDbConfig.connectionString,
      BETTER_AUTH_SECRET: secret,
      APP_PUBLIC_ORIGIN: WEB_URL,
      API_PUBLIC_ORIGIN: WEB_URL,
      EMAIL_TRANSPORT: "local-outbox",
      EMAIL_OUTBOX_DIR: outboxDir,
      AUTH_RATE_LIMIT_SIGN_IN_MAX: "40",
      AUTH_RATE_LIMIT_REGISTER_MAX: "40",
      AUTH_RATE_LIMIT_EMAIL_MAX: "20",
    },
  });

  webProc = spawn(
    process.platform === "win32" ? "cmd.exe" : "npx",
    process.platform === "win32"
      ? ["/c", "npm run dev --workspace=@saved-resources/web -- --port 5173 --strictPort"]
      : ["vite", "--port", "5173", "--strictPort"],
    {
      cwd: process.platform === "win32" ? process.cwd() : path.resolve("apps/web"),
      detached: process.platform !== "win32",
      stdio: "ignore",
      env: { ...process.env, API_HOST: "127.0.0.1", API_PORT: "3001" },
    },
  );

  await waitForHttp(`${API_URL}/ready`);
  await waitForHttp(`${WEB_URL}/`);
});

test.afterAll(async () => {
  await dbGuard.cleanup({
    closeResources: async () => {
      await Promise.allSettled([stopChild(webProc), stopChild(apiProc)]);
      if (outboxDir) fs.rmSync(outboxDir, { recursive: true, force: true });
    },
    destructiveCleanup: wipeTestData,
  });
});

test("Stage 07 end-to-end search, filters, sorting, URL state, isolation, mobile & axe", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const emailA = `s7-a-${Date.now()}@example.invalid`;
  const emailB = `s7-b-${Date.now()}@example.invalid`;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();

  await registerVerifyAndSignIn(page, "Alice Search", emailA, PASS_A);

  // Create category & tags
  await page.getByRole("link", { name: "Categories" }).click();
  await page.getByLabel("New category").fill("Architecture");
  await page.getByRole("button", { name: "Add category" }).click();
  await expect(page.getByText("Architecture", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Tags" }).click();
  await page.getByLabel("New tag").fill("deep-dive");
  await page.getByRole("button", { name: "Add tag" }).click();
  await expect(page.getByText("deep-dive", { exact: true })).toBeVisible();

  // Save 2 rich resources
  await page.getByRole("link", { name: "Save link" }).first().click();
  await page.getByLabel(/Link URL/).fill("https://owasp.org/www-community/attacks/csrf");
  await page.getByRole("button", { name: /Add title, note, category or tags/i }).click();
  await page.getByLabel(/^Title/).fill("OWASP CSRF Prevention");
  await page.getByLabel(/^Description/).fill("Cross-site request forgery defence guide.");
  await page.getByLabel(/^Category/).selectOption({ label: "Architecture" });
  await page.getByRole("checkbox", { name: "deep-dive" }).check();
  await page.getByLabel(/^Private note/).fill("NeedleInAliceNote review samesite rules.");
  await page.getByRole("button", { name: "Save link" }).click();
  await expect(page.getByText("Link saved to your library")).toBeVisible();

  await page.getByRole("button", { name: "Save another" }).click();
  await page.getByLabel(/Link URL/).fill("https://www.postgresql.org/docs/current/textsearch.html");
  await page.getByLabel(/^Title/).fill("PostgreSQL Full-Text Search");
  await page.getByLabel(/^Description/).fill("Native tsvector and plainto_tsquery docs.");
  await page.getByRole("button", { name: "Save link" }).click();
  await expect(page.getByText("Link saved to your library")).toBeVisible();

  await page.getByRole("link", { name: "Go to Library" }).click();
  await expect(page.getByText("OWASP CSRF Prevention")).toBeVisible();
  await expect(page.getByText("PostgreSQL Full-Text Search")).toBeVisible();

  // Search by private note only (note body itself must NOT be displayed in list!)
  const searchBox = page.getByLabel("Search saved links");
  await searchBox.fill("NeedleInAliceNote");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("OWASP CSRF Prevention")).toBeVisible();
  await expect(page.getByText("PostgreSQL Full-Text Search")).toHaveCount(0);
  await expect(page.getByText("review samesite rules.")).toHaveCount(0);
  await expectNoSeriousAxe(page, "search-results-desktop");
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "01-desktop-search-results.png") });

  // Clear search and test URL search by path
  await page.getByRole("button", { name: "Clear search" }).click();
  await searchBox.fill("postgresql.org/docs");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("PostgreSQL Full-Text Search")).toBeVisible();
  await expect(page.getByText("OWASP CSRF Prevention")).toHaveCount(0);

  // Open desktop filter panel: Category + Tag + screenshots
  await page.getByRole("button", { name: "Clear search" }).click();
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByLabel("Category").selectOption({ label: "Architecture" });
  await page.getByRole("checkbox", { name: "deep-dive" }).check();
  await expect(page.getByText("OWASP CSRF Prevention")).toBeVisible();
  await expect(page.getByText("PostgreSQL Full-Text Search")).toHaveCount(0);
  await expectNoSeriousAxe(page, "combined-filters-desktop");
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "02-combined-filters-desktop.png") });
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "04-category-tag-filter.png") });

  // Date filter screenshot (today's date)
  const today = new Date().toISOString().slice(0, 10);
  await page.getByLabel("Saved from").fill(today);
  await page.getByLabel("Saved to").fill(today);
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "05-date-filter-desktop.png") });

  // Reload restores URL filter state cleanly
  const filteredUrl = page.url();
  await page.reload();
  await expect(page.getByText("OWASP CSRF Prevention")).toBeVisible();
  expect(page.url()).toBe(filteredUrl);

  // Selection cleared when filter changes (hidden item never targeted by bulk!)
  await page.getByRole("checkbox", { name: "Select OWASP CSRF Prevention" }).check();
  await expect(page.getByText("1 selected", { exact: true })).toBeVisible();
  await searchBox.fill("definitelynomatchxyz");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("No links match your search or filters")).toBeVisible();
  await expect(page.getByText("1 selected")).toHaveCount(0);
  await expectNoSeriousAxe(page, "no-match-state");
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "03-no-match-state.png") });

  // Clear all filters & test sort
  await page.getByRole("button", { name: "Clear search and filters" }).click();
  await page.getByLabel("Sort links").selectOption("title-asc");
  await expect(page.getByText("OWASP CSRF Prevention")).toBeVisible();
  await expect(page.getByText("PostgreSQL Full-Text Search")).toBeVisible();

  // Keyboard focus screenshot on search input
  await searchBox.focus();
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "08-keyboard-focus.png") });

  // Edit a resource so search membership changes immediately
  await page.getByRole("link", { name: "OWASP CSRF Prevention", exact: true }).click();
  await page.getByRole("link", { name: "Edit" }).first().click();
  await page.getByLabel(/^Title/).fill("OWASP CSRF Defence Updated");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "OWASP CSRF Defence Updated" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await page.getByLabel("Search saved links").fill("Defence Updated");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("OWASP CSRF Defence Updated")).toBeVisible();
  await expect(page.getByText("PostgreSQL Full-Text Search")).toHaveCount(0);

  // Back / Forward search navigation within same session
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page.getByText("PostgreSQL Full-Text Search")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/Defence/);
  await expect(page.getByText("OWASP CSRF Defence Updated")).toBeVisible();
  await expect(page.getByText("PostgreSQL Full-Text Search")).toHaveCount(0);
  await page.goForward();
  await expect(page.getByText("PostgreSQL Full-Text Search")).toBeVisible();

  // Tag rename updates previously cached search immediately on Back navigation
  await page.getByLabel("Search saved links").fill("deep-dive");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("OWASP CSRF Defence Updated")).toBeVisible();

  await page.getByRole("link", { name: "Tags" }).click();
  await page.getByRole("button", { name: "Rename deep-dive" }).click();
  await page.getByLabel("New name for deep-dive").fill("security-audit");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("security-audit", { exact: true })).toBeVisible();

  // Browser Back returns to same-session cached ?q=deep-dive — must immediately show no match!
  await page.goBack();
  await expect(page).toHaveURL(/q=deep-dive/);
  await expect(page.getByText("No links match your search or filters")).toBeVisible();

  await page.getByLabel("Search saved links").fill("security-audit");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("OWASP CSRF Defence Updated")).toBeVisible();

  // Seed 26 extra resources via Alice's live session API to verify real page-2 pagination + sort/filter reset
  await page.evaluate(async () => {
    for (let i = 1; i <= 26; i += 1) {
      await fetch("/api/resources", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: `https://pagination-e2e.example.com/item-${i}`,
          title: `Pagination Item ${String(i).padStart(2, "0")}`,
        }),
      });
    }
  });
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect(page.getByRole("button", { name: "Load more" })).toBeVisible();
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(page.getByText("28 links shown")).toBeVisible();
  // Changing sort after loading page 2 resets pagination cleanly to first page
  await page.getByLabel("Sort links").selectOption("oldest");
  await expect(page.getByRole("button", { name: "Load more" })).toBeVisible();
  await expect(page.getByText(/25 shown \(more available\)/)).toBeVisible();

  // Responsive viewport checks + mobile filter modal + screenshots
  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
    [768, 1024],
    [390, 844],
    [320, 568],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expectNoOverflow(page, `search-library-${width}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "07-mobile-search-results.png") });
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Filter links" })).toBeVisible();
  await expectNoSeriousAxe(page, "mobile-filter-dialog");
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "06-mobile-filter-dialog.png") });
  await page.keyboard.press("Escape");

  // Account switch isolation check in the SAME tab (sign out Alice -> sign in Bob -> press Back)
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByLabel("Search saved links").fill("NeedleInAliceNote");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("OWASP CSRF Defence Updated")).toBeVisible();

  await page.getByRole("link", { name: "Account Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();

  await registerVerifyAndSignIn(page, "Bob Search", emailB, PASS_B);
  // Real browser Back/history check: navigate back across Bob's sign-in history (incl. Dashboard -> Library) to Alice's old `/app?q=NeedleInAliceNote`
  await page.evaluate(() => window.history.go(-5));
  // Wait for any client history-scope guard redirect: Alice's query must NOT remain in Bob's Library
  await expect(page).not.toHaveURL(/NeedleInAliceNote/);
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await page.getByLabel("Search saved links").fill("NeedleInAliceNote");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("No links match your search or filters")).toBeVisible();
  await expect(page.getByText("OWASP CSRF Defence Updated")).toHaveCount(0);
  await ctx.close();
});
