import { parentPort, workerData } from "node:worker_threads";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { EXTRACTION_LIMITS, truncateTextBounded } from "@saved-resources/shared/extraction";
import {
  evaluateTitleQuality,
  getTitleHostnameLabel,
  stripRedundantSiteSuffix,
} from "@saved-resources/shared/resource-title";

interface ParserInput {
  html: string;
  sourceUrl: string;
}

export interface ParsedWebpageResult {
  status: "extracted" | "limited";
  reasonCode: "NO_READABLE_CONTENT" | "LOGIN_WALL_DETECTED" | null;
  title: string | null;
  description: string | null;
  siteName: string | null;
  language: string | null;
  readableText: string | null;
  wordCount: number;
}

const MAX_JSON_LD_SCRIPTS = 10;
const MAX_JSON_LD_BYTES = 64 * 1024;
const MAX_JSON_LD_DEPTH = 8;
const MAX_JSON_LD_NODES = 120;

const JSON_LD_TYPE_TITLE_FIELDS: Record<
  string,
  { field: "title" | "headline" | "name"; priority: number }
> = {
  jobposting: { field: "title", priority: 100 },
  newsarticle: { field: "headline", priority: 95 },
  blogposting: { field: "headline", priority: 92 },
  article: { field: "headline", priority: 90 },
  recipe: { field: "name", priority: 90 },
  videoobject: { field: "name", priority: 90 },
  course: { field: "name", priority: 90 },
  softwareapplication: { field: "name", priority: 88 },
  product: { field: "name", priority: 88 },
};

interface TitleCandidate {
  value: string;
  source:
    | "json_ld_job"
    | "json_ld"
    | "h1"
    | "og_title"
    | "twitter_title"
    | "readability"
    | "document_title";
  baseScore: number;
}

function normalizeWhitespace(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function getMetaContent(document: Document, selectors: readonly string[]): string | null {
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    const val = el?.getAttribute("content");
    if (val && val.trim().length > 0) {
      return normalizeWhitespace(val);
    }
  }
  return null;
}

function sanitizeLanguage(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, "");
  if (cleaned.length === 0) return null;
  return cleaned.slice(0, EXTRACTION_LIMITS.MAX_LANGUAGE_CHARS);
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function stripNonContentElements(root: Element): void {
  const noisy = root.querySelectorAll(
    "script, style, noscript, iframe, object, embed, svg, canvas, template, form, nav, footer, aside",
  );
  for (const el of noisy) {
    el.remove();
  }
}

function hasLoginWallSignals(document: Document, wordCount: number): boolean {
  if (wordCount > 180) return false;
  const passwordInput = document.querySelector('input[type="password"]');
  if (passwordInput) return true;
  const text = (document.title + " " + (document.body?.textContent ?? "")).toLowerCase();
  if (
    wordCount < 80 &&
    /\b(sign in to continue|log in to continue|login required|please sign in|create an account to read|subscribe to continue reading)\b/.test(
      text,
    )
  ) {
    return true;
  }
  return false;
}

function extractSchemaTypes(rawType: unknown): string[] {
  if (typeof rawType === "string") return [rawType.toLowerCase()];
  if (Array.isArray(rawType)) {
    return rawType
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.toLowerCase());
  }
  return [];
}

function normalizeJsonLdUrlForMatch(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const cleanPath = parsed.pathname.replace(/\/+$/, "") || "/";
    return `${parsed.origin.toLowerCase()}${cleanPath}`;
  } catch {
    return null;
  }
}

