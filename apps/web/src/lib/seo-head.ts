import {
  CANONICAL_SITE_HOST,
  getRouteSeoMetadata,
  parseStrictCanonicalCandidateHost,
  safeJsonLdStringify,
} from "@saved-resources/shared/seo";

const SEO_MANAGED_ATTR = "data-sd-seo";

function upsertMeta(attrName: "name" | "property", key: string, content: string): void {
  const selector = `meta[${attrName}="${key}"]`;
  let el = document.head.querySelector<HTMLMetaElement>(selector);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attrName, key);
    el.setAttribute(SEO_MANAGED_ATTR, "meta");
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

function removeMeta(attrName: "name" | "property", key: string): void {
  const nodes = document.head.querySelectorAll<HTMLMetaElement>(`meta[${attrName}="${key}"]`);
  for (const node of nodes) {
    node.remove();
  }
}

function upsertCanonical(url: string | null): void {
  const existing = document.head.querySelectorAll<HTMLLinkElement>('link[rel="canonical"]');
  if (!url) {
    for (const node of existing) node.remove();
    return;
  }
  if (existing.length === 0) {
    const link = document.createElement("link");
    link.setAttribute("rel", "canonical");
    link.setAttribute("href", url);
    link.setAttribute(SEO_MANAGED_ATTR, "canonical");
    document.head.appendChild(link);
    return;
  }
  existing[0]!.setAttribute("href", url);
  for (let i = 1; i < existing.length; i += 1) {
    existing[i]!.remove();
  }
}

function syncJsonLd(jsonLd: Record<string, unknown> | null): void {
  const existing = document.head.querySelectorAll<HTMLScriptElement>(
    `script[type="application/ld+json"][${SEO_MANAGED_ATTR}="jsonld"]`,
  );
  if (!jsonLd) {
    for (const node of existing) node.remove();
    return;
  }
  const serialized = safeJsonLdStringify(jsonLd);
  if (existing.length === 0) {
    const script = document.createElement("script");
    script.setAttribute("type", "application/ld+json");
    script.setAttribute(SEO_MANAGED_ATTR, "jsonld");
    script.textContent = serialized;
    document.head.appendChild(script);
    return;
  }
  existing[0]!.textContent = serialized;
  for (let i = 1; i < existing.length; i += 1) {
    existing[i]!.remove();
  }
}

export interface ApplyDocumentSeoOptions {
  /** Override hostname for deterministic unit tests (defaults to `window.location.hostname`). */
  hostname?: string;
}

/**
 * Synchronises document `<head>` SEO metadata, canonical link, Open Graph,
 * Twitter/X cards, and JSON-LD structured data during client-side navigation
 * without creating duplicate or stale tags.
 *
 * Non-canonical hosts (e.g. `savedue-private-beta.onrender.com`, localhost)
 * always receive `noindex, nofollow` so client-side DOM matches the server's
 * `X-Robots-Tag: noindex, nofollow` header.
 */
export function applyDocumentSeo(pathname: string, options: ApplyDocumentSeoOptions = {}): void {
  if (typeof document === "undefined") return;
  const seo = getRouteSeoMetadata(pathname);
  const rawHost =
    options.hostname ?? (typeof window !== "undefined" ? window.location.hostname : undefined);
  const isCanonicalHost = parseStrictCanonicalCandidateHost(rawHost) === CANONICAL_SITE_HOST;
  const effectiveRobots =
    seo.classification === "indexable" && isCanonicalHost ? seo.robots : "noindex, nofollow";

  document.title = seo.title;
  upsertMeta("name", "description", seo.description);
  upsertMeta("name", "robots", effectiveRobots);
  upsertCanonical(seo.canonicalUrl);

  if (seo.og) {
    upsertMeta("property", "og:type", seo.og.type);
    upsertMeta("property", "og:title", seo.og.title);
    upsertMeta("property", "og:description", seo.og.description);
    upsertMeta("property", "og:url", seo.og.url);
    upsertMeta("property", "og:site_name", seo.og.siteName);
    upsertMeta("property", "og:locale", seo.og.locale);
    upsertMeta("property", "og:image", seo.og.imageUrl);
    upsertMeta("property", "og:image:width", String(seo.og.imageWidth));
    upsertMeta("property", "og:image:height", String(seo.og.imageHeight));
    upsertMeta("property", "og:image:alt", seo.og.imageAlt);
  } else {
    for (const prop of [
      "og:type",
      "og:title",
      "og:description",
      "og:url",
      "og:site_name",
      "og:locale",
      "og:image",
      "og:image:width",
      "og:image:height",
      "og:image:alt",
    ]) {
      removeMeta("property", prop);
    }
  }

  if (seo.twitter) {
    upsertMeta("name", "twitter:card", seo.twitter.card);
    upsertMeta("name", "twitter:title", seo.twitter.title);
    upsertMeta("name", "twitter:description", seo.twitter.description);
    upsertMeta("name", "twitter:image", seo.twitter.imageUrl);
    upsertMeta("name", "twitter:image:alt", seo.twitter.imageAlt);
  } else {
    for (const name of [
      "twitter:card",
      "twitter:title",
      "twitter:description",
      "twitter:image",
      "twitter:image:alt",
    ]) {
      removeMeta("name", name);
    }
  }

  syncJsonLd(seo.jsonLd);
}
