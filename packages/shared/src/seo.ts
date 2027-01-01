/**
 * Centralised, Zod-free, browser- and Node-safe SEO policy, route metadata,
 * sitemap, robots.txt, prerender validation, and JSON-LD structured-data
 * definitions for SaveDue.
 *
 * Security invariants:
 * - Never derives canonical URLs, sitemap URLs, robots URLs, or redirect
 *   destinations from untrusted `Host` or `X-Forwarded-Host` headers.
 *   Always uses `CANONICAL_SITE_ORIGIN`.
 * - Request `Host` header is inspected strictly via `parseStrictRequestHostname()`
 *   against `CANONICAL_SITE_HOST` solely to decide whether to permit indexing
 *   (so legacy Render hostnames and unexpected hosts fail closed to `noindex`).
 * - Never includes private user data, emails, tokens, or account routes in
 *   public metadata, structured data, or sitemap output.
 * - Uses `safeJsonLdStringify()` so `<script type="application/ld+json">`
 *   cannot break out of its element context.
 */

export const CANONICAL_SITE_ORIGIN = "https://savedue.online";
export const CANONICAL_SITE_HOST = "savedue.online";
export const SEO_SITE_NAME = "SaveDue";
export const SEO_LOCALE = "en_GB";
export const SEO_LANGUAGE = "en-GB";
export const DEFAULT_OG_IMAGE_PATH = "/og-image.png";
export const DEFAULT_OG_IMAGE_URL = `${CANONICAL_SITE_ORIGIN}${DEFAULT_OG_IMAGE_PATH}`;
export const DEFAULT_OG_IMAGE_WIDTH = 1200;
export const DEFAULT_OG_IMAGE_HEIGHT = 630;
export const DEFAULT_OG_IMAGE_ALT =
  "SaveDue bookmark manager preview: Save what matters. Remember why. Revisit when it counts.";

export type SeoRouteClassification = "indexable" | "noindex_known" | "unknown";

export type SeoIndexingMode =
  "canonical_production" | "non_canonical_production_host" | "non_production";

export interface IndexableSeoRoute {
  readonly path: "/" | "/extension";
  readonly canonicalUrl: string;
  readonly title: string;
  readonly description: string;
  readonly ogType: "website";
  readonly ogImageUrl: string;
  readonly ogImageWidth: number;
  readonly ogImageHeight: number;
  readonly ogImageAlt: string;
  readonly prerenderFile: string;
}

export const INDEXABLE_SEO_ROUTES: readonly IndexableSeoRoute[] = [
  {
    path: "/",
    canonicalUrl: `${CANONICAL_SITE_ORIGIN}/`,
    title: "SaveDue – Bookmark Manager with Notes & Reminders",
    description:
      "Save useful links, organise bookmarks, add private notes and set revisit reminders. Discover a smarter way to manage links with optional AI assistance.",
    ogType: "website",
    ogImageUrl: DEFAULT_OG_IMAGE_URL,
    ogImageWidth: DEFAULT_OG_IMAGE_WIDTH,
    ogImageHeight: DEFAULT_OG_IMAGE_HEIGHT,
    ogImageAlt: DEFAULT_OG_IMAGE_ALT,
    prerenderFile: "seo/home.html",
  },
  {
    path: "/extension",
    canonicalUrl: `${CANONICAL_SITE_ORIGIN}/extension`,
    title: "SaveDue Browser Extension Guide – Manual Setup for Chrome, Edge & Brave",
    description:
      "Learn how SaveDue's lightweight Manifest V3 browser extension works and how to install it manually when a release package is approved. Capture links with notes and revisit reminders.",
    ogType: "website",
    ogImageUrl: DEFAULT_OG_IMAGE_URL,
    ogImageWidth: DEFAULT_OG_IMAGE_WIDTH,
    ogImageHeight: DEFAULT_OG_IMAGE_HEIGHT,
    ogImageAlt: DEFAULT_OG_IMAGE_ALT,
    prerenderFile: "seo/extension.html",
  },
] as const;

