import { parentPort, workerData } from "node:worker_threads";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { EXTRACTION_LIMITS, truncateTextBounded } from "@saved-resources/shared/extraction";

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

function extractDocument(input: ParserInput): ParsedWebpageResult {
  const { document } = parseHTML(input.html);

  const metaTitle =
    getMetaContent(document, ['meta[property="og:title"]', 'meta[name="twitter:title"]']) ??
    (document.title ? normalizeWhitespace(document.title) : null);

  const metaDescription = getMetaContent(document, [
    'meta[property="og:description"]',
    'meta[name="description"]',
    'meta[name="twitter:description"]',
  ]);

  const metaSiteName = getMetaContent(document, [
    'meta[property="og:site_name"]',
    'meta[name="application-name"]',
  ]);

  const htmlLang = sanitizeLanguage(document.documentElement?.getAttribute("lang"));

  // Check login-wall and collect fallback text BEFORE Readability mutates the single DOM.
  const rawBodyText = normalizeWhitespace(document.body?.textContent ?? "");
  const rawDocText = normalizeWhitespace(document.documentElement?.textContent ?? "");
  const rawBodyTextLen = countWords(rawBodyText.length > 0 ? rawBodyText : rawDocText);
  const earlyLoginWall = hasLoginWallSignals(document, rawBodyTextLen);

  // Strip active/embedded tags defensively once before fallback extraction & Readability.
  if (document.documentElement ?? document.body) {
    stripNonContentElements(document.documentElement ?? document.body);
  }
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

  const rawTitle = metaTitle ?? (article?.title ? normalizeWhitespace(article.title) : null);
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

  const boundedTitle =
    rawTitle && rawTitle.length > 0
      ? truncateTextBounded(rawTitle, EXTRACTION_LIMITS.MAX_TITLE_CHARS) || null
      : null;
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
