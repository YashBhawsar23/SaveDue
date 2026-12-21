export interface WebConfig {
  apiBaseUrl: string;
}

/**
 * Validates the public frontend API base URL configuration.
 * An empty string keeps requests same-origin (proxied to the API in local dev).
 */
export function parseApiBaseUrl(rawValue: string | undefined): string {
  const trimmed = rawValue?.trim() ?? "";
  if (trimmed === "") {
    return "";
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid VITE_API_BASE_URL: must be an empty string or a valid HTTP(S) URL.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Invalid VITE_API_BASE_URL: only http: and https: protocols are allowed.");
  }

  return trimmed.replace(/\/+$/, "");
}

export function loadWebConfig(): WebConfig {
  return {
    apiBaseUrl: parseApiBaseUrl(import.meta.env.VITE_API_BASE_URL),
  };
}