const INDEXABLE_ROUTE_MAP = new Map<string, IndexableSeoRoute>(
  INDEXABLE_SEO_ROUTES.map((route) => [route.path, route]),
);

const NOINDEX_KNOWN_EXACT_PATHS = new Map<string, string>([
  ["/register", "Create account · SaveDue"],
  ["/sign-in", "Sign in · SaveDue"],
  ["/forgot-password", "Reset password · SaveDue"],
  ["/reset-password", "Choose new password · SaveDue"],
  ["/verify-email-pending", "Verify email · SaveDue"],
  ["/verify-email", "Verify email · SaveDue"],
  ["/account-deleted", "Account deleted · SaveDue"],
  ["/unsubscribe", "Unsubscribe · SaveDue"],
  ["/capture", "Quick capture · SaveDue"],
  ["/app", "Library · SaveDue"],
  ["/app/dashboard", "Dashboard · SaveDue"],
  ["/app/owner", "Owner overview · SaveDue"],
  ["/app/reminders", "Reminders · SaveDue"],
  ["/app/notifications", "Notifications · SaveDue"],
  ["/app/resources/new", "Save link · SaveDue"],
  ["/app/categories", "Categories · SaveDue"],
  ["/app/tags", "Tags · SaveDue"],
  ["/settings", "Account Settings · SaveDue"],
  ["/settings/profile", "Account Settings · SaveDue"],
  ["/settings/password", "Account Settings · SaveDue"],
  ["/settings/sessions", "Account Settings · SaveDue"],
  ["/settings/delete-account", "Delete account · SaveDue"],
]);

const EDIT_RESOURCE_PATH_RE = /^\/app\/resources\/[^/]+\/edit$/;
const DETAIL_RESOURCE_PATH_RE = /^\/app\/resources\/[^/]+$/;

/**
 * Strips query strings and fragments while preserving the exact pathname
 * (including trailing and duplicate slashes) so SEO classification matches
 * the exact Fastify static router and React `switch (location.pathname)` router.
 */
export function stripSeoQueryAndHash(rawPathOrUrl: string): string {
  const qIdx = rawPathOrUrl.indexOf("?");
  const hIdx = rawPathOrUrl.indexOf("#");
  let endIdx = rawPathOrUrl.length;
  if (qIdx >= 0 && qIdx < endIdx) endIdx = qIdx;
  if (hIdx >= 0 && hIdx < endIdx) endIdx = hIdx;
  return rawPathOrUrl.slice(0, endIdx) || "/";
}

/**
 * Classifies an exact URL pathname using the exact same matching semantics as
 * `apps/web/src/App.tsx`. Duplicate-slash variants (e.g. `/extension//`, `//`),
 * unexpected trailing slashes (e.g. `/sign-in/`), and removed/unknown routes
 * classify strictly as `"unknown"` so the server returns genuine HTTP 404.
 */
export function classifyRouteForSeo(rawPathname: string): SeoRouteClassification {
  const pathname = stripSeoQueryAndHash(rawPathname);
  if (INDEXABLE_ROUTE_MAP.has(pathname)) {
    return "indexable";
  }
  if (
    NOINDEX_KNOWN_EXACT_PATHS.has(pathname) ||
    EDIT_RESOURCE_PATH_RE.test(pathname) ||
    DETAIL_RESOURCE_PATH_RE.test(pathname)
  ) {
    return "noindex_known";
  }
  return "unknown";
}

export function getIndexableRouteConfig(rawPathname: string): IndexableSeoRoute | null {
  return INDEXABLE_ROUTE_MAP.get(stripSeoQueryAndHash(rawPathname)) ?? null;
}

