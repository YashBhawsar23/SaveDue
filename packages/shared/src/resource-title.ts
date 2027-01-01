/**
 * Centralised, Zod-free, browser- and Node-safe intelligent resource title
 * sanitisation, quality evaluation, URL-slug fallback generation, and
 * display-title resolution for SaveDue.
 *
 * Security invariants:
 * - Zero outbound network requests, zero DOM execution, zero Node-only imports.
 * - Never derives titles from query parameters, fragments, credentials, tokens,
 *   or session identifiers — URL fallback reads strictly `pathname`.
 * - Rejects or deprioritises error pages, CAPTCHA/bot walls, loading stubs,
 *   generic login prompts, raw URLs, and hostname-only labels contextually.
 * - Strictly plain-text output (strips control chars, decodes common HTML
 *   entities once, never interprets markup, truncates on Unicode code-point
 *   boundaries).
 * - Never fabricates unsupported facts, durations, genders, names, locations,
 *   or outcomes.
 */

export const RESOURCE_TITLE_MAX_CODE_POINTS = 300;

export type ResourceTitleSource =
  "manual" | "content" | "metadata" | "capture" | "url_slug" | "hostname";

export interface ResolvedResourceTitle {
  title: string;
  source: ResourceTitleSource;
  /** True when the title came from an explicit user-authored/approved field. */
  isUserAuthored: boolean;
}

export interface ResolveResourceTitleInput {
  /** Explicit user-authored or user-approved title (`resources.user_title`). */
  userTitle?: string | null | undefined;
  /** Best extracted webpage/metadata title (`resource_extractions.extracted_title`). */
  extractedTitle?: string | null | undefined;
  /** Optional hint indicating whether `extractedTitle` came from content vs metadata. */
  extractedTitleSource?: "content" | "metadata" | undefined;
  /** Optional browser-captured title (e.g. from SaveDue MV3 extension preview). */
  captureTitle?: string | null | undefined;
  /** Original or normalised resource URL (only `pathname` and `hostname` are inspected). */
  url: string;
  /** Optional known site name (used only to detect generic site-only titles). */
  siteName?: string | null | undefined;
}

export type TitleQualityRejectionReason =
  | "empty"
  | "url_like"
  | "hostname_only"
  | "site_name_only"
  | "error_page"
  | "bot_challenge"
  | "loading_placeholder"
  | "generic_auth_wall"
  | "generic_nav_label"
  | "excessive_repetition"
  | "script_like";

export interface TitleQualityAssessment {
  usable: boolean;
  sanitized: string | null;
  reason: TitleQualityRejectionReason | null;
  wordCount: number;
  isGeneric: boolean;
}

const MINOR_LOWERCASE_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "but",
  "by",
  "for",
  "from",
  "in",
  "into",
  "nor",
  "of",
  "on",
  "or",
  "over",
  "per",
  "the",
  "to",
  "up",
  "via",
  "with",
]);

const ACRONYM_MAP = new Map<string, string>([
  ["ai", "AI"],
  ["api", "API"],
  ["apis", "APIs"],
  ["aria", "ARIA"],
  ["aws", "AWS"],
  ["cdn", "CDN"],
  ["ci", "CI"],
  ["cd", "CD"],
  ["cli", "CLI"],
  ["cpu", "CPU"],
  ["crud", "CRUD"],
  ["csp", "CSP"],
  ["css", "CSS"],
  ["csv", "CSV"],
  ["db", "DB"],
  ["dns", "DNS"],
  ["dom", "DOM"],
  ["dx", "DX"],
  ["gcp", "GCP"],
  ["gpu", "GPU"],
  ["hr", "HR"],
  ["html", "HTML"],
  ["http", "HTTP"],
  ["https", "HTTPS"],
  ["iaas", "IaaS"],
  ["iam", "IAM"],
  ["ide", "IDE"],
  ["io", "IO"],
  ["iot", "IoT"],
  ["ip", "IP"],
  ["it", "IT"],
  ["jpg", "JPG"],
  ["js", "JS"],
  ["json", "JSON"],
  ["jwt", "JWT"],
  ["llm", "LLM"],
  ["llms", "LLMs"],
  ["ml", "ML"],
  ["ms", "MS"],
  ["mv3", "MV3"],
  ["nlp", "NLP"],
  ["orm", "ORM"],
  ["os", "OS"],
  ["paas", "PaaS"],
  ["pdf", "PDF"],
  ["php", "PHP"],
  ["png", "PNG"],
  ["pwa", "PWA"],
  ["qa", "QA"],
  ["ram", "RAM"],
  ["rbac", "RBAC"],
  ["rest", "REST"],
  ["rls", "RLS"],
  ["saas", "SaaS"],
  ["sdk", "SDK"],
  ["seo", "SEO"],
  ["sql", "SQL"],
  ["sre", "SRE"],
  ["ssd", "SSD"],
  ["ssh", "SSH"],
  ["ssl", "SSL"],
  ["ssr", "SSR"],
  ["svg", "SVG"],
  ["tls", "TLS"],
  ["ts", "TS"],
  ["ui", "UI"],
  ["uri", "URI"],
  ["url", "URL"],
  ["urls", "URLs"],
  ["usb", "USB"],
  ["ux", "UX"],
  ["vpc", "VPC"],
  ["vpn", "VPN"],
  ["wcag", "WCAG"],
  ["xml", "XML"],
  ["xss", "XSS"],
  ["yaml", "YAML"],
]);

