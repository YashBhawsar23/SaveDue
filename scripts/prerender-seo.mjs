import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  INDEXABLE_SEO_ROUTES,
  getRouteSeoMetadata,
  safeJsonLdStringify,
  validatePrerenderedRouteHtml,
} from "../packages/shared/dist/seo.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_DIR = path.join(REPO_ROOT, "apps", "web");
const WEB_DIST_DIR = path.join(WEB_DIR, "dist");

const webRequire = createRequire(path.join(WEB_DIR, "package.json"));

function escapeHtmlAttr(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtmlText(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function buildHeadTags(routePath) {
  const seo = getRouteSeoMetadata(routePath);
  const lines = [
    `<title>${escapeHtmlText(seo.title)}</title>`,
    `<meta name="description" content="${escapeHtmlAttr(seo.description)}" />`,
    `<meta name="robots" content="${escapeHtmlAttr(seo.robots)}" />`,
  ];
  if (seo.canonicalUrl) {
    lines.push(`<link rel="canonical" href="${escapeHtmlAttr(seo.canonicalUrl)}" />`);
  }
  if (seo.og) {
    lines.push(
      `<meta property="og:type" content="${escapeHtmlAttr(seo.og.type)}" />`,
      `<meta property="og:title" content="${escapeHtmlAttr(seo.og.title)}" />`,
      `<meta property="og:description" content="${escapeHtmlAttr(seo.og.description)}" />`,
      `<meta property="og:url" content="${escapeHtmlAttr(seo.og.url)}" />`,
      `<meta property="og:site_name" content="${escapeHtmlAttr(seo.og.siteName)}" />`,
      `<meta property="og:locale" content="${escapeHtmlAttr(seo.og.locale)}" />`,
      `<meta property="og:image" content="${escapeHtmlAttr(seo.og.imageUrl)}" />`,
      `<meta property="og:image:width" content="${escapeHtmlAttr(String(seo.og.imageWidth))}" />`,
      `<meta property="og:image:height" content="${escapeHtmlAttr(String(seo.og.imageHeight))}" />`,
      `<meta property="og:image:alt" content="${escapeHtmlAttr(seo.og.imageAlt)}" />`,
    );
  }
  if (seo.twitter) {
    lines.push(
      `<meta name="twitter:card" content="${escapeHtmlAttr(seo.twitter.card)}" />`,
      `<meta name="twitter:title" content="${escapeHtmlAttr(seo.twitter.title)}" />`,
      `<meta name="twitter:description" content="${escapeHtmlAttr(seo.twitter.description)}" />`,
      `<meta name="twitter:image" content="${escapeHtmlAttr(seo.twitter.imageUrl)}" />`,
      `<meta name="twitter:image:alt" content="${escapeHtmlAttr(seo.twitter.imageAlt)}" />`,
    );
  }
  if (seo.jsonLd) {
    lines.push(
      `<script type="application/ld+json" data-sd-seo="jsonld">${safeJsonLdStringify(seo.jsonLd)}</script>`,
    );
  }
  return lines.join("\n    ");
}

function stripBaseSeoTags(templateHtml) {
  return templateHtml
    .replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/?>\s*/i, "")
    .replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/?>\s*/i, "")
    .replace(/<title>[\s\S]*?<\/title>\s*/i, "");
}

async function runPrerender() {
  const indexHtmlPath = path.join(WEB_DIST_DIR, "index.html");
  if (!fs.existsSync(indexHtmlPath)) {
    throw new Error(`Missing built frontend template at "${indexHtmlPath}".`);
  }
  const baseTemplate = fs.readFileSync(indexHtmlPath, "utf8");
  if (!baseTemplate.includes('<div id="root"></div>')) {
    throw new Error('Expected empty `<div id="root"></div>` placeholder in dist/index.html.');
  }

  // Place the temporary SSR bundle under apps/web/node_modules/.cache so Node
  // resolves workspace dependencies (e.g. react, react-dom) without polluting
  // the working tree or relying on global hoisting.
  const cacheParentDir = path.join(WEB_DIR, "node_modules", ".cache");
  fs.mkdirSync(cacheParentDir, { recursive: true });
  const tmpSsrDir = fs.mkdtempSync(path.join(cacheParentDir, "savedue-seo-ssr-"));
  try {
    const [{ build: viteBuild }, { default: react }] = await Promise.all([
      import(pathToFileURL(webRequire.resolve("vite")).href),
      import(pathToFileURL(webRequire.resolve("@vitejs/plugin-react")).href),
    ]);
    await viteBuild({
      root: WEB_DIR,
      configFile: false,
      envDir: false,
      logLevel: "warn",
      plugins: [react()],
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      build: {
        ssr: path.join(WEB_DIR, "src", "prerender-entry.tsx"),
        outDir: tmpSsrDir,
        emptyOutDir: true,
        minify: false,
        sourcemap: false,
        rollupOptions: {
          output: {
            format: "es",
            entryFileNames: "prerender-entry.mjs",
          },
        },
      },
    });

    const entryPath = path.join(tmpSsrDir, "prerender-entry.mjs");
    const mod = await import(pathToFileURL(entryPath).href);
    const renderPublicRouteHtml = mod.renderPublicRouteHtml;
    if (typeof renderPublicRouteHtml !== "function") {
      throw new Error("SSR prerender entry did not export renderPublicRouteHtml().");
    }

    const cleanHeadTemplate = stripBaseSeoTags(baseTemplate);
    const seoDir = path.join(WEB_DIST_DIR, "seo");
    fs.mkdirSync(seoDir, { recursive: true });

    const generated = [];
    for (const route of INDEXABLE_SEO_ROUTES) {
      const renderedBody = renderPublicRouteHtml(route.path);
      if (!renderedBody || !renderedBody.includes("<h1")) {
        throw new Error(`Prerendered HTML for "${route.path}" is missing expected <h1> content.`);
      }
      const headTags = buildHeadTags(route.path);
      const html = cleanHeadTemplate
        .replace(/ {2}<\/head>/i, `    ${headTags}\n  </head>`)
        .replace('<div id="root"></div>', `<div id="root">${renderedBody}</div>`);

      const validationErrors = validatePrerenderedRouteHtml(route.path, html);
      if (validationErrors.length > 0) {
        throw new Error(
          `Prerendered HTML validation failed for "${route.path}": ${validationErrors.join("; ")}`,
        );
      }

      const outPath = path.join(WEB_DIST_DIR, route.prerenderFile);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, html, "utf8");

      const writtenHtml = fs.readFileSync(outPath, "utf8");
      const postWriteErrors = validatePrerenderedRouteHtml(route.path, writtenHtml);
      if (postWriteErrors.length > 0) {
        throw new Error(
          `Post-write verification failed for "${route.prerenderFile}": ${postWriteErrors.join("; ")}`,
        );
      }
      generated.push({
        route: route.path,
        file: route.prerenderFile,
        bytes: Buffer.byteLength(writtenHtml, "utf8"),
      });
    }

    console.log(JSON.stringify({ ok: true, prerendered: generated }));
  } finally {
    fs.rmSync(tmpSsrDir, { recursive: true, force: true });
  }
}

runPrerender().catch((err) => {
  console.error("[prerender-seo] FAILED:", err);
  process.exit(1);
});