export interface ResolvedPageSeo {
  classification: SeoRouteClassification;
  title: string;
  description: string;
  canonicalUrl: string | null;
  robots: "index, follow" | "noindex, nofollow";
  og: {
    type: "website";
    title: string;
    description: string;
    url: string;
    siteName: string;
    locale: string;
    imageUrl: string;
    imageWidth: number;
    imageHeight: number;
    imageAlt: string;
  } | null;
  twitter: {
    card: "summary_large_image";
    title: string;
    description: string;
    imageUrl: string;
    imageAlt: string;
  } | null;
  jsonLd: Record<string, unknown> | null;
}

export function buildHomeJsonLd(): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${CANONICAL_SITE_ORIGIN}/#website`,
        name: SEO_SITE_NAME,
        url: `${CANONICAL_SITE_ORIGIN}/`,
        inLanguage: SEO_LANGUAGE,
        description: INDEXABLE_SEO_ROUTES[0]!.description,
      },
      {
        "@type": "WebApplication",
        "@id": `${CANONICAL_SITE_ORIGIN}/#application`,
        name: SEO_SITE_NAME,
        url: `${CANONICAL_SITE_ORIGIN}/`,
        description: INDEXABLE_SEO_ROUTES[0]!.description,
        applicationCategory: "UtilitiesApplication",
        operatingSystem: "All",
        browserRequirements: "Requires JavaScript",
        inLanguage: SEO_LANGUAGE,
        image: DEFAULT_OG_IMAGE_URL,
      },
    ],
  };
}

export function buildExtensionJsonLd(): Record<string, unknown> {
  const extRoute = INDEXABLE_SEO_ROUTES[1]!;
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "@id": `${CANONICAL_SITE_ORIGIN}/extension#software`,
    name: "SaveDue Browser Extension",
    url: extRoute.canonicalUrl,
    description: extRoute.description,
    applicationCategory: "BrowserApplication",
    operatingSystem: "Desktop Chromium (Google Chrome, Microsoft Edge, Brave)",
    softwareVersion: "1.0.0",
    inLanguage: SEO_LANGUAGE,
    image: DEFAULT_OG_IMAGE_URL,
  };
}

export function getRouteSeoMetadata(rawPathname: string): ResolvedPageSeo {
  const pathname = stripSeoQueryAndHash(rawPathname);
  const indexable = INDEXABLE_ROUTE_MAP.get(pathname);
  if (indexable) {
    return {
      classification: "indexable",
      title: indexable.title,
      description: indexable.description,
      canonicalUrl: indexable.canonicalUrl,
      robots: "index, follow",
      og: {
        type: indexable.ogType,
        title: indexable.title,
        description: indexable.description,
        url: indexable.canonicalUrl,
        siteName: SEO_SITE_NAME,
        locale: SEO_LOCALE,
        imageUrl: indexable.ogImageUrl,
        imageWidth: indexable.ogImageWidth,
        imageHeight: indexable.ogImageHeight,
        imageAlt: indexable.ogImageAlt,
      },
      twitter: {
        card: "summary_large_image",
        title: indexable.title,
        description: indexable.description,
        imageUrl: indexable.ogImageUrl,
        imageAlt: indexable.ogImageAlt,
      },
      jsonLd: pathname === "/" ? buildHomeJsonLd() : buildExtensionJsonLd(),
    };
  }

  let title = `Not found · ${SEO_SITE_NAME}`;
  let classification: SeoRouteClassification = "unknown";
  if (NOINDEX_KNOWN_EXACT_PATHS.has(pathname)) {
    title = NOINDEX_KNOWN_EXACT_PATHS.get(pathname)!;
    classification = "noindex_known";
  } else if (EDIT_RESOURCE_PATH_RE.test(pathname)) {
    title = `Edit link · ${SEO_SITE_NAME}`;
    classification = "noindex_known";
  } else if (DETAIL_RESOURCE_PATH_RE.test(pathname)) {
    title = `Saved link · ${SEO_SITE_NAME}`;
    classification = "noindex_known";
  }

  return {
    classification,
    title,
    description: `${SEO_SITE_NAME} personal bookmark manager.`,
    canonicalUrl: null,
    robots: "noindex, nofollow",
    og: null,
    twitter: null,
    jsonLd: null,
  };
}