const BRAND_CASING_MAP = new Map<string, string>([
  ["android", "Android"],
  ["bigquery", "BigQuery"],
  ["cloudflare", "Cloudflare"],
  ["devops", "DevOps"],
  ["docker", "Docker"],
  ["elasticsearch", "Elasticsearch"],
  ["fastify", "Fastify"],
  ["firefox", "Firefox"],
  ["github", "GitHub"],
  ["gitlab", "GitLab"],
  ["graphql", "GraphQL"],
  ["grpc", "gRPC"],
  ["ios", "iOS"],
  ["iphone", "iPhone"],
  ["ipad", "iPad"],
  ["javascript", "JavaScript"],
  ["jquery", "jQuery"],
  ["kubernetes", "Kubernetes"],
  ["linkedin", "LinkedIn"],
  ["linux", "Linux"],
  ["macos", "macOS"],
  ["mongodb", "MongoDB"],
  ["mysql", "MySQL"],
  ["nextjs", "Next.js"],
  ["nodejs", "Node.js"],
  ["oauth", "OAuth"],
  ["openapi", "OpenAPI"],
  ["playwright", "Playwright"],
  ["postgresql", "PostgreSQL"],
  ["postgres", "Postgres"],
  ["pwc", "PwC"],
  ["python", "Python"],
  ["pytorch", "PyTorch"],
  ["react", "React"],
  ["redis", "Redis"],
  ["tailwind", "Tailwind"],
  ["typescript", "TypeScript"],
  ["vitest", "Vitest"],
  ["vscode", "VS Code"],
  ["webpack", "webpack"],
  ["wordpress", "WordPress"],
  ["youtube", "YouTube"],
]);

const GENERIC_PATH_SEGMENTS = new Set([
  "a",
  "about",
  "all",
  "app",
  "archive",
  "archives",
  "article",
  "articles",
  "blog",
  "browse",
  "career",
  "careers",
  "categories",
  "category",
  "content",
  "course",
  "courses",
  "default",
  "detail",
  "details",
  "doc",
  "docs",
  "document",
  "documents",
  "en",
  "en-au",
  "en-ca",
  "en-gb",
  "en-in",
  "en-us",
  "explore",
  "feed",
  "global",
  "home",
  "html",
  "id",
  "in",
  "index",
  "info",
  "item",
  "items",
  "job",
  "jobs",
  "latest",
  "learn",
  "link",
  "list",
  "news",
  "node",
  "page",
  "pages",
  "post",
  "posts",
  "product",
  "products",
  "public",
  "read",
  "ref",
  "resource",
  "resources",
  "s",
  "search",
  "share",
  "shop",
  "site",
  "stories",
  "story",
  "tag",
  "tags",
  "topic",
  "topics",
  "v",
  "video",
  "videos",
  "view",
  "watch",
  "web",
  "www",
  "dp",
  "gp",
  "p",
  "c",
  "d",
  "r",
]);

const GENERIC_SINGLE_WORD_TITLES = new Set([
  "home",
  "welcome",
  "index",
  "untitled",
  "document",
  "article",
  "page",
  "webpage",
  "website",
  "search",
  "careers",
  "jobs",
  "news",
  "blog",
  "shop",
  "store",
  "portal",
  "dashboard",
  "app",
  "main",
  "guide",
  "docs",
  "tutorial",
  "overview",
  "details",
  "detail",
  "summary",
  "reference",
  "profile",
  "account",
  "story",
  "post",
  "product",
  "listing",
  "item",
]);

const NAMED_HTML_ENTITIES = new Map<string, string>([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&apos;", "'"],
  ["&#39;", "'"],
  ["&nbsp;", " "],
  ["&ndash;", "–"],
  ["&mdash;", "—"],
  ["&hellip;", "…"],
  ["&rsquo;", "’"],
  ["&lsquo;", "‘"],
  ["&rdquo;", "”"],
  ["&ldquo;", "“"],
  ["&middot;", "·"],
  ["&bull;", "•"],
]);

function decodeCommonHtmlEntitiesOnce(raw: string): string {
  return raw.replace(
    /&(?:amp|lt|gt|quot|apos|nbsp|ndash|mdash|hellip|rsquo|lsquo|rdquo|ldquo|middot|bull|#39|#x[0-9a-f]{1,6}|#[0-9]{1,7});/gi,
    (match) => {
      const lower = match.toLowerCase();
      const named = NAMED_HTML_ENTITIES.get(lower);
      if (named !== undefined) return named;
      if (lower.startsWith("&#x")) {
        const cp = Number.parseInt(lower.slice(3, -1), 16);
        if (
          Number.isInteger(cp) &&
          cp >= 0x20 &&
          cp <= 0x10ffff &&
          !(cp >= 0xd800 && cp <= 0xdfff)
        ) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
      if (lower.startsWith("&#")) {
        const cp = Number.parseInt(lower.slice(2, -1), 10);
        if (
          Number.isInteger(cp) &&
          cp >= 0x20 &&
          cp <= 0x10ffff &&
          !(cp >= 0xd800 && cp <= 0xdfff)
        ) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
      return match;
    },
  );
}

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      out += " ";
    } else if (code === 0x200b || code === 0xfeff) {
      // Zero-width space / BOM
      continue;
    } else {
      out += raw[i]!;
    }
  }
  return out;
}

/**
 * Truncates text strictly on Unicode code-point boundaries (never splits
 * surrogate pairs) and prefers clean word boundaries when possible.
 */
export function truncateTitleCodePoints(raw: string, maxCodePoints: number): string {
  const limit = Math.max(1, Math.floor(maxCodePoints));
  const points = Array.from(raw);
  if (points.length <= limit) return raw;
  const sliced = points.slice(0, Math.max(1, limit - 1)).join("");
  const lastSpace = sliced.lastIndexOf(" ");
  const boundary =
    lastSpace >= Math.floor(sliced.length * 0.65) ? sliced.slice(0, lastSpace) : sliced;
  return `${boundary.trimEnd()}…`;
}

/**
 * Normalises a raw external title string to clean, bounded plain text.
 * Never executes markup or invents words.
 */
