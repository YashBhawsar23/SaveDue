import {
  buildCaptureHandoffUrl,
  buildInvalidCaptureUrl,
} from "@saved-resources/shared/capture-handoff";
import { CAPTURE_WINDOW_HEIGHT, CAPTURE_WINDOW_WIDTH, getSaveDueOrigin } from "./config.js";

export type OpenCaptureOutcome =
  | { ok: true; openedAs: "popup" | "tab"; captureUrl: string }
  | { ok: false; code: string; error: string };

export interface BrowserLauncher {
  createWindow: (createData: chrome.windows.CreateData) => Promise<chrome.windows.Window>;
  createTab: (createProperties: chrome.tabs.CreateProperties) => Promise<chrome.tabs.Tab>;
}

const defaultLauncher: BrowserLauncher = {
  createWindow: (data) => chrome.windows.create(data),
  createTab: (props) => chrome.tabs.create(props),
};

/**
 * Opens a compact first-party SaveDue capture window (`460×680`), falling back
 * cleanly to a normal browser tab if popup creation is blocked or unsupported.
 */
export async function openFirstPartyCaptureUrl(
  captureUrl: string,
  launcher: BrowserLauncher = defaultLauncher,
): Promise<{ openedAs: "popup" | "tab" }> {
  try {
    await launcher.createWindow({
      url: captureUrl,
      type: "popup",
      width: CAPTURE_WINDOW_WIDTH,
      height: CAPTURE_WINDOW_HEIGHT,
      focused: true,
    });
    return { openedAs: "popup" };
  } catch {
    await launcher.createTab({ url: captureUrl, active: true });
    return { openedAs: "tab" };
  }
}

/**
 * Validates a raw webpage or hyperlink URL and opens the first-party SaveDue
 * capture interface with only the encoded URL passed in the fragment.
 */
export async function captureAndOpen(
  rawUrl: unknown,
  options: {
    saveDueOrigin?: string;
    launcher?: BrowserLauncher;
    title?: string | null | undefined;
  } = {},
): Promise<OpenCaptureOutcome> {
  const origin = options.saveDueOrigin ?? getSaveDueOrigin();
  const handoff = buildCaptureHandoffUrl(origin, rawUrl, { title: options.title });
  if (!handoff.ok) {
    return { ok: false, code: handoff.code, error: handoff.error };
  }
  const { openedAs } = await openFirstPartyCaptureUrl(handoff.captureUrl, options.launcher);
  return { ok: true, openedAs, captureUrl: handoff.captureUrl };
}

/**
 * Opens the safe invalid-target notice on SaveDue when a context-menu click
 * targets an unsupported link (without transmitting the rejected raw URL).
 */
export async function openInvalidCaptureNotice(
  options: { saveDueOrigin?: string; launcher?: BrowserLauncher } = {},
): Promise<{ openedAs: "popup" | "tab" }> {
  const origin = options.saveDueOrigin ?? getSaveDueOrigin();
  return openFirstPartyCaptureUrl(buildInvalidCaptureUrl(origin), options.launcher);
}

/**
 * Opens the user's SaveDue library (or homepage) in a new browser tab.
 */
export async function openSaveDuePath(
  pathname: "/app" | "/",
  options: { saveDueOrigin?: string; launcher?: BrowserLauncher } = {},
): Promise<void> {
  const origin = options.saveDueOrigin ?? getSaveDueOrigin();
  const launcher = options.launcher ?? defaultLauncher;
  await launcher.createTab({ url: `${origin}${pathname}`, active: true });
}
