/**
 * Public product name used in the SaveDue web application.
 * Internal workspace package and database identifiers retain `saved-resources`.
 */
export const APP_DISPLAY_NAME = "SaveDue";
export const APP_DISPLAY_TAGLINE =
  "Save links immediately, keep them organised with notes and tags, and revisit them when it matters.";

/**
 * Neutral internal identifier retained for package, API, and migration stability.
 */
export const APP_SLUG = "saved-resources";
export const APP_WORKING_NAME = "Saved Resources";
export const APP_WORKING_TAGLINE =
  "Save online resources immediately, understand them later, and revisit them when it matters.";

/**
 * Optional non-secret request headers sent by authenticated browser clients to
 * verify the active cookie still matches the tab's displayed user/session.
 * These headers NEVER grant authentication or authorisation.
 */
export const EXPECTED_USER_ID_HEADER = "x-sr-expected-user-id";
export const EXPECTED_SESSION_ID_HEADER = "x-sr-expected-session-id";
export const SESSION_CONTEXT_MISMATCH_CODE = "SESSION_CONTEXT_MISMATCH";
