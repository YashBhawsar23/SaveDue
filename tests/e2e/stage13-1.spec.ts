import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const APP_URL = "http://127.0.0.1:5173";
const SCREENSHOTS_DIR = path.resolve("docs/stages/stage-13-1/screenshots");
const REQUIRED_WIDTHS = [320, 360, 390, 430, 768, 1024, 1100, 1280, 1440, 1920] as const;

let webProc: ChildProcess | undefined;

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

async function expectNoSeriousAxe(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const severe = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    severe.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
    `Axe violations on ${label}`,
  ).toEqual([]);
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow, `Horizontal overflow at ${label}`).toBe(false);
}

function expectedHeroLayoutForWidth(width: number): {
  layoutMode: "mobile" | "compact-desktop" | "wide-desktop";
  cardCount: 6 | 10;
} {
  if (width >= 1280) return { layoutMode: "wide-desktop", cardCount: 10 };
  if (width >= 1024) return { layoutMode: "compact-desktop", cardCount: 10 };
  return { layoutMode: "mobile", cardCount: 6 };
}

/**
 * Deterministically waits (without arbitrary sleeps) until React commits the expected
 * responsive hero layout mode, exact card count (6 mobile / 10 desktop), and any in-flight
 * WAAPI animations have settled.
 */
async function waitForHeroLayoutAndSettlement(
  page: Page,
  width: number,
  label: string,
  timeoutMs = 5_000,
) {
  const expected = expectedHeroLayoutForWidth(width);
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const canvas = document.querySelector<HTMLElement>("[data-hero-canvas]");
          if (!canvas) {
            return { layoutMode: null, cardCount: 0, runningAnimations: -1 };
          }
          const cards = Array.from(canvas.querySelectorAll<HTMLElement>("[data-card-id]"));
          const runningAnimations = cards.reduce(
            (sum, card) =>
              sum +
              card
                .getAnimations()
                .filter((anim) => anim.playState === "running" || anim.playState === "pending")
                .length,
            0,
          );
          return {
            layoutMode: canvas.dataset.heroLayout ?? null,
            cardCount: cards.length,
            runningAnimations,
          };
        }),
      {
        timeout: timeoutMs,
        message: `Hero layout did not settle at ${label} (expected ${expected.layoutMode} with ${expected.cardCount} cards)`,
      },
    )
    .toEqual({
      layoutMode: expected.layoutMode,
      cardCount: expected.cardCount,
      runningAnimations: 0,
    });
}

/** Verifies every hero card fits inside its canvas container without severe overlap. */
async function expectHealthyHeroCardGeometry(
  page: Page,
  label: string,
  expectedCardCount?: number,
) {
  const report = await page.evaluate((expectedCount) => {
    const canvas = document.querySelector<HTMLElement>("[data-hero-canvas]");
    if (!canvas) return { ok: false, reason: "Missing [data-hero-canvas]" };
    const canvasRect = canvas.getBoundingClientRect();
    const cards = Array.from(canvas.querySelectorAll<HTMLElement>("[data-card-id]"));
    if (cards.length === 0) return { ok: false, reason: "No hero cards found" };
    if (expectedCount !== undefined && cards.length !== expectedCount) {
      return {
        ok: false,
        reason: `Expected ${expectedCount} hero cards, found ${cards.length} (layout=${canvas.dataset.heroLayout ?? "unknown"})`,
      };
    }

    const issues: string[] = [];
    const rects = cards.map((card) => ({
      id: card.dataset.cardId ?? "unknown",
      rect: card.getBoundingClientRect(),
    }));

    for (const item of rects) {
      if (item.rect.right > canvasRect.right + 16) {
        issues.push(`${item.id} overflows canvas right (${item.rect.right} > ${canvasRect.right})`);
      }
      if (item.rect.left < canvasRect.left - 16) {
        issues.push(`${item.id} overflows canvas left (${item.rect.left} < ${canvasRect.left})`);
      }
      if (item.rect.width < 110) {
        issues.push(`${item.id} too narrow (${item.rect.width}px)`);
      }
    }

    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!.rect;
        const b = rects[j]!.rect;
        const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        const overlapArea = ix * iy;
        const minArea = Math.min(a.width * a.height, b.width * b.height);
        if (minArea > 0 && overlapArea / minArea > 0.12) {
          issues.push(
            `Overlap between ${rects[i]!.id} and ${rects[j]!.id} (${Math.round((overlapArea / minArea) * 100)}%)`,
          );
        }
      }
    }

    return { ok: issues.length === 0, reason: issues.join("; ") };
  }, expectedCardCount);
  expect(report.ok, `Hero card geometry failed at ${label}: ${report.reason}`).toBe(true);
}

