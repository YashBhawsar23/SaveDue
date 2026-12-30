import { DEFAULT_SAVEDUE_ORIGIN } from "@saved-resources/shared/capture-handoff";

/**
 * Resolves the trusted SaveDue web origin compiled into this extension build.
 * Production builds always default to `https://savedue.online`.
 */
export function getSaveDueOrigin(): string {
  if (typeof __SAVEDUE_TARGET_ORIGIN__ === "string" && __SAVEDUE_TARGET_ORIGIN__.length > 0) {
    return __SAVEDUE_TARGET_ORIGIN__;
  }
  return DEFAULT_SAVEDUE_ORIGIN;
}

export const CAPTURE_WINDOW_WIDTH = 460;
export const CAPTURE_WINDOW_HEIGHT = 680;

export const MENU_ID_SAVE_PAGE = "savedue-save-page";
export const MENU_ID_SAVE_LINK = "savedue-save-link";