/**
 * Safely serialises a JSON-LD object for embedding inside a
 * `<script type="application/ld+json">` tag without allowing tag breakout.
 */
export function safeJsonLdStringify(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Validates that a build-time prerendered HTML artifact contains the required
 * metadata, canonical link, robots directive, JSON-LD block, and meaningful
 * non-empty semantic `<h1>` content inside `<div id="root">`.
 *
 * Returns a list of validation error messages (empty array means valid).
 */
export function validatePrerenderedRouteHtml(
  routePath: "/" | "/extension",
  html: string,
): string[] {
  const errors: string[] = [];
  const route = INDEXABLE_ROUTE_MAP.get(routePath);
  if (!route) {
    return [`Unknown indexable route "${routePath}"`];
  }
  if (!html || !html.trim()) {
    return [`Prerendered HTML for "${routePath}" is empty`];
  }

  const expectedTitle = `<title>${escapeHtmlText(route.title)}</title>`;
  if (!html.includes(expectedTitle)) {
    errors.push(`Missing or mismatched <title> for "${routePath}"`);
  }

  const expectedDesc = `<meta name="description" content="${escapeHtmlAttr(route.description)}" />`;
  if (!html.includes(expectedDesc)) {
    errors.push(`Missing or mismatched meta description for "${routePath}"`);
  }

  const expectedCanonical = `<link rel="canonical" href="${escapeHtmlAttr(route.canonicalUrl)}" />`;
  if (!html.includes(expectedCanonical)) {
    errors.push(`Missing or mismatched canonical link for "${routePath}"`);
  }

  if (!html.includes('<meta name="robots" content="index, follow" />')) {
    errors.push(`Missing index, follow robots directive for "${routePath}"`);
  }

  if (/content=["'][^"']*noindex/i.test(html)) {
    errors.push(`Unexpected noindex directive inside prerendered "${routePath}"`);
  }

  if (!html.includes('<script type="application/ld+json" data-sd-seo="jsonld">')) {
    errors.push(`Missing JSON-LD structured data block for "${routePath}"`);
  }

  const rootMatch = /<div id="root">([\s\S]*?)<\/div>\s*<\/body>/i.exec(html);
  const rootInner = rootMatch?.[1]?.trim() ?? "";
  if (!rootInner) {
    errors.push(`Empty <div id="root"> container in prerendered "${routePath}"`);
  } else if (!/<h1[\s>]/i.test(rootInner)) {
    errors.push(`Missing <h1> heading inside <div id="root"> for "${routePath}"`);
  }

  return errors;
}

/**
 * Generates the standards-compliant XML sitemap listing ONLY approved,
 * canonical, indexable public URLs. Omits fabricated `lastmod`, `priority`,
 * and `changefreq` tags.
 */
export function buildSitemapXml(): string {
  const urls = INDEXABLE_SEO_ROUTES.map(
    (route) => `  <url>\n    <loc>${escapeXml(route.canonicalUrl)}</loc>\n  </url>`,
  ).join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    urls,
    "</urlset>",
    "",
  ].join("\n");
}

/**
 * Returns true strictly when server configuration targets the live production
 * canonical origin (`NODE_ENV=production` and `APP_PUBLIC_ORIGIN=https://savedue.online`).
 * Note: This alone does NOT authorise indexing for an individual request —
 * use `resolveRequestIndexingMode()` so legacy Render or unexpected request
 * `Host` headers are strictly excluded.
 */
export function isProductionCanonicalEnvironment(
  nodeEnv: string | undefined,
  appPublicOrigin: string | undefined,
): boolean {
  const normalizedOrigin = (appPublicOrigin ?? "").trim().replace(/\/+$/, "");
  return nodeEnv === "production" && normalizedOrigin === CANONICAL_SITE_ORIGIN;
}

/**
 * Strictly parses an HTTP `Host` header into a lowercase DNS hostname,
 * permitting an optional `:443` port for HTTPS canonical host matching.
 * Rejects multi-value, whitespace-containing, non-443 explicit ports, IPv6,
 * or malformed host values (returning `null`, which fails closed to `noindex`).
 */
export function parseStrictCanonicalCandidateHost(
  rawHostHeader: string | undefined,
): string | null {
  if (!rawHostHeader) return null;
  const trimmed = rawHostHeader.trim();
  if (!trimmed || trimmed.includes(",") || /\s/.test(trimmed)) return null;
  const match = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(trimmed);
  if (!match) return null;
  const port = match[2];
  if (port !== undefined && port !== "443") return null;
  const hostname = match[1]!.toLowerCase();
  const normalized = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  return normalized || null;
}

/**
 * Resolves the indexing policy for a single HTTP request.
 *
 * Security invariant: Inspects ONLY the server's configured `NODE_ENV`,
 * `APP_PUBLIC_ORIGIN`, and the immediate HTTP `Host` header — never
 * `X-Forwarded-Host`. On Render, custom-domain routing matches strictly on
 * `Host` (`savedue.online` vs `savedue-private-beta.onrender.com`).
 */
export function resolveRequestIndexingMode(
  nodeEnv: string | undefined,
  appPublicOrigin: string | undefined,
  rawHostHeader: string | undefined,
): SeoIndexingMode {
  if (!isProductionCanonicalEnvironment(nodeEnv, appPublicOrigin)) {
    return "non_production";
  }
  const hostname = parseStrictCanonicalCandidateHost(rawHostHeader);
  if (hostname === CANONICAL_SITE_HOST) {
    return "canonical_production";
  }
  return "non_canonical_production_host";
}

/**
 * Rewrites `<meta name="robots" content="index, follow" />` inside a served
 * prerendered HTML document to `noindex, nofollow` when responding on a
 * non-canonical host or non-production environment so HTML meta and HTTP
 * `X-Robots-Tag` headers never contradict each other.
 */
export function applyNoindexToPrerenderedHtml(html: string): string {
  return html.replace(
    /<meta\s+name="robots"\s+content="index,\s*follow"\s*\/?>/i,
    '<meta name="robots" content="noindex, nofollow" />',
  );
}

/**
 * Generates `robots.txt` for each indexing mode:
 * - `canonical_production`: allows crawling and declares the canonical sitemap.
 * - `non_canonical_production_host` (e.g. legacy `*.onrender.com` hostname):
 *   allows crawling WITHOUT a sitemap so search engines can reliably discover
 *   the `X-Robots-Tag: noindex, nofollow` header and `<meta name="robots">`
 *   tag (rather than leaving URLs "indexed, though blocked by robots.txt").
 * - `non_production`: disallows crawling and omits the sitemap (paired with
 *   `X-Robots-Tag: noindex, nofollow` on every response).
 */
export function buildRobotsTxt(
  options: { mode: SeoIndexingMode } | { allowIndexing: boolean },
): string {
  const mode: SeoIndexingMode =
    "mode" in options
      ? options.mode
      : options.allowIndexing
        ? "canonical_production"
        : "non_production";

  if (mode === "canonical_production") {
    return ["User-agent: *", "Allow: /", `Sitemap: ${CANONICAL_SITE_ORIGIN}/sitemap.xml`, ""].join(
      "\n",
    );
  }
  if (mode === "non_canonical_production_host") {
    // Allow crawlers to fetch and observe X-Robots-Tag: noindex, nofollow.
    return ["User-agent: *", "Allow: /", ""].join("\n");
  }
  return ["User-agent: *", "Disallow: /", ""].join("\n");
}