test.describe("Stage 13.1-R — Official interactive homepage E2E, geometry, axe & 10 screenshots", () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
    webProc = spawn(
      process.platform === "win32" ? "cmd.exe" : "npx",
      process.platform === "win32"
        ? ["/c", "npm run dev --workspace=@saved-resources/web -- --port 5173 --strictPort"]
        : ["vite", "--port", "5173", "--strictPort"],
      {
        cwd: process.platform === "win32" ? process.cwd() : path.resolve("apps/web"),
        detached: process.platform !== "win32",
        stdio: "ignore",
      },
    );
    await waitForHttp(`${APP_URL}/`);
  });

  test.afterAll(async () => {
    await stopChild(webProc);
  });

  test("verifies hero geometry (10 widths + landscape), FLIP, drawer focus trap & portal, playground, axe (7 states) & 10 screenshots", async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    const unexpectedApiCalls: string[] = [];
    page.on("request", (req) => {
      const url = req.url();
      if (url.includes("/api/") && !url.endsWith("/api/me")) {
        unexpectedApiCalls.push(url);
      }
    });

    await page.route("**/api/me", (route) =>
      route.fulfill({ status: 401, contentType: "application/json", body: "{}" }),
    );

    await page.goto(`${APP_URL}/`);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: /You saved it for a reason\. Do you remember why\?/i,
      }),
    ).toBeVisible();
    await expect(page).toHaveTitle(/SaveDue — Save What Matters\. Revisit When It Counts\./);

    // 1. Desktop scattered hero (1440px) + full desktop page
    await waitForHeroLayoutAndSettlement(page, 1440, "desktop-1440-scattered");
    await expectHealthyHeroCardGeometry(page, "desktop-1440-scattered", 10);
    await expectNoSeriousAxe(page, "home-desktop-scattered");
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "01-desktop-hero-scattered.png"),
      fullPage: false,
    });
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "03-desktop-full-page.png"),
      fullPage: true,
    });

    // 2. Desktop organised hero (1440px) + selected details axe check
    await page.getByRole("button", { name: "Organise my links" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: /There\. Everything has a home\./i }),
    ).toBeVisible();
    await page.waitForTimeout(650);
    await expectNoSeriousAxe(page, "home-desktop-organised");
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "02-desktop-hero-organised.png"),
      fullPage: false,
    });

    await page.locator('[data-card-id="res-frontend-role"]').click();
    await expect(page.getByText(/Sample fixture details/i)).toBeVisible();
    await expectNoSeriousAxe(page, "home-desktop-organised-details");

    // Reverse cleanly
    await page.getByRole("button", { name: "Make a mess again" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: /You saved it for a reason/i }),
    ).toBeVisible();
    await page.waitForTimeout(600);

    // 3. Intermediate desktop hero (1024px) screenshot + geometry check
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await waitForHeroLayoutAndSettlement(page, 1024, "desktop-1024-scattered");
    await expectHealthyHeroCardGeometry(page, "desktop-1024-scattered", 10);
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "08-desktop-hero-1024.png"),
      fullPage: false,
    });

    // 4. Playground screenshot, interaction & axe check
    await page.setViewportSize({ width: 1440, height: 900 });
    const playground = page.getByRole("region", { name: /Meet your smarter library/i });
    await page.evaluate(() => {
      document
        .getElementById("playground")
        ?.scrollIntoView({ behavior: "instant", block: "start" });
    });
    await playground.getByLabel("Sample link URL").fill("https://example.org/playwright-demo");
    await playground.getByRole("button", { name: "Add sample" }).click();
    await expect(playground.getByText(/Added locally to the interactive demo/i)).toBeVisible();
    await page.evaluate(() => {
      document
        .getElementById("playground")
        ?.scrollIntoView({ behavior: "instant", block: "start" });
    });
    await page.waitForTimeout(100);
    await expectNoSeriousAxe(page, "home-playground");
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "06-desktop-playground-interaction.png"),
      fullPage: false,
    });

    // 5. Responsive overflow & hero card geometry sweep across all 10 required widths + landscape
    for (const w of REQUIRED_WIDTHS) {
      const expected = expectedHeroLayoutForWidth(w);
      await page.setViewportSize({ width: w, height: w <= 430 ? 844 : 900 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await waitForHeroLayoutAndSettlement(page, w, `width-${w}`);
      await expectNoHorizontalOverflow(page, `width-${w}`);
      await expectHealthyHeroCardGeometry(page, `width-${w}`, expected.cardCount);
    }
    await page.setViewportSize({ width: 844, height: 390 });
    await waitForHeroLayoutAndSettlement(page, 844, "landscape-844x390");
    await expectNoHorizontalOverflow(page, "landscape-844x390");
    await expectHealthyHeroCardGeometry(page, "landscape-844x390", 6);

    // 6. Fresh initial mobile state screenshots (full page, scattered, organised, drawer OPEN)
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mPage = await mobileCtx.newPage();
    await mPage.route("**/api/me", (route) =>
      route.fulfill({ status: 401, contentType: "application/json", body: "{}" }),
    );
    await mPage.goto(`${APP_URL}/`);
    await expectNoSeriousAxe(mPage, "home-mobile-390");
    await mPage.screenshot({
      path: path.join(SCREENSHOTS_DIR, "04-mobile-full-page.png"),
      fullPage: true,
    });
    await mPage.screenshot({
      path: path.join(SCREENSHOTS_DIR, "09-mobile-hero-scattered.png"),
      fullPage: false,
    });

    // Mobile drawer focus containment, portal full-viewport height, axe while OPEN, Escape restore
    const opener = mPage.getByRole("button", { name: "Open navigation menu" });
    await opener.click();
    const drawer = mPage.getByRole("dialog", { name: "Navigation menu" });
    await expect(drawer).toBeVisible();
    const drawerRect = await drawer.boundingBox();
    expect(drawerRect && drawerRect.height >= 800, "Drawer must cover full mobile viewport").toBe(
      true,
    );
    const rootIsInert = await mPage.evaluate(() =>
      Boolean(document.getElementById("root")?.hasAttribute("inert")),
    );
    expect(rootIsInert).toBe(true);
    await expectNoSeriousAxe(mPage, "home-mobile-drawer-open");
    await mPage.screenshot({
      path: path.join(SCREENSHOTS_DIR, "10-mobile-nav-drawer-open.png"),
      fullPage: false,
    });

    // Tab forward past last element wraps back inside drawer
    for (let i = 0; i < 8; i++) {
      await mPage.keyboard.press("Tab");
      const inside = await mPage.evaluate(() => {
        const d = document.getElementById("home-mobile-menu");
        return Boolean(d && d.contains(document.activeElement));
      });
      expect(inside, `Focus escaped drawer on Tab step ${i}`).toBe(true);
    }

    // Escape closes drawer and restores focus to opener
    await mPage.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(opener).toBeFocused();

    // Selecting a section link closes drawer and focuses destination section heading
    await opener.click();
    await expect(drawer).toBeVisible();
    await drawer.getByRole("link", { name: "FAQ" }).click();
    await expect(drawer).toHaveCount(0);
    await mPage.waitForTimeout(150);
    const focusedId = await mPage.evaluate(() => document.activeElement?.id ?? "");
    expect(focusedId).toBe("faq-heading");

    // Organised mobile hero screenshot
    await mPage.evaluate(() => window.scrollTo(0, 0));
    await mPage.getByRole("button", { name: "Organise my links" }).click();
    await expect(
      mPage.getByRole("heading", { level: 1, name: /There\. Everything has a home\./i }),
    ).toBeVisible();
    await mPage.waitForTimeout(450);
    await mPage.screenshot({
      path: path.join(SCREENSHOTS_DIR, "05-mobile-hero-organised.png"),
      fullPage: false,
    });
    await mobileCtx.close();

    // 7. Reduced-motion mode check + marquee control hidden + axe + screenshot
    const rmContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
    });
    const rmPage = await rmContext.newPage();
    await rmPage.route("**/api/me", (route) =>
      route.fulfill({ status: 401, contentType: "application/json", body: "{}" }),
    );
    await rmPage.goto(`${APP_URL}/`);
    const marqueeAnim = await rmPage.evaluate(() => {
      const el = document.querySelector(".sd-marquee-track");
      return el ? getComputedStyle(el).animationName : "none";
    });
    expect(marqueeAnim).toBe("none");
    await expect(
      rmPage.getByRole("button", { name: /Pause scrolling|Resume scrolling/i }),
    ).toHaveCount(0);
    await expectNoSeriousAxe(rmPage, "home-reduced-motion");
    await rmPage.screenshot({
      path: path.join(SCREENSHOTS_DIR, "07-desktop-reduced-motion.png"),
      fullPage: false,
    });
    await rmContext.close();

    // 8. FIX-S13.1R2-01, FIX-S13.1R2-02, FIX-S13.1R2-04 focused real-browser checks
    const r2Ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const r2Page = await r2Ctx.newPage();
    await r2Page.route("**/api/me", (route) =>
      route.fulfill({ status: 401, contentType: "application/json", body: "{}" }),
    );
    await r2Page.goto(`${APP_URL}/`);

    // FIX-S13.1R2-01: Keyboard-activated skip link preserves __srIdx & focuses #main-content
    const initialHistory = await r2Page.evaluate(() => ({
      len: window.history.length,
      idx: (window.history.state as { __srIdx?: number } | null)?.__srIdx ?? null,
    }));
    const skipLink = r2Page.getByRole("link", { name: "Skip to main content" });
    await skipLink.focus();
    await expect(skipLink).toBeFocused();
    await r2Page.keyboard.press("Enter");
    const afterSkip = await r2Page.evaluate(() => ({
      len: window.history.length,
      idx: (window.history.state as { __srIdx?: number } | null)?.__srIdx ?? null,
      hash: window.location.hash,
      activeId: document.activeElement?.id ?? "",
    }));
    expect(afterSkip.hash).toBe("#main-content");
    expect(afterSkip.activeId).toBe("main-content");
    expect(afterSkip.idx).toBe(initialHistory.idx);
    expect(afterSkip.len).toBe(initialHistory.len);

    // FIX-S13.1R2-02: Interrupt WAAPI hero animation mid-flight & verify clean resting geometry
    await r2Page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    const readCardRelativeToCanvas = () =>
      r2Page.evaluate(() => {
        const canvas = document.querySelector<HTMLElement>("[data-hero-canvas]");
        const el = document.querySelector<HTMLElement>('[data-card-id="res-frontend-role"]');
        if (!canvas || !el) return null;
        const c = canvas.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        return {
          left: r.left - c.left,
          top: r.top - c.top,
          width: r.width,
          height: r.height,
        };
      });
    const restingScattered = await readCardRelativeToCanvas();
    expect(restingScattered).not.toBeNull();
    await r2Page.getByRole("button", { name: "Organise my links" }).click();
    await r2Page.waitForTimeout(120); // mid-flight during 540ms WAAPI transition
    await r2Page.getByRole("button", { name: "Make a mess again" }).click();
    await r2Page.waitForTimeout(900); // allow interrupted reverse animation to settle
    const settledScattered = await readCardRelativeToCanvas();
    expect(settledScattered).not.toBeNull();
    expect(Math.abs(settledScattered!.left - restingScattered!.left)).toBeLessThan(2);
    expect(Math.abs(settledScattered!.top - restingScattered!.top)).toBeLessThan(2);
    expect(Math.abs(settledScattered!.width - restingScattered!.width)).toBeLessThan(2);
    await expectHealthyHeroCardGeometry(r2Page, "post-interrupted-animation-1440", 10);

    // Rapid breakpoint changes interrupting an active FLIP animation must settle cleanly
    await r2Page.getByRole("button", { name: "Organise my links" }).click();
    for (const w of [1024, 320, 1440, 390, 1280]) {
      await r2Page.setViewportSize({ width: w, height: w <= 430 ? 844 : 900 });
    }
    await waitForHeroLayoutAndSettlement(r2Page, 1280, "rapid-resize-interrupted-1280");
    await expectNoHorizontalOverflow(r2Page, "rapid-resize-interrupted-1280");
    await expectHealthyHeroCardGeometry(r2Page, "rapid-resize-interrupted-1280", 10);
    await r2Page.setViewportSize({ width: 320, height: 844 });
    await waitForHeroLayoutAndSettlement(r2Page, 320, "rapid-resize-interrupted-320");
    await expectNoHorizontalOverflow(r2Page, "rapid-resize-interrupted-320");
    await expectHealthyHeroCardGeometry(r2Page, "rapid-resize-interrupted-320", 6);
    await r2Page.setViewportSize({ width: 1440, height: 900 });
    await waitForHeroLayoutAndSettlement(r2Page, 1440, "rapid-resize-restore-1440");

    // FIX-S13.1R2-04: Valid 63-char hostname sample URL wraps safely at 320, 360, 390, 1440
    const longHost = `${"w".repeat(63)}.example`;
    const longUrl = `https://${longHost}/resource`;
    const pg = r2Page.getByRole("region", { name: /Meet your smarter library/i });
    await pg.getByLabel("Sample link URL").fill(longUrl);
    await pg.getByRole("button", { name: "Add sample" }).click();
    await expect(
      pg.getByRole("heading", { level: 3, name: `Saved link from ${longHost}` }),
    ).toBeVisible();
    for (const width of [320, 360, 390, 1440]) {
      await r2Page.setViewportSize({ width, height: 844 });
      await expectNoHorizontalOverflow(r2Page, `long-url-${width}`);
      const internalOverflow = await r2Page.evaluate(() => {
        const heading = document.querySelector<HTMLElement>("#playground h3");
        const panel = heading?.closest<HTMLElement>("div.min-w-0.bg-\\[\\#fdf5e9\\]\\/60");
        if (!heading || !panel) return { ok: false, reason: "missing detail heading/panel" };
        const hRect = heading.getBoundingClientRect();
        const pRect = panel.getBoundingClientRect();
        if (hRect.right > pRect.right + 2) {
          return {
            ok: false,
            reason: `heading overflowed panel (${hRect.right} > ${pRect.right})`,
          };
        }
        return { ok: true, reason: "" };
      });
      expect(
        internalOverflow.ok,
        `Long URL internal overflow at ${width}px: ${internalOverflow.reason}`,
      ).toBe(true);
    }
    await r2Page.setViewportSize({ width: 390, height: 844 });
    await r2Page.evaluate(() => {
      document
        .getElementById("playground")
        ?.scrollIntoView({ behavior: "instant", block: "start" });
    });
    await r2Page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "11-mobile-long-url-playground.png"),
      fullPage: false,
    });
    await r2Ctx.close();

    expect(unexpectedApiCalls).toEqual([]);
    await context.close();
  });
});
