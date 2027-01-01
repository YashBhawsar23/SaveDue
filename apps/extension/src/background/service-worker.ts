import { captureAndOpen, openInvalidCaptureNotice, type BrowserLauncher } from "../lib/capture.js";
import { MENU_ID_SAVE_LINK, MENU_ID_SAVE_PAGE, getSaveDueOrigin } from "../lib/config.js";

export interface ContextMenuApi {
  removeAll: (callback: () => void) => void;
  create: (props: chrome.contextMenus.CreateProperties, callback?: () => void) => unknown;
  getLastError?: () => string | undefined;
}

/**
 * Registers SaveDue context menu actions idempotently so installs and updates
 * never produce duplicate menu entries.
 */
export function registerContextMenus(api: ContextMenuApi): Promise<void> {
  return new Promise((resolve) => {
    api.removeAll(() => {
      // Drain any expected runtime.lastError from removeAll.
      api.getLastError?.();

      const items: chrome.contextMenus.CreateProperties[] = [
        {
          id: MENU_ID_SAVE_PAGE,
          title: "Save current page to SaveDue",
          contexts: ["page"],
          documentUrlPatterns: ["http://*/*", "https://*/*"],
        },
        {
          id: MENU_ID_SAVE_LINK,
          title: "Save link to SaveDue",
          contexts: ["link"],
        },
      ];

      let remaining = items.length;
      const done = () => {
        api.getLastError?.();
        remaining -= 1;
        if (remaining <= 0) {
          resolve();
        }
      };

      for (const item of items) {
        api.create(item, done);
      }
    });
  });
}

/**
 * Handles clicks on SaveDue context menu items:
 * - `savedue-save-link` strictly captures `info.linkUrl` (never `tab.url`).
 * - `savedue-save-page` captures `info.pageUrl` (falling back to `tab.url`).
 * - Invalid targets open the safe `#invalid=1` notice without transmitting the raw URL.
 */
export async function handleContextMenuClick(
  info: chrome.contextMenus.OnClickData,
  tab?: chrome.tabs.Tab,
  options: { saveDueOrigin?: string; launcher?: BrowserLauncher } = {},
): Promise<"opened" | "invalid" | "ignored"> {
  let candidateUrl: string | undefined;
  let candidateTitle: string | undefined;
  if (info.menuItemId === MENU_ID_SAVE_LINK) {
    // Strictly never use the surrounding page's title for an unrelated hyperlink capture.
    candidateUrl = info.linkUrl;
    candidateTitle = undefined;
  } else if (info.menuItemId === MENU_ID_SAVE_PAGE) {
    candidateUrl = info.pageUrl ?? tab?.url;
    candidateTitle = tab?.title;
  } else {
    return "ignored";
  }

  const outcome = await captureAndOpen(candidateUrl, {
    ...options,
    ...(candidateTitle ? { title: candidateTitle } : {}),
  });
  if (outcome.ok) {
    return "opened";
  }
  await openInvalidCaptureNotice(options);
  return "invalid";
}

function initExtensionBackground(): void {
  if (typeof chrome === "undefined" || !chrome.runtime || !chrome.contextMenus) {
    return;
  }

  const menuApi: ContextMenuApi = {
    removeAll: (cb) => chrome.contextMenus.removeAll(cb),
    create: (props, cb) => chrome.contextMenus.create(props, cb),
    getLastError: () => chrome.runtime.lastError?.message,
  };

  chrome.runtime.onInstalled.addListener(() => {
    void registerContextMenus(menuApi);
  });

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    void handleContextMenuClick(info, tab, { saveDueOrigin: getSaveDueOrigin() });
  });
}

initExtensionBackground();
