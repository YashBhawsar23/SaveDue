/**
 * Centralised, Zod-free, browser- and Node-safe SEO policy, route metadata,
 * sitemap, robots.txt, and JSON-LD structured-data definitions for SaveDue.
 *
 * Security invariants:
 * - Never derives canonical URLs, sitemap URLs, or robots URLs from untrusted
 *   request Host headers. Always uses `CANONICAL_SITE_ORIGIN`.
 * - Never includes private user data, emails, tokens, or account routes in
 *   public metadata, structured data, or sitemap output.
 * - Uses `safeJsonLdStringify()` so `<script type="application/ld+json">`
 *   cannot break out of its element context.
 */

export const CANONICAL_SITE_ORIGIN = "https://savedue.online";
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
    title: "SaveDue Browser Extension – Save Links from Chrome, Edge & Brave",
    description:
      "Install the lightweight SaveDue Manifest V3 browser extension to capture webpages and hyperlinks directly into your personal library with notes and revisit reminders.",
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

export function normalizeSeoPathname(rawPathname: string): string {
  const withoutQueryOrHash = rawPathname.split(/[?#]/, 1)[0] ?? "/";
  if (!withoutQueryOrHash || withoutQueryOrHash === "/") return "/";
  const collapsed = withoutQueryOrHash.replace(/\/{2,}/g, "/");
  return collapsed.endsWith("/") && collapsed.length > 1 ? collapsed.slice(0, -1) : collapsed;
}

export function classifyRouteForSeo(rawPathname: string): SeoRouteClassification {
  const pathname = normalizeSeoPathname(rawPathname);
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
  return INDEXABLE_ROUTE_MAP.get(normalizeSeoPathname(rawPathname)) ?? null;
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
  const pathname = normalizeSeoPathname(rawPathname);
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
 * Returns true strictly for the live production canonical origin so staging,
 * preview, Render-subdomain, and local environments never request indexing.
 */
export function isProductionCanonicalEnvironment(
  nodeEnv: string | undefined,
  appPublicOrigin: string | undefined,
): boolean {
  const normalizedOrigin = (appPublicOrigin ?? "").trim().replace(/\/+$/, "");
  return nodeEnv === "production" && normalizedOrigin === CANONICAL_SITE_ORIGIN;
}

/**
 * Generates `robots.txt` for production (allowing crawlers and declaring the
 * absolute sitemap URL) or non-production environments (disallowing crawling).
 */
export function buildRobotsTxt(options: { allowIndexing: boolean }): string {
  if (!options.allowIndexing) {
    return ["User-agent: *", "Disallow: /", ""].join("\n");
  }
  return ["User-agent: *", "Allow: /", `Sitemap: ${CANONICAL_SITE_ORIGIN}/sitemap.xml`, ""].join(
    "\n",
  );
}
