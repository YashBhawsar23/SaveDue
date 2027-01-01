import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  validateExtensionManifest,
  verifyProductionExtensionFiles,
} from "../../../scripts/package-extension.mjs";
import {
  handleContextMenuClick,
  registerContextMenus,
  type ContextMenuApi,
} from "../src/background/service-worker.js";
import {
  captureAndOpen,
  openFirstPartyCaptureUrl,
  type BrowserLauncher,
} from "../src/lib/capture.js";
import { MENU_ID_SAVE_LINK, MENU_ID_SAVE_PAGE } from "../src/lib/config.js";
import { initPopupController, type PopupDomRefs } from "../src/popup/popup.js";

function createPopupDom(): PopupDomRefs {
  document.body.innerHTML = `
    <section id="sd-loading"></section>
    <section id="sd-capturable" hidden>
      <p id="sd-page-title"></p>
      <p id="sd-page-url"></p>
    </section>
    <section id="sd-restricted" hidden>
      <p id="sd-restricted-reason"></p>
    </section>
    <p id="sd-feedback" hidden></p>
    <button id="sd-save-btn" type="button" disabled>Save to SaveDue</button>
    <button id="sd-library-btn" type="button">Open my library</button>
  `;
  return {
    loadingSection: document.getElementById("sd-loading")!,
    capturableSection: document.getElementById("sd-capturable")!,
    restrictedSection: document.getElementById("sd-restricted")!,
    pageTitleEl: document.getElementById("sd-page-title")!,
    pageUrlEl: document.getElementById("sd-page-url")!,
    restrictedReasonEl: document.getElementById("sd-restricted-reason")!,
    feedbackEl: document.getElementById("sd-feedback")!,
    saveBtn: document.getElementById("sd-save-btn") as HTMLButtonElement,
    libraryBtn: document.getElementById("sd-library-btn") as HTMLButtonElement,
  };
}

function makeMinimalValidBundle(jsContent: string): Map<string, Buffer> {
  const manifest = fs.readFileSync(
    path.resolve(process.cwd(), "apps/extension/public/manifest.json"),
  );
  return new Map<string, Buffer>([
    ["manifest.json", manifest],
    ["background.js", Buffer.from(jsContent, "utf8")],
    ["popup.html", Buffer.from("<!doctype html><html></html>", "utf8")],
  ]);
}