function objectMatchesSourceUrl(obj: Record<string, unknown>, targetUrl: string | null): boolean {
  if (!targetUrl) return false;
  for (const field of ["url", "@id", "mainEntityOfPage"]) {
    const value = obj[field];
    if (typeof value === "string") {
      if (normalizeJsonLdUrlForMatch(value) === targetUrl) return true;
    } else if (typeof value === "object" && value !== null) {
      const id = (value as Record<string, unknown>)["@id"];
      const nestedUrl = (value as Record<string, unknown>)["url"];
      if (typeof id === "string" && normalizeJsonLdUrlForMatch(id) === targetUrl) return true;
      if (typeof nestedUrl === "string" && normalizeJsonLdUrlForMatch(nestedUrl) === targetUrl) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Safely parses bounded `<script type="application/ld+json">` blocks using
 * pure `JSON.parse()` (never executes JS, never fetches remote `@context`).
 * Avoids secondary/recommendation containers and boosts entities matching `sourceUrl`.
 */
function extractJsonLdTitleCandidates(document: Document, sourceUrl: string): TitleCandidate[] {
  const candidates: TitleCandidate[] = [];
  const scripts = document.querySelectorAll('script[type="application/ld+json"]');
  const normalizedSourceUrl = normalizeJsonLdUrlForMatch(sourceUrl);
  let visitedNodes = 0;

  for (let i = 0; i < scripts.length && i < MAX_JSON_LD_SCRIPTS; i += 1) {
    const rawText = scripts[i]?.textContent ?? "";
    if (!rawText || rawText.length > MAX_JSON_LD_BYTES) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      continue;
    }

    const stack: Array<{ node: unknown; depth: number; boost: number; inGraphArray: boolean }> = [
      { node: parsed, depth: 0, boost: 0, inGraphArray: false },
    ];
    while (stack.length > 0 && visitedNodes < MAX_JSON_LD_NODES) {
      const current = stack.pop()!;
      if (
        current.depth > MAX_JSON_LD_DEPTH ||
        current.node === null ||
        current.node === undefined
      ) {
        continue;
      }
      visitedNodes += 1;

      if (Array.isArray(current.node)) {
        // Penalise secondary entries in multi-entity lists unless explicitly matched to sourceUrl.
        const multiItem = current.node.length > 1;
        for (let j = current.node.length - 1; j >= 0 && j >= current.node.length - 20; j -= 1) {
          stack.push({
            node: current.node[j],
            depth: current.depth + 1,
            boost: current.boost + (multiItem && j > 0 && !current.inGraphArray ? -15 : 0),
            inGraphArray: current.inGraphArray,
          });
        }
        continue;
      }

      if (typeof current.node !== "object") continue;
      const obj = current.node as Record<string, unknown>;
      const types = extractSchemaTypes(obj["@type"]);
      const isItemList = types.includes("itemlist") || types.includes("breadcrumblist");
      if (isItemList) continue;

      const matchesUrl = objectMatchesSourceUrl(obj, normalizedSourceUrl);
      const effectiveBoost = matchesUrl ? 12 : current.boost;

      for (const typeName of types) {
        const spec = JSON_LD_TYPE_TITLE_FIELDS[typeName];
        if (!spec) continue;
        const rawVal = obj[spec.field];
        if (typeof rawVal !== "string" || !rawVal.trim()) continue;
        let candidate = normalizeWhitespace(rawVal);

        // Enrich JobPosting titles with concise hiring organisation when absent.
        if (typeName === "jobposting") {
          const org = obj["hiringOrganization"];
          const orgName =
            typeof org === "object" &&
            org !== null &&
            "name" in org &&
            typeof (org as Record<string, unknown>)["name"] === "string"
              ? normalizeWhitespace((org as Record<string, unknown>)["name"] as string)
              : null;
          if (
            orgName &&
            orgName.length >= 2 &&
            orgName.length <= 40 &&
            !candidate.toLowerCase().includes(orgName.toLowerCase())
          ) {
            candidate = `${candidate} | ${orgName}`;
          }
          candidates.push({
            value: candidate,
            source: "json_ld_job",
            baseScore: spec.priority + effectiveBoost,
          });
        } else {
          candidates.push({
            value: candidate,
            source: "json_ld",
            baseScore: spec.priority + effectiveBoost,
          });
        }
      }

      // Only traverse primary structural wrappers (`@graph`, `mainEntity`), avoiding secondary lists.
      if (Array.isArray(obj["@graph"])) {
        stack.push({
          node: obj["@graph"],
          depth: current.depth + 1,
          boost: current.boost,
          inGraphArray: true,
        });
      }
      if (typeof obj["mainEntity"] === "object" && obj["mainEntity"] !== null) {
        const mainEntity = obj["mainEntity"];
        if (!Array.isArray(mainEntity)) {
          stack.push({
            node: mainEntity,
            depth: current.depth + 1,
            boost: current.boost + 8,
            inGraphArray: false,
          });
        }
      }
    }
  }

  return candidates;
}

function extractPrimaryH1(document: Document): string | null {
  const selectors = ["article h1", "main h1", "h1"];
  for (const selector of selectors) {
    const nodes = document.querySelectorAll(selector);
    for (let i = 0; i < nodes.length && i < 5; i += 1) {
      const text = normalizeWhitespace(nodes[i]?.textContent ?? "");
      if (text.length >= 3 && text.length <= EXTRACTION_LIMITS.MAX_TITLE_CHARS * 2) {
        return text;
      }
    }
  }
  return null;
}

function tokenizeSignificantWords(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3);
  return new Set(words);
}

function selectBestTitleCandidate(
  candidates: readonly TitleCandidate[],
  options: {
    sourceUrl: string;
    siteName: string | null;
    bodySample: string;
  },
): string | null {
  const hostname = getTitleHostnameLabel(options.sourceUrl);
  const bodyWords = options.bodySample
    ? tokenizeSignificantWords(options.bodySample)
    : new Set<string>();

  let best: { value: string; score: number } | null = null;
  const seen = new Set<string>();

  for (const candidate of candidates) {
    // Preserve hiring organisation suffix (e.g. `| PwC`) deliberately attached to JobPosting titles.
    const stripped =
      candidate.source === "json_ld_job"
        ? candidate.value
        : stripRedundantSiteSuffix(candidate.value, options.siteName, hostname);
    const quality = evaluateTitleQuality(stripped, {
      url: options.sourceUrl,
      siteName: options.siteName,
    });
    if (!quality.usable || !quality.sanitized) continue;

    const dedupeKey = quality.sanitized.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    let score = candidate.baseScore;
    if (quality.isGeneric) {
      score -= 45;
    } else if (quality.wordCount >= 3 && quality.wordCount <= 18) {
      score += 18;
    } else if (quality.wordCount === 2) {
      score += 8;
    } else if (quality.wordCount > 24) {
      score -= 10;
    }

    // Penalise overly short or excessively long titles.
    if (quality.sanitized.length < 8) score -= 25;
    else if (quality.sanitized.length >= 16 && quality.sanitized.length <= 120) score += 8;
    else if (quality.sanitized.length > 180) score -= 12;

    // Reward candidates whose significant terms actually appear in the extracted body text,
    // and penalise unrelated JSON-LD candidates with zero body overlap (e.g. recommendation widgets).
    if (bodyWords.size >= 8) {
      const titleWords = tokenizeSignificantWords(quality.sanitized);
      if (titleWords.size > 0) {
        let overlap = 0;
        for (const w of titleWords) {
          if (bodyWords.has(w)) overlap += 1;
        }
        const ratio = overlap / titleWords.size;
        if (
          (candidate.source === "json_ld" || candidate.source === "json_ld_job") &&
          overlap === 0 &&
          bodyWords.size >= 12
        ) {
          score -= 25;
        } else {
          score += Math.round(ratio * 16);
        }
      }
    }

    if (!best || score > best.score) {
      best = { value: quality.sanitized, score };
    }
  }

  return best ? best.value : null;
}

/**
 * Pure deterministic webpage parser reused by both the isolated worker thread
 * and direct unit tests (zero network calls, zero script execution).
 */
export function extractDocument(input: ParserInput): ParsedWebpageResult {
  const { document } = parseHTML(input.html);

  const metaSiteName = getMetaContent(document, [
    'meta[property="og:site_name"]',
    'meta[name="application-name"]',
  ]);
  const ogTitle = getMetaContent(document, ['meta[property="og:title"]']);
  const twitterTitle = getMetaContent(document, ['meta[name="twitter:title"]']);
  const docTitle = document.title ? normalizeWhitespace(document.title) : null;

  const metaDescription = getMetaContent(document, [
    'meta[property="og:description"]',
    'meta[name="description"]',
    'meta[name="twitter:description"]',
  ]);

  const htmlLang = sanitizeLanguage(document.documentElement?.getAttribute("lang"));

  // Collect structured-data JSON-LD candidates & primary <h1> BEFORE stripping scripts/mutating DOM.
  const jsonLdCandidates = extractJsonLdTitleCandidates(document, input.sourceUrl);

  // Check login-wall and collect fallback text BEFORE Readability mutates the single DOM.
  const rawBodyText = normalizeWhitespace(document.body?.textContent ?? "");
  const rawDocText = normalizeWhitespace(document.documentElement?.textContent ?? "");
  const rawBodyTextLen = countWords(rawBodyText.length > 0 ? rawBodyText : rawDocText);
  const earlyLoginWall = hasLoginWallSignals(document, rawBodyTextLen);

  // Strip active/embedded tags defensively once before heading/text extraction & Readability.
  if (document.documentElement ?? document.body) {
    stripNonContentElements(document.documentElement ?? document.body);
  }
  const h1Title = extractPrimaryH1(document);
  const preferredEl = document.querySelector("article") ?? document.querySelector("main");
  const preferredText = preferredEl ? normalizeWhitespace(preferredEl.textContent ?? "") : "";
  const bodyFallback = normalizeWhitespace(document.body?.textContent ?? "");
  const docFallback = normalizeWhitespace(document.documentElement?.textContent ?? "");
  const fallbackText =
    preferredText.length >= 40
      ? preferredText
      : bodyFallback.length >= docFallback.length
        ? bodyFallback
        : docFallback;

  let article: ReturnType<Readability["parse"]>;
  try {
    const reader = new Readability(document, { charThreshold: 120 });
    article = reader.parse();
  } catch {
    article = null;
  }

  const rawDescription =
    metaDescription ?? (article?.excerpt ? normalizeWhitespace(article.excerpt) : null);
  const rawSiteName =
    metaSiteName ?? (article?.siteName ? normalizeWhitespace(article.siteName) : null);
  const language = htmlLang ?? sanitizeLanguage(article?.lang);

  let readableText = article?.textContent ? normalizeWhitespace(article.textContent) : "";

  // Deterministic fallback when Readability returns empty text.
  if (readableText.length < 40 && fallbackText.length > readableText.length) {
    readableText = fallbackText;
  }

  const boundedDescription =
    rawDescription && rawDescription.length > 0
      ? truncateTextBounded(rawDescription, EXTRACTION_LIMITS.MAX_DESCRIPTION_CHARS) || null
      : null;
  const boundedSiteName =
    rawSiteName && rawSiteName.length > 0
      ? truncateTextBounded(rawSiteName, EXTRACTION_LIMITS.MAX_PUBLISHER_CHARS) || null
      : null;
  const boundedText =
    readableText.length > 0
      ? truncateTextBounded(
          readableText,
          EXTRACTION_LIMITS.MAX_TEXT_CHARS,
          EXTRACTION_LIMITS.MAX_TEXT_UTF8_BYTES,
        ) || null
      : null;

  const wordCount = boundedText ? countWords(boundedText) : 0;

  // Assemble and deterministically score ALL title candidates.
  const titleCandidates: TitleCandidate[] = [...jsonLdCandidates];
  if (h1Title) {
    titleCandidates.push({ value: h1Title, source: "h1", baseScore: 86 });
  }
  if (ogTitle) {
    titleCandidates.push({ value: ogTitle, source: "og_title", baseScore: 84 });
  }
  if (twitterTitle) {
    titleCandidates.push({ value: twitterTitle, source: "twitter_title", baseScore: 80 });
  }
  if (article?.title) {
    titleCandidates.push({
      value: normalizeWhitespace(article.title),
      source: "readability",
      baseScore: 78,
    });
  }
  if (docTitle) {
    titleCandidates.push({ value: docTitle, source: "document_title", baseScore: 70 });
  }

  const selectedTitle = selectBestTitleCandidate(titleCandidates, {
    sourceUrl: input.sourceUrl,
    siteName: boundedSiteName,
    bodySample: boundedText ? boundedText.slice(0, 4000) : "",
  });

  const boundedTitle =
    selectedTitle && selectedTitle.length > 0
      ? truncateTextBounded(selectedTitle, EXTRACTION_LIMITS.MAX_TITLE_CHARS) || null
      : null;

  if (earlyLoginWall && wordCount < 120) {
    return {
      status: "limited",
      reasonCode: "LOGIN_WALL_DETECTED",
      title: boundedTitle,
      description: boundedDescription,
      siteName: boundedSiteName,
      language,
      readableText: null,
      wordCount: 0,
    };
  }

  if (!boundedText || wordCount < 5) {
    return {
      status: "limited",
      reasonCode: "NO_READABLE_CONTENT",
      title: boundedTitle,
      description: boundedDescription,
      siteName: boundedSiteName,
      language,
      readableText: boundedText,
      wordCount,
    };
  }

  return {
    status: "extracted",
    reasonCode: null,
    title: boundedTitle,
    description: boundedDescription,
    siteName: boundedSiteName,
    language,
    readableText: boundedText,
    wordCount,
  };
}

if (parentPort) {
  try {
    const output = extractDocument(workerData as ParserInput);
    parentPort.postMessage({ ok: true, result: output });
  } catch {
    parentPort.postMessage({ ok: false, code: "PARSE_FAILED" });
  }
}