export function sanitizeTitleCandidate(
  raw: string | null | undefined,
  maxCodePoints: number = RESOURCE_TITLE_MAX_CODE_POINTS,
): string | null {
  if (typeof raw !== "string") return null;
  let cleaned = stripControlChars(raw);
  cleaned = decodeCommonHtmlEntitiesOnce(cleaned);
  // Strip any stray HTML tags conservatively when plain text clearly wraps markup.
  if (/<\/?[a-z][^>]{0,200}>/i.test(cleaned)) {
    cleaned = cleaned.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ");
    cleaned = cleaned.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
    cleaned = cleaned.replace(/<[^>]{1,200}>/g, " ");
  }
  cleaned = stripControlChars(cleaned).replace(/\s+/g, " ").trim();
  // Trim enclosing matching straight quotes left by scraped metadata only if balanced.
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return null;
  return truncateTitleCodePoints(cleaned, maxCodePoints);
}

/**
 * Extracts a clean display hostname from a resource URL (stripping leading `www.`).
 * Never returns raw malformed URLs (which could contain credentials, tokens, or query strings).
 */
export function getTitleHostnameLabel(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "Saved link";
    }
    const hostname = parsed.hostname
      .replace(/^www\./i, "")
      .toLowerCase()
      .trim();
    return hostname || "Saved link";
  } catch {
    return "Saved link";
  }
}

function normalizeForComparison(value: string): string {
  return value
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/[^a-z0-9\p{L}\p{N}]+/gu, " ")
    .trim();
}