describe("Stage 21 / 21-R — SaveDue MV3 browser extension", () => {
  it("declares strictly minimal MV3 permissions and restrictive CSP in manifest.json", () => {
    const manifestPath = path.resolve(process.cwd(), "apps/extension/public/manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    expect(validateExtensionManifest(manifest)).toEqual([]);
    expect(manifest.permissions).toEqual(["activeTab", "contextMenus"]);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.content_scripts).toBeUndefined();
    expect(manifest.content_security_policy.extension_pages).toContain("connect-src 'none'");
  });

  it("rejects forbidden permissions or host_permissions in manifest validator", () => {
    const errors = validateExtensionManifest({
      manifest_version: 3,
      version: "1.0.0",
      permissions: ["activeTab", "cookies", "history"],
      host_permissions: ["<all_urls>"],
      content_security_policy: { extension_pages: "script-src 'self'" },
    });
    expect(errors.length).toBeGreaterThanOrEqual(4);
  });

  it("enforces canonical https://savedue.online destination in production packaging", () => {
    expect(() =>
      verifyProductionExtensionFiles(
        makeMinimalValidBundle('const origin = "https://savedue.online";'),
        "1.0.0",
      ),
    ).not.toThrow();

    const rejectedBundles = [
      'const origin = "http://127.0.0.1:5173";',
      'const origin = "http://localhost:5173";',
      'const origin = "http://savedue.online";',
      'const origin = "https://www.savedue.online";',
      'const origin = "https://evil.example";',
      'const origin = "https://savedue-private-beta.onrender.com";',
      'const origin = "";',
    ];
    for (const js of rejectedBundles) {
      expect(
        () => verifyProductionExtensionFiles(makeMinimalValidBundle(js), "1.0.0"),
        `expected bundle ${js} to be rejected`,
      ).toThrow();
    }
  });

  it("registers context menus idempotently without duplicates across updates", async () => {
    const created: chrome.contextMenus.CreateProperties[] = [];
    const api: ContextMenuApi = {
      removeAll: (cb) => {
        created.length = 0;
        cb();
      },
      create: (props, cb) => {
        created.push(props);
        cb?.();
      },
    };
    await registerContextMenus(api);
    await registerContextMenus(api);
    expect(created).toHaveLength(2);
    expect(created.map((item) => item.id)).toEqual([MENU_ID_SAVE_PAGE, MENU_ID_SAVE_LINK]);
    expect(created[0]?.title).toBe("Save current page to SaveDue");
    expect(created[1]?.title).toBe("Save link to SaveDue");
  });

  it("captures hyperlink target strictly on Save link context menu click", async () => {
    const createWindow = vi.fn().mockResolvedValue({ id: 1 });
    const createTab = vi.fn().mockResolvedValue({ id: 2 });
    const launcher: BrowserLauncher = { createWindow, createTab };

    const result = await handleContextMenuClick(
      {
        menuItemId: MENU_ID_SAVE_LINK,
        linkUrl: "https://example.org/target-article",
        pageUrl: "https://news.example.com/feed",
      },
      { url: "https://news.example.com/feed" },
      { saveDueOrigin: "https://savedue.online", launcher },
    );

    expect(result).toBe("opened");
    expect(createWindow).toHaveBeenCalledTimes(1);
    const openedUrl = createWindow.mock.calls[0]?.[0]?.url as string;
    expect(openedUrl).toBe(
      `https://savedue.online/capture#url=${encodeURIComponent("https://example.org/target-article")}`,
    );
  });

  it("opens safe #invalid=1 marker without leaking rejected URLs on invalid context menu targets", async () => {
    const createWindow = vi.fn().mockResolvedValue({ id: 1 });
    const createTab = vi.fn().mockResolvedValue({ id: 2 });
    const launcher: BrowserLauncher = { createWindow, createTab };

    const result = await handleContextMenuClick(
      { menuItemId: MENU_ID_SAVE_LINK, linkUrl: "javascript:alert('xss')" },
      { url: "https://example.com" },
      { saveDueOrigin: "https://savedue.online", launcher },
    );
    expect(result).toBe("invalid");
    expect(createWindow.mock.calls[0]?.[0]?.url).toBe("https://savedue.online/capture#invalid=1");
  });

  it("falls back to opening a normal tab if popup window creation fails", async () => {
    const createWindow = vi.fn().mockRejectedValue(new Error("Popup blocked"));
    const createTab = vi.fn().mockResolvedValue({ id: 9 });
    const res = await openFirstPartyCaptureUrl("https://savedue.online/capture#url=abc", {
      createWindow,
      createTab,
    });
    expect(res.openedAs).toBe("tab");
    expect(createTab).toHaveBeenCalledWith({
      url: "https://savedue.online/capture#url=abc",
      active: true,
    });
  });

  it("renders untrusted titles as plain text, opens capture window without false saved state, and blocks sensitive hosts", async () => {
    const refs = createPopupDom();
    const createWindow = vi.fn().mockResolvedValue({ id: 1 });
    const createTab = vi.fn().mockResolvedValue({ id: 2 });
    const closePopup = vi.fn();

    await initPopupController(refs, {
      queryActiveTab: async () => ({
        title: `<img src=x onerror=alert(1)> ${"Long Title ".repeat(20)}`,
        url: "https://example.com/some/very/long/article?ref=1",
      }),
      saveDueOrigin: "https://savedue.online",
      launcher: { createWindow, createTab },
      closePopup,
    });

    expect(refs.capturableSection.hidden).toBe(false);
    expect(refs.restrictedSection.hidden).toBe(true);
    expect(refs.pageTitleEl.querySelector("img")).toBeNull();
    expect(refs.pageTitleEl.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(refs.saveBtn.disabled).toBe(false);

    refs.saveBtn.click();
    await vi.waitFor(() => expect(closePopup).toHaveBeenCalledTimes(1));
    expect(refs.feedbackEl.textContent).not.toMatch(/saved!/i);
    expect(createWindow.mock.calls[0]?.[0]?.url).toContain("https://savedue.online/capture#url=");

    // Restricted browser page and sensitive www./Render URLs disable Save button.
    for (const blockedUrl of [
      "chrome://extensions",
      "https://www.savedue.online/sign-in",
      "https://savedue-private-beta.onrender.com/settings",
    ]) {
      const restrictedRefs = createPopupDom();
      await initPopupController(restrictedRefs, {
        queryActiveTab: async () => ({ title: "Restricted", url: blockedUrl }),
        saveDueOrigin: "https://savedue.online",
        launcher: { createWindow, createTab },
        closePopup: vi.fn(),
      });
      expect(restrictedRefs.capturableSection.hidden).toBe(true);
      expect(restrictedRefs.restrictedSection.hidden).toBe(false);
      expect(restrictedRefs.saveBtn.disabled).toBe(true);
      expect(restrictedRefs.libraryBtn.textContent).toBe("Open SaveDue");
    }
  });

  it("rejects captureAndOpen for sensitive SaveDue URLs without opening any window", async () => {
    const createWindow = vi.fn();
    const createTab = vi.fn();
    for (const badUrl of [
      "https://savedue.online/reset-password?token=synthetic-1",
      "https://www.savedue.online/%73ign-in",
      "http://savedue-private-beta.onrender.com/app/owner",
    ]) {
      const outcome = await captureAndOpen(badUrl, {
        saveDueOrigin: "https://savedue.online",
        launcher: { createWindow, createTab },
      });
      expect(outcome.ok).toBe(false);
    }
    expect(createWindow).not.toHaveBeenCalled();
    expect(createTab).not.toHaveBeenCalled();
  });

  it("Stage 23: captures active tab title for Save current page, NEVER for Save link", async () => {
    const createWindow = vi.fn().mockResolvedValue({ id: 1 });
    const createTab = vi.fn().mockResolvedValue({ id: 2 });
    const launcher: BrowserLauncher = { createWindow, createTab };

    const pageRes = await handleContextMenuClick(
      {
        menuItemId: MENU_ID_SAVE_PAGE,
        pageUrl: "https://example.org/guides/postgresql-indexing",
      },
      {
        url: "https://example.org/guides/postgresql-indexing",
        title: "Introduction to PostgreSQL Indexing",
      },
      { saveDueOrigin: "https://savedue.online", launcher },
    );
    expect(pageRes).toBe("opened");
    const pageUrl = createWindow.mock.calls[0]?.[0]?.url as string;
    expect(pageUrl).toContain("&title=Introduction%20to%20PostgreSQL%20Indexing");

    const linkRes = await handleContextMenuClick(
      {
        menuItemId: MENU_ID_SAVE_LINK,
        linkUrl: "https://other.example.org/docs/redis-streams",
        pageUrl: "https://example.org/guides/postgresql-indexing",
      },
      {
        url: "https://example.org/guides/postgresql-indexing",
        title: "Surrounding Page Title Must Not Leak",
      },
      { saveDueOrigin: "https://savedue.online", launcher },
    );
    expect(linkRes).toBe("opened");
    const linkUrl = createWindow.mock.calls[1]?.[0]?.url as string;
    expect(linkUrl).not.toContain("title=");
    expect(linkUrl).not.toContain("Surrounding");
  });
});
