import { formatUrlPreview, validateCapturableUrl } from "@saved-resources/shared/capture-handoff";
import { captureAndOpen, openSaveDuePath, type BrowserLauncher } from "../lib/capture.js";
import { getSaveDueOrigin } from "../lib/config.js";

export interface PopupDomRefs {
  loadingSection: HTMLElement;
  capturableSection: HTMLElement;
  restrictedSection: HTMLElement;
  pageTitleEl: HTMLElement;
  pageUrlEl: HTMLElement;
  restrictedReasonEl: HTMLElement;
  feedbackEl: HTMLElement;
  saveBtn: HTMLButtonElement;
  libraryBtn: HTMLButtonElement;
}

export interface PopupControllerDeps {
  queryActiveTab: () => Promise<chrome.tabs.Tab | undefined>;
  saveDueOrigin: string;
  launcher?: BrowserLauncher;
  closePopup: () => void;
}

function getDomRefs(doc: Document): PopupDomRefs | null {
  const loadingSection = doc.getElementById("sd-loading");
  const capturableSection = doc.getElementById("sd-capturable");
  const restrictedSection = doc.getElementById("sd-restricted");
  const pageTitleEl = doc.getElementById("sd-page-title");
  const pageUrlEl = doc.getElementById("sd-page-url");
  const restrictedReasonEl = doc.getElementById("sd-restricted-reason");
  const feedbackEl = doc.getElementById("sd-feedback");
  const saveBtn = doc.getElementById("sd-save-btn");
  const libraryBtn = doc.getElementById("sd-library-btn");
  if (
    !loadingSection ||
    !capturableSection ||
    !restrictedSection ||
    !pageTitleEl ||
    !pageUrlEl ||
    !restrictedReasonEl ||
    !feedbackEl ||
    !(saveBtn instanceof HTMLButtonElement) ||
    !(libraryBtn instanceof HTMLButtonElement)
  ) {
    return null;
  }
  return {
    loadingSection,
    capturableSection,
    restrictedSection,
    pageTitleEl,
    pageUrlEl,
    restrictedReasonEl,
    feedbackEl,
    saveBtn,
    libraryBtn,
  };
}

function normalizeDisplayTitle(rawTitle: string | undefined, hostname: string): string {
  const trimmed = (rawTitle ?? "").replace(/\s+/g, " ").trim();
  if (trimmed.length === 0) return hostname;
  return trimmed.length > 180 ? `${trimmed.slice(0, 179)}…` : trimmed;
}

export async function initPopupController(
  refs: PopupDomRefs,
  deps: PopupControllerDeps,
): Promise<void> {
  let capturableUrl: string | null = null;
  let busy = false;

  const setFeedback = (message: string | null) => {
    if (!message) {
      refs.feedbackEl.hidden = true;
      refs.feedbackEl.textContent = "";
      return;
    }
    refs.feedbackEl.hidden = false;
    refs.feedbackEl.textContent = message;
  };

  let activeTab: chrome.tabs.Tab | undefined;
  try {
    activeTab = await deps.queryActiveTab();
  } catch {
    activeTab = undefined;
  }

  refs.loadingSection.hidden = true;

  const check = validateCapturableUrl(activeTab?.url, { saveDueOrigin: deps.saveDueOrigin });
  if (!check.valid) {
    refs.capturableSection.hidden = true;
    refs.restrictedSection.hidden = false;
    refs.restrictedReasonEl.textContent = check.error;
    refs.saveBtn.disabled = true;
    refs.libraryBtn.textContent = "Open SaveDue";
  } else {
    capturableUrl = check.originalUrl;
    refs.restrictedSection.hidden = true;
    refs.capturableSection.hidden = false;
    // Strictly render untrusted webpage titles and URLs as plain text.
    refs.pageTitleEl.textContent = normalizeDisplayTitle(activeTab?.title, check.hostname);
    refs.pageUrlEl.textContent = formatUrlPreview(check.originalUrl);
    refs.saveBtn.disabled = false;
    refs.libraryBtn.textContent = "Open my library";
  }

  refs.saveBtn.addEventListener("click", () => {
    if (busy || !capturableUrl) return;
    busy = true;
    refs.saveBtn.disabled = true;
    setFeedback("Opening SaveDue capture window…");
    void (async () => {
      try {
        const outcome = await captureAndOpen(capturableUrl, {
          saveDueOrigin: deps.saveDueOrigin,
          title: activeTab?.title,
          ...(deps.launcher ? { launcher: deps.launcher } : {}),
        });
        if (!outcome.ok) {
          setFeedback(outcome.error);
          busy = false;
          refs.saveBtn.disabled = true;
          return;
        }
        // Never show "Saved" here — opening the capture window does not save the link.
        deps.closePopup();
      } catch {
        setFeedback("Unable to open SaveDue right now. Please try opening your library.");
        busy = false;
        refs.saveBtn.disabled = false;
      }
    })();
  });

  refs.libraryBtn.addEventListener("click", () => {
    if (busy) return;
    busy = true;
    refs.libraryBtn.disabled = true;
    void (async () => {
      try {
        await openSaveDuePath(capturableUrl ? "/app" : "/", {
          saveDueOrigin: deps.saveDueOrigin,
          ...(deps.launcher ? { launcher: deps.launcher } : {}),
        });
        deps.closePopup();
      } catch {
        setFeedback("Unable to open SaveDue in a new tab right now.");
        busy = false;
        refs.libraryBtn.disabled = false;
      }
    })();
  });
}

function bootstrap(): void {
  if (typeof document === "undefined" || typeof chrome === "undefined" || !chrome.tabs) {
    return;
  }
  const refs = getDomRefs(document);
  if (!refs) return;
  void initPopupController(refs, {
    queryActiveTab: async () => {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      return tabs[0];
    },
    saveDueOrigin: getSaveDueOrigin(),
    closePopup: () => window.close(),
  });
}

bootstrap();