function countTitleWords(value: string): number {
  const trimmed = value.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function isUrlLikeTitle(value: string): boolean {
  if (/^https?:\/\//i.test(value)) return true;
  if (/^www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+\/?/i.test(value)) return true;
  return false;
}

function isScriptLikeTitle(value: string): boolean {
  return /^(?:javascript|vbscript|data):/i.test(value) || /\bon(?:error|load)\s*=/i.test(value);
}

function hasExcessiveRepetition(value: string): boolean {
  const words = value.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length < 6) return false;
  const unique = new Set(words);
  return unique.size / words.length <= 0.35;
}

const REJECTED_TITLE_SUFFIX_RE = /(?:\s*[-|–—:]\s*[^-|–—:]{1,45})?$/;

function matchesRejectedTitleWithOptionalSiteSuffix(
  value: string,
  coreRe: RegExp,
  maxSuffixWords = 5,
): boolean {
  if (coreRe.test(value)) return true;
  const suffixMatch = value.match(REJECTED_TITLE_SUFFIX_RE);
  if (!suffixMatch || !suffixMatch[0]) return false;
  const suffixBody = suffixMatch[0].replace(/^\s*[-|–—:]\s*/, "").trim();
  if (!suffixBody || countTitleWords(suffixBody) > maxSuffixWords) return false;
  const corePart = value.slice(0, value.length - suffixMatch[0].length).trim();
  if (!corePart) return false;
  return coreRe.test(corePart);
}

const EXACT_ERROR_PAGE_CORE_RE =
  /^(?:400\s+bad\s+request|401\s+unauthorized|403\s+forbidden|404\s+(?:not\s+found|error)?|410\s+gone|429\s+too\s+many\s+requests|500\s+internal\s+server\s+error|502\s+bad\s+gateway|503\s+service\s+unavailable|504\s+gateway\s+time-?out|error\s*40[34]|page\s+not\s+found|not\s+found|access\s+denied|access\s+to\s+this\s+page\s+has\s+been\s+denied|access\s+restricted|forbidden|permission\s+denied|request\s+blocked|blocked\s+request|(?:sorry,?\s*)?you\s+have\s+been\s+blocked|error\s+page|something\s+went\s+wrong|oops[!.]?\s*something\s+went\s+wrong|(?:this\s+)?page\s+(?:could\s+not|can'?t)\s+be\s+found|(?:this\s+)?page\s+(?:has\s+expired|is\s+no\s+longer\s+available|is\s+unavailable)|(?:this\s+)?content\s+(?:is\s+)?(?:unavailable|no\s+longer\s+available|has\s+expired|has\s+been\s+removed)|(?:this\s+)?(?:link|resource|article|video|post|offer)\s+(?:is\s+)?(?:no\s+longer\s+available|unavailable|expired|has\s+expired|not\s+found|has\s+been\s+removed|deleted)|no\s+longer\s+available|(?:this\s+)?job\s+(?:is\s+)?(?:no\s+longer\s+available|not\s+found|has\s+been\s+filled|has\s+expired|expired|closed|has\s+been\s+closed|removed|has\s+been\s+removed|unavailable)|the\s+job\s+you\s+(?:are|'re)\s+looking\s+for\s+(?:has\s+been\s+filled|is\s+no\s+longer\s+available|could\s+not\s+be\s+found|has\s+expired|has\s+been\s+removed)|job\s+(?:listing|posting)\s+(?:not\s+found|expired|closed|removed|no\s+longer\s+available|unavailable)|(?:this\s+)?position\s+(?:has\s+been\s+closed|is\s+closed|is\s+no\s+longer\s+available|no\s+longer\s+available|has\s+been\s+filled|not\s+found|expired)|(?:this\s+)?listing\s+(?:is\s+)?(?:not\s+found|expired|removed|no\s+longer\s+available|unavailable)|sorry,?\s*this\s+(?:page|job|content|listing|position)\s+(?:isn'?t|is\s+not)\s+available|we\s+couldn'?t\s+find\s+(?:that|this)\s+(?:page|job|listing|content|position))[.!]?$/i;

const BOT_CHALLENGE_CORE_RE =
  /^(?:just\s+a\s+moment\.{0,3}|attention\s+required[!.]?|verify\s+you\s+are\s+(?:a\s+)?human|are\s+you\s+a\s+(?:robot|human)\??|security\s+check|checking\s+your\s+browser(?:\s+before\s+accessing.*)?|browser\s+verification(?:\s+required)?|ddos\s+protection|cloudflare\s*(?:ray|security)?|pardon\s+our\s+interruption|robot\s+or\s+human\??|captcha(?:\s+challenge)?|human\s+verification|enable\s+javascript\s+and\s+cookies\s+to\s+continue|please\s+enable\s+javascript(?:\s+to\s+continue)?)[.!]*$/i;

const LOADING_PLACEHOLDER_RE =
  /^(?:loading\.{0,3}|please\s+wait\.{0,3}|redirecting\.{0,3}|one\s+moment\.{0,3}|untitled(?:\s+document|\s+page)?)$/i;

const GENERIC_AUTH_WALL_CORE_RE =
  /^(?:sign\s+in|log\s+in|login|sign\s+up|create\s+(?:an\s+)?account|register|authenticate|authentication\s+required|sign-?in\s+required|log-?in\s+required|member\s+login|account\s+sign\s+in|(?:please\s+)?(?:sign\s+in|log\s+in|login)\s+to\s+(?:your\s+account|continue|view|access|read|save)|(?:your\s+)?session\s+(?:has\s+)?expired)[.!]?$/i;

/**
 * Contextually evaluates whether a candidate title is usable and meaningful.
 * Uses anchored/whole-title patterns so legitimate articles such as
 * "How to Fix 403 Forbidden Errors in Nginx" are NOT falsely rejected.
 */
export function evaluateTitleQuality(
  rawCandidate: string | null | undefined,
  options: { url?: string | undefined; siteName?: string | null | undefined } = {},
): TitleQualityAssessment {
  const sanitized = sanitizeTitleCandidate(rawCandidate);
  if (!sanitized) {
    return { usable: false, sanitized: null, reason: "empty", wordCount: 0, isGeneric: true };
  }
  if (isScriptLikeTitle(sanitized)) {
    return { usable: false, sanitized: null, reason: "script_like", wordCount: 0, isGeneric: true };
  }
  if (isUrlLikeTitle(sanitized)) {
    return { usable: false, sanitized, reason: "url_like", wordCount: 1, isGeneric: true };
  }
  const wordCount = countTitleWords(sanitized);

  if (LOADING_PLACEHOLDER_RE.test(sanitized)) {
    return {
      usable: false,
      sanitized,
      reason: "loading_placeholder",
      wordCount,
      isGeneric: true,
    };
  }
  if (matchesRejectedTitleWithOptionalSiteSuffix(sanitized, BOT_CHALLENGE_CORE_RE)) {
    return { usable: false, sanitized, reason: "bot_challenge", wordCount, isGeneric: true };
  }
  if (matchesRejectedTitleWithOptionalSiteSuffix(sanitized, EXACT_ERROR_PAGE_CORE_RE)) {
    return { usable: false, sanitized, reason: "error_page", wordCount, isGeneric: true };
  }
  if (matchesRejectedTitleWithOptionalSiteSuffix(sanitized, GENERIC_AUTH_WALL_CORE_RE)) {
    return {
      usable: false,
      sanitized,
      reason: "generic_auth_wall",
      wordCount,
      isGeneric: true,
    };
  }
  if (hasExcessiveRepetition(sanitized)) {
    return {
      usable: false,
      sanitized,
      reason: "excessive_repetition",
      wordCount,
      isGeneric: true,
    };
  }

  const normalizedCandidate = normalizeForComparison(sanitized);
  if (options.url) {
    const hostname = getTitleHostnameLabel(options.url);
    const bareDomain = hostname.split(".")[0] ?? "";
    if (
      sanitized.toLowerCase().replace(/^www\./, "") === hostname ||
      (bareDomain.length > 0 && normalizedCandidate === normalizeForComparison(hostname))
    ) {
      return {
        usable: false,
        sanitized,
        reason: "hostname_only",
        wordCount,
        isGeneric: true,
      };
    }
  }

  if (options.siteName) {
    const normSite = normalizeForComparison(options.siteName);
    if (normSite.length > 0 && normalizedCandidate === normSite) {
      return {
        usable: false,
        sanitized,
        reason: "site_name_only",
        wordCount,
        isGeneric: true,
      };
    }
  }

  if (wordCount === 1 && GENERIC_SINGLE_WORD_TITLES.has(sanitized.toLowerCase())) {
    return {
      usable: false,
      sanitized,
      reason: "generic_nav_label",
      wordCount,
      isGeneric: true,
    };
  }

  // Flag very short site/brand-only labels as generic (usable only if nothing better exists).
  const isGeneric = wordCount === 1 && sanitized.length <= 16;
  return { usable: true, sanitized, reason: null, wordCount, isGeneric };
}

/**
 * Strips redundant trailing or leading site branding (e.g. "Article Title | Example News")
 * strictly when a descriptive core title remains.
 */
export function stripRedundantSiteSuffix(
  title: string,
  siteName?: string | null,
  hostname?: string | null,
): string {
  const cleaned = title.trim();
  const separators = [" | ", " – ", " — ", " - ", " :: ", " · "];
  const siteNorm = siteName ? normalizeForComparison(siteName) : "";
  const hostBare = hostname
    ? (hostname
        .replace(/^www\./i, "")
        .split(".")[0]
        ?.toLowerCase() ?? "")
    : "";

  for (const sep of separators) {
    const lastIdx = cleaned.lastIndexOf(sep);
    if (lastIdx > 0) {
      const left = cleaned.slice(0, lastIdx).trim();
      const right = cleaned.slice(lastIdx + sep.length).trim();
      const rightNorm = normalizeForComparison(right);
      const isBrand =
        (siteNorm.length > 0 &&
          (rightNorm === siteNorm ||
            rightNorm.startsWith(`${siteNorm} `) ||
            siteNorm.startsWith(`${rightNorm} `))) ||
        (hostBare.length >= 3 && rightNorm === hostBare);
      if (isBrand && countTitleWords(left) >= 3 && left.length >= 16) {
        return left;
      }
    }
  }

  // Also collapse duplicated tail like "Article Title | PwC | PwC"
  const parts = cleaned.split(/\s+\|\s+/);
  if (parts.length >= 3) {
    const deduped: string[] = [];
    for (const part of parts) {
      const pNorm = normalizeForComparison(part);
      if (deduped.length === 0 || normalizeForComparison(deduped[deduped.length - 1]!) !== pNorm) {
        deduped.push(part.trim());
      }
    }
    if (deduped.length < parts.length) {
      return deduped.join(" | ");
    }
  }

  return cleaned;
}

const KNOWN_UNIT_SUFFIX_RE =
  /^(\d{1,5}(?:\.\d{1,2})?)(kb|mb|gb|tb|pb|ghz|mhz|khz|hz|fps|px|mah|wh|kg|mg|ml|km|cm|mm|mp|oz)$/i;

const UNIT_CASING_MAP = new Map<string, string>([
  ["kb", "KB"],
  ["mb", "MB"],
  ["gb", "GB"],
  ["tb", "TB"],
  ["pb", "PB"],
  ["ghz", "GHz"],
  ["mhz", "MHz"],
  ["khz", "kHz"],
  ["hz", "Hz"],
  ["fps", "fps"],
  ["px", "px"],
  ["mah", "mAh"],
  ["wh", "Wh"],
  ["kg", "kg"],
  ["mg", "mg"],
  ["ml", "mL"],
  ["km", "km"],
  ["cm", "cm"],
  ["mm", "mm"],
  ["mp", "MP"],
  ["oz", "oz"],
]);

const SENSITIVE_ACTION_SEGMENTS = new Set([
  "reset-password",
  "password-reset",
  "forgot-password",
  "verify-email",
  "email-verify",
  "verify-account",
  "confirm-email",
  "email-confirm",
  "confirm-account",
  "activate",
  "activation",
  "unsubscribe",
  "magic-link",
  "magiclink",
  "invite",
  "invites",
  "invitation",
  "invitations",
  "private-share",
  "shared",
  "share",
  "s",
  "secret",
  "secrets",
  "token",
  "tokens",
  "session",
  "sessions",
  "login",
  "signin",
  "sign-in",
  "logout",
  "signup",
  "sign-up",
  "register",
  "oauth",
  "callback",
  "sso",
  "recovery",
  "otp",
  "2fa",
  "mfa",
  "api-key",
  "apikey",
  "auth-token",
  "download-token",
  "signed-url",
  "presigned",
  "one-time",
  "reset",
  "verify",
  "auth",
  "private",
  "join",
]);

const SENSITIVE_MATRIX_PARAM_RE =
  /;(?:code|token|access[_-]?token|refresh[_-]?token|id[_-]?token|key|api[_-]?key|apikey|sig|signature|secret|auth|session|sid|jwt|nonce|otp|invite|reset|verify|pass(?:word)?|pwd|email|access)=/i;

const SENSITIVE_EMBEDDED_KV_RE =
  /(?:^|[-_:,;/])(?:token|access[_-]?token|refresh[_-]?token|id[_-]?token|auth|auth[_-]?token|session|session[_-]?id|sid|jwt|secret|api[_-]?key|apikey|signature|sig|nonce|otp|reset|verify|invite|invitation|share[_-]?code|code|pass(?:word)?|pwd|credential|email)\s*[=:]\s*[^\s/]+/i;

const EMBEDDED_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const JWT_LIKE_RE = /(?:^|[-_:,;/])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{6,})?/;

const WELL_KNOWN_SECRET_PREFIX_RE =
  /(?:^|[-_:,;/])(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|xoxb|xoxp|xoxa|xoxr|glpat)[-_][A-Za-z0-9_-]{12,}|(?:^|[-_:,;/])(?:github_pat_[A-Za-z0-9_]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})/;

