/**
 * Formats an IANA timezone into a readable label while keeping the raw IANA
 * identifier as the underlying `<option value>`. Falls back cleanly on
 * restricted runtimes without throwing.
 */
export function formatTimezoneLabel(ianaTz: string): string {
  const friendlyPlace = ianaTz.replace(/_/g, " ").replace(/\//g, " / ");
  if (ianaTz === "UTC") {
    return "UTC — Coordinated Universal Time";
  }
  try {
    const now = new Date();
    const offsetPart = new Intl.DateTimeFormat("en-US", {
      timeZone: ianaTz,
      timeZoneName: "shortOffset",
    })
      .formatToParts(now)
      .find((part) => part.type === "timeZoneName")?.value;
    const longPart = new Intl.DateTimeFormat("en-US", {
      timeZone: ianaTz,
      timeZoneName: "long",
    })
      .formatToParts(now)
      .find((part) => part.type === "timeZoneName")?.value;
    const normalizedOffset = offsetPart ? offsetPart.replace("GMT", "UTC") : "";
    if (longPart && normalizedOffset) {
      return `${friendlyPlace} — ${longPart} (${normalizedOffset})`;
    }
    if (normalizedOffset) {
      return `${friendlyPlace} (${normalizedOffset})`;
    }
  } catch {
    // Fall back to the raw readable identifier below.
  }
  return friendlyPlace;
}

/**
 * Derives a conservative, human-readable browser and operating-system label
 * strictly from common unambiguous User-Agent tokens. Never invents locations
 * or hardware details and avoids exposing raw UA strings prominently.
 */
export function describeSessionDevice(userAgent: string | null | undefined): string {
  if (!userAgent || typeof userAgent !== "string") {
    return "Browser or client device";
  }

  let browser = "";
  if (/EdgA?\/|EdgiOS\//i.test(userAgent)) {
    browser = "Edge";
  } else if (/OPR\/|OPiOS\/|Opera/i.test(userAgent)) {
    browser = "Opera";
  } else if (/Firefox\/|FxiOS\//i.test(userAgent)) {
    browser = "Firefox";
  } else if (/SamsungBrowser\//i.test(userAgent)) {
    browser = "Samsung Internet";
  } else if (/Chrome\/|CriOS\//i.test(userAgent)) {
    browser = "Chrome";
  } else if (/Safari\//i.test(userAgent) && /Version\//i.test(userAgent)) {
    browser = "Safari";
  }

  let os = "";
  if (/iPhone/i.test(userAgent)) {
    os = "iPhone";
  } else if (/iPad/i.test(userAgent)) {
    os = "iPad";
  } else if (/Android/i.test(userAgent)) {
    os = "Android";
  } else if (/Windows/i.test(userAgent)) {
    os = "Windows";
  } else if (/CrOS/i.test(userAgent)) {
    os = "ChromeOS";
  } else if (/Macintosh|Mac OS X/i.test(userAgent)) {
    os = "macOS";
  } else if (/Linux/i.test(userAgent)) {
    os = "Linux";
  }

  if (browser && os) return `${browser} on ${os}`;
  if (browser) return `${browser} browser`;
  if (os) return `${os} device`;
  return "Browser or client device";
}
