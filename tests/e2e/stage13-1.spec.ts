import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const APP_URL = "http://127.0.0.1:5173";
const SCREENSHOTS_DIR = path.resolve("docs/stages/stage-homepage-refinement/screenshots/after");
const REQUIRED_WIDTHS = [320, 360, 390, 414, 430, 480, 768, 1024, 1100, 1280, 1440, 1920] as const;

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

test.describe("Refined official homepage E2E, geometry, axe & screenshots", () => {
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

  test("verifies refined copy, non-interactive hero cards, mobile scatter, marquee, compact steps, social links, collapsed FAQ, CTA, drawer, FLIP & axe", async ({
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

    // Confirm removed text, sections, marquee controls, and obsolete anchors are absent.
    await expect(page.getByText(/Your internet, organised\./i)).toHaveCount(0);
    await expect(page.getByText(/Interactive example/i)).toHaveCount(0);
    await expect(page.getByText(/Scattered view/i)).toHaveCount(0);
    await expect(page.getByText(/Click any link for context/i)).toHaveCount(0);
    await expect(page.getByText(/Meet your smarter library/i)).toHaveCount(0);
    await expect(page.getByText(/Good links deserve a second look/i)).toHaveCount(0);
    await expect(page.getByText(/The story behind SaveDue/i)).toHaveCount(0);
    await expect(page.getByText(/From a scattered link to an actionable resource/i)).toHaveCount(0);
    await expect(page.getByText(/SaveDue is built as a private resource library/i)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /Pause scrolling|Resume scrolling/i }),
    ).toHaveCount(0);
    await expect(page.locator('a[href="#playground"], a[href="#compare"]')).toHaveCount(0);

    // Verify continuous marquee auto-animates without manual playback controls.
    const marqueeAnimNormal = await page.evaluate(() => {
      const el = document.querySelector(".sd-marquee-track");
      return el ? getComputedStyle(el).animationName : "none";
    });
    expect(marqueeAnimNormal).not.toBe("none");

    // 1. Desktop scattered hero (1440px) + full desktop page
    await waitForHeroLayoutAndSettlement(page, 1440, "desktop-1440-scattered");
    await expectHealthyHeroCardGeometry(page, "desktop-1440-scattered", 10);
    await expectNoSeriousAxe(page, "home-desktop-scattered");
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "01-desktop-hero-scattered.png"),
      fullPage: false,
    });
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "02-desktop-full-page.png"),
      fullPage: true,
    });

    // 2. Desktop organised hero (1440px) — cards are non-interactive illustrative divs.
    await page.getByRole("button", { name: "Organise my links" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: /There\. Everything has a home\./i }),
    ).toBeVisible();
    await page.waitForTimeout(650);
    const organisedTagNames = await page.evaluate(() =>
      Array.from(document.querySelectorAll("[data-card-id]")).map((el) => el.tagName),
    );
    expect(organisedTagNames.every((t) => t === "DIV")).toBe(true);
    await expectNoSeriousAxe(page, "home-desktop-organised");
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "03-desktop-hero-organised.png"),
      fullPage: false,
    });

    // Reverse cleanly
    await page.getByRole("button", { name: "Make a mess again" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: /You saved it for a reason/i }),
    ).toBeVisible();
    await page.waitForTimeout(600);

    // 3. Creator social links, initially collapsed FAQ + keyboard toggle, and final CTA screenshots
    const founderSection = page.locator("section", { hasText: "Why I built this." });
    await expect(founderSection.getByRole("link", { name: /Instagram/i })).toHaveAttribute(
      "href",
      "https://www.instagram.com/_yashbhawsar/",
    );
    await expect(founderSection.getByRole("link", { name: /LinkedIn/i })).toHaveAttribute(
      "href",
      "https://www.linkedin.com/in/yash-bhawsar97/",
    );
    await expect(founderSection.getByRole("link", { name: /WhatsApp/i })).toHaveAttribute(
      "href",
      "https://wa.me/918319557392?text=Hi%20Yash%2C%20I%20came%20across%20SaveDue%20and%20would%20like%20to%20connect%20with%20you.",
    );
    await founderSection.screenshot({
      path: path.join(SCREENSHOTS_DIR, "08-creator-social-links.png"),
    });
    // Verify consistent dimensions, alignment, single-line row, and zero overflow across required viewports.
    for (const width of [320, 360, 390, 480, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await founderSection.scrollIntoViewIfNeeded();
      const metrics = await founderSection.evaluate((section) => {
        const links = Array.from(section.querySelectorAll("a.sd-social-link"));
        const rects = links.map((el) => {
          const r = el.getBoundingClientRect();
          return { width: r.width, height: r.height, top: r.top, right: r.right };
        });
        return {
          count: links.length,
          rects,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
      expect(metrics.count, `social icon count at ${width}px`).toBe(3);
      expect(metrics.overflow, `horizontal overflow at ${width}px`).toBe(false);
      for (const r of metrics.rects) {
        expect(Math.round(r.width)).toBe(44);
        expect(Math.round(r.height)).toBe(44);
        expect(Math.abs(r.top - metrics.rects[0]!.top)).toBeLessThanOrEqual(1);
        expect(r.right).toBeLessThanOrEqual(width + 1);
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    const faqSection = page.locator("#faq");
    const faqTriggers = faqSection.getByRole("button");
    const triggerCount = await faqTriggers.count();
    for (let i = 0; i < triggerCount; i++) {
      await expect(faqTriggers.nth(i)).toHaveAttribute("aria-expanded", "false");
    }
    await faqSection.screenshot({
      path: path.join(SCREENSHOTS_DIR, "09-faq-collapsed.png"),
    });

    // Keyboard Enter expands FAQ item and Space collapses it.
    const privacyTrigger = faqSection.getByRole("button", { name: "Who can see my saved links?" });
    await privacyTrigger.focus();
    await page.keyboard.press("Enter");
    await expect(privacyTrigger).toHaveAttribute("aria-expanded", "true");
    await expect(
      faqSection.getByText(
        "Your saved links and personal notes are private to your account. Other SaveDue users cannot view or change them.",
      ),
    ).toBeVisible();
    await page.keyboard.press("Space");
    await expect(privacyTrigger).toHaveAttribute("aria-expanded", "false");

    // Final CTA & footer placement and screenshot
    const ctaSection = page.locator('section[aria-labelledby="final-cta-heading"]');
    await expect(
      ctaSection.getByRole("heading", { name: "Still sending links to yourself?" }),
    ).toBeVisible();
    await expect(ctaSection.getByText("Give your saved links a proper home.")).toBeVisible();
    await expect(ctaSection.getByRole("link", { name: "Start saving smarter" })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "10-final-cta-and-footer.png"),
      fullPage: false,
    });

    // 4. Responsive overflow & hero card geometry sweep across all required widths + landscape
    for (const w of REQUIRED_WIDTHS) {
      const expected = expectedHeroLayoutForWidth(w);
      await page.setViewportSize({ width: w, height: w <= 480 ? 844 : 900 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await waitForHeroLayoutAndSettlement(page, w, `width-${w}`);
      await expectNoHorizontalOverflow(page, `width-${w}`);
      await expectHealthyHeroCardGeometry(page, `width-${w}`, expected.cardCount);
    }
    await page.setViewportSize({ width: 844, height: 390 });
    await waitForHeroLayoutAndSettlement(page, 844, "landscape-844x390");
    await expectNoHorizontalOverflow(page, "landscape-844x390");
    await expectHealthyHeroCardGeometry(page, "landscape-844x390", 6);

    // 5. Fresh mobile state (390px + 320px screenshots, workflow heights, genuine scatter, drawer)
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mPage = await mobileCtx.newPage();
    await mPage.route("**/api/me", (route) =>
      route.fulfill({ status: 401, contentType: "application/json", body: "{}" }),
    );
    await mPage.goto(`${APP_URL}/`);
    await waitForHeroLayoutAndSettlement(mPage, 390, "mobile-390-initial");
    // Verify mobile scattered cards have varied non-zero rotations (genuinely scattered).
    const mobileRotations = await mPage.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-card-id]")).map(
        (el) => getComputedStyle(el).transform,
      ),
    );
    expect(new Set(mobileRotations).size).toBeGreaterThanOrEqual(4);
    await expectNoSeriousAxe(mPage, "home-mobile-390");
    await mPage.screenshot({
      path: path.join(SCREENSHOTS_DIR, "04-mobile-390-full-page.png"),
      fullPage: true,
    });
    await mPage.screenshot({
      path: path.join(SCREENSHOTS_DIR, "05-mobile-390-hero-scattered.png"),
      fullPage: false,
    });
    await mPage.locator("#how-it-works").screenshot({
      path: path.join(SCREENSHOTS_DIR, "07-workflow-390-after.png"),
    });

    // Organised mobile hero screenshot
    await mPage.getByRole("button", { name: "Organise my links" }).click();
    await expect(
      mPage.getByRole("heading", { level: 1, name: /There\. Everything has a home\./i }),
    ).toBeVisible();
    await mPage.waitForTimeout(550);
    await mPage.screenshot({
      path: path.join(SCREENSHOTS_DIR, "06-mobile-390-hero-organised.png"),
      fullPage: false,
    });

    // Mobile drawer focus containment, inert background, portal height, axe while open, Escape restore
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
    await expect(drawer.getByRole("link", { name: "Features" })).toHaveCount(0);
    await expectNoSeriousAxe(mPage, "home-mobile-drawer-open");

    // Tab forward past last element wraps back inside drawer
    for (let i = 0; i < 8; i++) {
      await mPage.keyboard.press("Tab");
      const inside = await mPage.evaluate(() => {
        const d = document.getElementById("home-mobile-menu");
        return Boolean(d && d.contains(document.activeElement));
      });
      expect(inside, `Focus escaped drawer on Tab step ${i}`).toBe(true);
    }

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

    // Narrow 320px workflow screenshot + overflow check
    await mPage.setViewportSize({ width: 320, height: 844 });
    await expectNoHorizontalOverflow(mPage, "mobile-320");
    await mPage.locator("#how-it-works").screenshot({
      path: path.join(SCREENSHOTS_DIR, "07-workflow-320-after.png"),
    });
    await mobileCtx.close();

    // 6. Reduced-motion check including runtime preference changes for marquee animation and duplicate list
    const rmContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
    });
    const rmPage = await rmContext.newPage();
    await rmPage.route("**/api/me", (route) =>
      route.fulfill({ status: 401, contentType: "application/json", body: "{}" }),
    );
    await rmPage.goto(`${APP_URL}/`);
    const readMarqueeState = () =>
      rmPage.evaluate(() => {
        const track = document.querySelector(".sd-marquee-track");
        return {
          animationName: track ? getComputedStyle(track).animationName : "none",
          duplicateListCount: document.querySelectorAll('.sd-marquee-track ul[aria-hidden="true"]')
            .length,
        };
      });
    expect(await readMarqueeState()).toEqual({ animationName: "none", duplicateListCount: 0 });
    await expect(
      rmPage.getByRole("button", { name: /Pause scrolling|Resume scrolling/i }),
    ).toHaveCount(0);
    await expectNoSeriousAxe(rmPage, "home-reduced-motion");

    // Runtime change to motion-enabled starts marquee animation and restores duplicate list without playback controls
    await rmPage.emulateMedia({ reducedMotion: "no-preference" });
    await expect
      .poll(readMarqueeState, { message: "Marquee did not resume under no-preference" })
      .toEqual({
        animationName: expect.not.stringMatching(/^none$/),
        duplicateListCount: 1,
      });
    await expect(
      rmPage.getByRole("button", { name: /Pause scrolling|Resume scrolling/i }),
    ).toHaveCount(0);

    // Runtime change back to reduced motion stops marquee animation and removes duplicate list
    await rmPage.emulateMedia({ reducedMotion: "reduce" });
    await expect
      .poll(readMarqueeState, { message: "Marquee did not stop under reduce" })
      .toEqual({ animationName: "none", duplicateListCount: 0 });
    await rmContext.close();

    // 7. Skip-link history integrity & interrupted WAAPI FLIP animation check
    const r2Ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const r2Page = await r2Ctx.newPage();
    await r2Page.route("**/api/me", (route) =>
      route.fulfill({ status: 401, contentType: "application/json", body: "{}" }),
    );
    await r2Page.goto(`${APP_URL}/`);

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

    // Mid-flight interrupted WAAPI reversal settles cleanly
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
    await r2Page.waitForTimeout(120);
    await r2Page.getByRole("button", { name: "Make a mess again" }).click();
    await r2Page.waitForTimeout(900);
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
    await expectNoHorizontalOverflow(r2Page, "rapid-resize-restore-1440");
    await expectHealthyHeroCardGeometry(r2Page, "rapid-resize-restore-1440", 10);
    await r2Ctx.close();

    expect(unexpectedApiCalls).toEqual([]);
    await context.close();
  });
});