const EMAIL_IN_PATH_RE = /[^\s/]+@[^\s/]+\.[^\s/]+/;

const LONG_HEX_IN_PATH_RE = /(?:^|[^a-zA-Z0-9])[0-9a-f]{16,}(?:$|[^a-zA-Z0-9])/i;

function isYearToken(token: string): boolean {
  return /^(?:19|20)\d{2}$/.test(token);
}

function isHumanQuantityOrVersionToken(token: string): boolean {
  if (KNOWN_UNIT_SUFFIX_RE.test(token)) return true;
  if (/^v\d+(?:\.\d+){0,3}$/i.test(token)) return true;
  if (/^(?:4k|8k|2k|3d|2d|5g|4g|es20\d{2})$/i.test(token)) return true;
  return false;
}

function hasHighEntropyOpaqueToken(segment: string): boolean {
  // Check both the entire segment and individual delimited sub-tokens.
  const subTokens = segment.split(/[-_./:,;+=]+/).filter(Boolean);
  for (const tok of subTokens) {
    if (isYearToken(tok) || isHumanQuantityOrVersionToken(tok)) continue;
    // Exact long hex / UUID.
    if (EMBEDDED_UUID_RE.test(tok) || /^[0-9a-f]{16,}$/i.test(tok)) return true;
    // Base64 / base64url / random credential strings (16+ chars with mixed classes or trailing '=').
    if (tok.length >= 16) {
      const hasUpper = /[A-Z]/.test(tok);
      const hasLower = /[a-z]/.test(tok);
      const hasDigit = /\d/.test(tok);
      const hasB64Padding = /={1,2}$/.test(segment);
      const classCount = Number(hasUpper) + Number(hasLower) + Number(hasDigit);
      if (classCount === 3) return true;
      if (hasDigit && (hasUpper || hasLower) && tok.length >= 16) {
        // Distinguish natural words/models like "postgresql18" from random IDs by digit count/transitions.
        const digits = (tok.match(/\d/g) ?? []).length;
        const transitions = (tok.match(/[a-zA-Z]\d|\d[a-zA-Z]/g) ?? []).length;
        if (digits >= 4 || transitions >= 3) return true;
      }
      if (hasB64Padding && /^[A-Za-z0-9+/_-]+=*$/.test(segment)) return true;
      // Long mixed-case non-word identifier (e.g. random base64url token without digits).
      if (tok.length >= 22 && hasUpper && hasLower) {
        const caseChanges = (tok.match(/[a-z][A-Z]|[A-Z]{2}[a-z]/g) ?? []).length;
        if (caseChanges >= 4) return true;
      }
      // Long consonant-heavy random lowercase token (>= 18 chars).
      if (tok.length >= 18 && /^[a-z0-9]+$/i.test(tok)) {
        const vowels = (tok.match(/[aeiouy]/gi) ?? []).length;
        if (vowels / tok.length < 0.2) return true;
      }
    }
  }

  // Whole-segment base64url string containing '-' or '_' with mixed classes and high randomness.
  if (
    segment.length >= 24 &&
    /^[A-Za-z0-9_-]+=*$/.test(segment) &&
    /[A-Z]/.test(segment) &&
    /[a-z]/.test(segment) &&
    /\d/.test(segment)
  ) {
    const parts = segment.split(/[-_]+/).filter(Boolean);
    const shortWords = parts.filter((p) => /^[A-Z]?[a-z]{3,}$/.test(p)).length;
    if (shortWords < Math.max(2, parts.length - 1)) {
      return true;
    }
  }

  return false;
}

function hasAmbiguousOrMalformedPercentEncoding(rawSegment: string): boolean {
  // Reject encoded path separators and literal/encoded backslashes (e.g. %2F, %5C, \).
  if (/%2f|%5c|\\/i.test(rawSegment)) return true;
  // Reject malformed percent escapes.
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    return true;
  }
  // Reject double-encoded or ambiguous percent escapes (e.g. %2540, %252f) and encoded NUL/control bytes.
  if (/%25[0-9a-f]{2}/i.test(rawSegment)) return true;
  if (/%[0-9a-f]{2}/i.test(decoded)) return true;
  if (decoded.includes("/") || decoded.includes("\\")) return true;
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isSensitiveUrlPathname(rawSegments: readonly string[]): boolean {
  for (const rawSeg of rawSegments) {
    if (hasAmbiguousOrMalformedPercentEncoding(rawSeg)) {
      return true;
    }
    const decoded = decodeURIComponent(rawSeg);

    // Check segment-level secrets and matrix-style sensitive parameters at every depth.
    if (
      decoded.includes("@") ||
      EMAIL_IN_PATH_RE.test(decoded) ||
      JWT_LIKE_RE.test(decoded) ||
      WELL_KNOWN_SECRET_PREFIX_RE.test(decoded) ||
      EMBEDDED_UUID_RE.test(decoded) ||
      LONG_HEX_IN_PATH_RE.test(decoded) ||
      SENSITIVE_MATRIX_PARAM_RE.test(decoded) ||
      SENSITIVE_EMBEDDED_KV_RE.test(decoded) ||
      hasHighEntropyOpaqueToken(decoded)
    ) {
      return true;
    }

    // Check sensitive action/auth/share segments at EVERY pathname depth (no editorial bypass).
    // Strip matrix parameters (`;code=...`) and common document extensions before comparison.
    const baseSeg =
      decoded
        .toLowerCase()
        .split(";")[0]
        ?.trim()
        .replace(/\.(?:html?|php|aspx?|jsp)$/i, "") ?? "";
    if (SENSITIVE_ACTION_SEGMENTS.has(baseSeg)) {
      return true;
    }
  }

  return false;
}

function isOpaqueIdToken(token: string): boolean {
  if (isYearToken(token) || isHumanQuantityOrVersionToken(token)) return false;
  if (EMBEDDED_UUID_RE.test(token)) return true;
  if (/^[0-9a-f]{12,}$/i.test(token)) return true;
  if (/^\d{5,}[a-z]{0,2}$/i.test(token)) return true;
  if (/^[a-z]{0,3}\d{5,}$/i.test(token)) return true;
  return false;
}

function isDateToken(token: string): boolean {
  return /^(?:19|20)\d{2}(?:[-_](?:0[1-9]|1[0-2])(?:[-_](?:0[1-9]|[12]\d|3[01]))?)?$/.test(token);
}

function isCmsShortCodeSequence(tokens: string[]): boolean {
  // Recognise trailing CMS/tracking short codes like ["ntc", "acwi", "rptc"] or ["ar", "bb"].
  if (tokens.length === 0) return false;
  return tokens.every(
    (t) => /^[a-z]{2,4}$/.test(t) && !ACRONYM_MAP.has(t) && !MINOR_LOWERCASE_WORDS.has(t),
  );
}

function formatSlugWord(rawWord: string, isFirst: boolean, isLast: boolean): string {
  // Preserve dotted versions / models like "v2.1" or "node.js".
  const lower = rawWord.toLowerCase();
  const brand = BRAND_CASING_MAP.get(lower);
  if (brand) return brand;

  const acronym = ACRONYM_MAP.get(lower);
  if (acronym) return acronym;

  // Format known quantity/storage units cleanly (e.g. "256gb" -> "256GB", "120hz" -> "120Hz").
  const unitMatch = rawWord.match(KNOWN_UNIT_SUFFIX_RE);
  if (unitMatch) {
    const unit = UNIT_CASING_MAP.get(unitMatch[2]!.toLowerCase()) ?? unitMatch[2]!;
    return `${unitMatch[1]}${unit}`;
  }

  // Preserve intentional mixed case already present (e.g. "iPhone", "PostgreSQL", "GitHub").
  if (/[A-Z]/.test(rawWord) && /[a-z]/.test(rawWord)) {
    return rawWord;
  }

  // Preserve short ALL-CAPS acronyms (e.g. "MS", "IT", "HR").
  if (/^[A-Z]{2,5}$/.test(rawWord)) {
    return rawWord;
  }

  // Format job-level tokens cleanly (e.g. "l6" -> "L6").
  if (/^l\d{1,2}$/i.test(rawWord)) {
    return rawWord.toUpperCase();
  }

  // Preserve alphanumeric model/version tokens and ISO dates (e.g. "v2", "3d", "s3", "es2024", "2026-12-31").
  if (/\d/.test(rawWord)) {
    return rawWord;
  }

  // Keep hyphen-free minor words lowercase in the middle of a title.
  if (!isFirst && !isLast && MINOR_LOWERCASE_WORDS.has(lower)) {
    return lower;
  }

  // Handle non-Latin Unicode scripts gracefully without breaking characters.
  const chars = Array.from(rawWord);
  if (chars.length === 0) return rawWord;
  return chars[0]!.toLocaleUpperCase() + chars.slice(1).join("");
}

function scorePathSegment(rawSegment: string): { cleaned: string; score: number } | null {
  const decoded = decodeURIComponent(rawSegment);

  // Remove control chars and strip common web/document extensions while keeping filename body.
  const withoutExt = stripControlChars(decoded)
    .trim()
    .replace(/\.(?:html?|php|aspx?|jsp|pdf|md|txt|xml|json)$/i, "");
  if (!withoutExt) return null;

  const lower = withoutExt.toLowerCase();
  if (GENERIC_PATH_SEGMENTS.has(lower)) return null;
  if (isOpaqueIdToken(withoutExt) || isDateToken(withoutExt)) return null;

  // Split on slug separators (hyphens, underscores, plus, whitespace) and camelCase boundaries.
  const spaced = withoutExt
    .replace(/[-_+]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();

  const rawTokens = spaced.split(" ").filter(Boolean);
  if (rawTokens.length === 0) return null;

  const tokens = [...rawTokens];

  // Preserve a leading full ISO date (`2026-12-31-conference-schedule` -> `2026-12-31 Conference Schedule`).
  if (
    tokens.length >= 4 &&
    /^(?:19|20)\d{2}$/.test(tokens[0]!) &&
    /^(?:0[1-9]|1[0-2])$/.test(tokens[1]!) &&
    /^(?:0[1-9]|[12]\d|3[01])$/.test(tokens[2]!)
  ) {
    tokens.splice(0, 3, `${tokens[0]}-${tokens[1]}-${tokens[2]}`);
  }

  // Drop trailing standalone full dates (`2027 01 01`) and long opaque numeric CMS IDs (`2735999`).
  while (tokens.length >= 4) {
    const tail3 = tokens.slice(-3).join("-");
    if (/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(tail3)) {
      tokens.splice(-3, 3);
      continue;
    }
    const last = tokens[tokens.length - 1]!;
    if (/^\d{5,}$/.test(last) || isOpaqueIdToken(last)) {
      tokens.pop();
      continue;
    }
    break;
  }

  // Drop leading opaque numeric IDs when followed by descriptive words (e.g. "781086-software-engineer"),
  // while preserving 4-digit years and human quantities/versions.
  while (tokens.length >= 3 && (isOpaqueIdToken(tokens[0]!) || /^\d{5,}$/.test(tokens[0]!))) {
    tokens.shift();
  }

  // Strip trailing CMS short-code triplets like `ntc acwi rptc` ONLY when preceded by >= 5 real words.
  if (tokens.length >= 8) {
    let cmsTail = 0;
    for (let i = tokens.length - 1; i >= 0 && cmsTail < 4; i -= 1) {
      const tok = tokens[i]!;
      if (/^[a-z]{3,4}$/.test(tok) && !ACRONYM_MAP.has(tok) && !MINOR_LOWERCASE_WORDS.has(tok)) {
        // Common short CMS/bureau tags lack vowels or end in uncommon consonant clusters;
        // require >= 2 consecutive short tokens with at least one vowelless code so real
        // trailing English words (e.g. "plan", "news", "team") are preserved.
        cmsTail += 1;
      } else {
        break;
      }
    }
    if (cmsTail >= 2) {
      const candidateTail = tokens.slice(-cmsTail);
      const hasVowelless = candidateTail.some((t) => !/[aeiouy]/i.test(t));
      if (hasVowelless && isCmsShortCodeSequence(candidateTail)) {
        tokens.splice(-cmsTail, cmsTail);
      }
    }
  }

  // Ensure the segment has meaningful alphabetic/Unicode words (not just digits/symbols).
  const meaningfulTokens = tokens.filter((t) => /\p{L}/u.test(t));
  if (meaningfulTokens.length === 0) return null;
  if (meaningfulTokens.length === 1 && meaningfulTokens[0]!.length <= 2) return null;
  // Reject random-looking single slug tokens with no spaces and high digit ratio.
  if (tokens.length === 1 && /\d/.test(tokens[0]!) && tokens[0]!.length >= 10) return null;

  const formatted = tokens
    .map((tok, idx) => formatSlugWord(tok, idx === 0, idx === tokens.length - 1))
    .join(" ");

  const quality = evaluateTitleQuality(formatted);
  if (!quality.usable || !quality.sanitized) return null;

  // Score heavily by descriptive word count and readable character length.
  let score = meaningfulTokens.length * 10 + Math.min(formatted.length, 80) * 0.25;
  if (formatted.length >= 12 && formatted.length <= 110) score += 10;
  if (rawSegment.includes("-") || rawSegment.includes("_")) score += 6;
  return { cleaned: quality.sanitized, score };
}

const MEDIUM_HOSTNAMES = new Set(["medium.com", "www.medium.com"]);
const MEDIUM_AUTHOR_HANDLE_RE = /^@[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;

/**
 * Narrowly strips a recognised public author-handle segment strictly for exact
 * supported Medium hostnames when it sits in the expected first path position
 * (e.g. `https://medium.com/@username/<article-slug>`). Never grants a blanket
 * `@` exemption and never modifies the saved resource URL.
 */
function stripSupportedAuthorHandlePrefix(
  hostname: string,
  rawSegments: readonly string[],
): readonly string[] {
  if (!MEDIUM_HOSTNAMES.has(hostname.toLowerCase())) {
    return rawSegments;
  }
  const first = rawSegments[0];
  if (!first || rawSegments.length < 2) {
    return rawSegments;
  }
  if (
    hasAmbiguousOrMalformedPercentEncoding(first) ||
    first.includes("%") ||
    first.includes("..") ||
    first.endsWith(".") ||
    !MEDIUM_AUTHOR_HANDLE_RE.test(first)
  ) {
    return rawSegments;
  }
  return rawSegments.slice(1);
}

/**
 * Generates a conservative, readable fallback title strictly from the URL's
 * pathname. NEVER inspects query parameters, fragments, credentials, or tokens.
 * Returns `null` when no descriptive segment exists (caller uses hostname).
 */
export function deriveTitleFromUrlSlug(rawUrl: string): string | null {
  let hostname: string;
  let pathname: string;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    hostname = parsed.hostname;
    pathname = parsed.pathname;
  } catch {
    return null;
  }

  const rawSegments = pathname.split("/").filter(Boolean);
  if (rawSegments.length === 0) return null;

  // Exclude recognised public author-handle prefixes (e.g. Medium `/@username/...`)
  // strictly before running all sensitive-path and slug-scoring checks on remaining segments.
  const segments = stripSupportedAuthorHandlePrefix(hostname, rawSegments);

  // Fail closed to hostname whenever the pathname appears to contain sensitive routes,
  // opaque tokens, credentials, UUIDs, emails, or malformed/ambiguous percent encoding.
  if (isSensitiveUrlPathname(segments)) {
    return null;
  }

  let best: { cleaned: string; score: number } | null = null;
  for (let i = 0; i < segments.length; i += 1) {
    const scored = scorePathSegment(segments[i]!);
    if (!scored) continue;
    // Slight preference for deeper path segments on ties (article/job slug beats category).
    const adjustedScore = scored.score + i * 0.5;
    if (!best || adjustedScore > best.score) {
      best = { cleaned: scored.cleaned, score: adjustedScore };
    }
  }

  if (!best) return null;
  // Require either >= 2 words or a clearly readable single word (>= 4 letters, not generic).
  const wordCount = countTitleWords(best.cleaned);
  if (
    wordCount === 1 &&
    (best.cleaned.length < 4 || GENERIC_SINGLE_WORD_TITLES.has(best.cleaned.toLowerCase()))
  ) {
    return null;
  }

  return truncateTitleCodePoints(best.cleaned, RESOURCE_TITLE_MAX_CODE_POINTS);
}

/**
 * Centralised SaveDue display-title resolution hierarchy:
 * 1. Explicit user-entered or user-approved title (`manual`)
 * 2. Reliable content-based title (`content`)
 * 3. Meaningful extracted metadata or structured-data title (`metadata`)
 * 4. Reliable browser extension capture title (`capture`)
 * 5. Intelligent URL-slug-derived title (`url_slug`)
 * 6. Website hostname (`hostname`)
 */
export function resolveResourceDisplayTitle(
  input: ResolveResourceTitleInput,
): ResolvedResourceTitle {
  // 1. User-authored or explicitly approved title ALWAYS takes precedence verbatim
  // (React renders it strictly as plain text and email templates strictly HTML-escape it).
  if (typeof input.userTitle === "string") {
    const manual = input.userTitle.trim();
    if (manual.length > 0) {
      return {
        title: truncateTitleCodePoints(manual, RESOURCE_TITLE_MAX_CODE_POINTS),
        source: "manual",
        isUserAuthored: true,
      };
    }
  }

  // 2 & 3. Extracted content / metadata title (validated to skip error/CAPTCHA/generic walls).
  const extQuality = evaluateTitleQuality(input.extractedTitle, {
    url: input.url,
    siteName: input.siteName,
  });
  if (extQuality.usable && extQuality.sanitized) {
    const slugFallback = deriveTitleFromUrlSlug(input.url);
    // Avoid letting a generic 1-word extracted title beat a rich descriptive URL slug.
    if (extQuality.isGeneric && slugFallback && countTitleWords(slugFallback) >= 3) {
      return { title: slugFallback, source: "url_slug", isUserAuthored: false };
    }
    return {
      title: extQuality.sanitized,
      source: input.extractedTitleSource === "content" ? "content" : "metadata",
      isUserAuthored: false,
    };
  }

  // 4. Optional browser extension capture title (pre-save preview / handoff).
  const captureQuality = evaluateTitleQuality(input.captureTitle, {
    url: input.url,
    siteName: input.siteName,
  });
  if (captureQuality.usable && captureQuality.sanitized && !captureQuality.isGeneric) {
    return { title: captureQuality.sanitized, source: "capture", isUserAuthored: false };
  }

  // 5. Intelligent URL-slug-derived fallback.
  const slugTitle = deriveTitleFromUrlSlug(input.url);
  if (slugTitle) {
    return { title: slugTitle, source: "url_slug", isUserAuthored: false };
  }

  // 6. Final fallback: clean hostname.
  return { title: getTitleHostnameLabel(input.url), source: "hostname", isUserAuthored: false };
}
