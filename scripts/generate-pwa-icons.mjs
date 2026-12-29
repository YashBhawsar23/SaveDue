import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(repoRoot, "apps", "web", "public", "icons");

// Canonical SaveDue bookmark mark geometry (matches apps/web/src/components/ui/Icons.tsx)
const BOOKMARK_PATHS = `
  <path
    d="M8.5 4.5h15A2.5 2.5 0 0 1 26 7v20.5a.8.8 0 0 1-1.26.65L16 21.9l-8.74 6.25A.8.8 0 0 1 6 27.5V7a2.5 2.5 0 0 1 2.5-2.5Z"
    fill="#FFD641"
    stroke="#211915"
    stroke-width="2.4"
    stroke-linejoin="round"
  />
  <path d="M11.5 11.2h9" stroke="#211915" stroke-width="2.2" stroke-linecap="round" />
`;

function renderAppIconSvg(size, { maskable = false, apple = false } = {}) {
  const rx = maskable || apple ? 0 : Math.round(size * 0.22);
  // Adaptive maskable safe zone is the central circle of diameter 80%; keep mark within ~54%
  const markScale = maskable ? 0.52 : apple ? 0.62 : 0.66;
  const markSize = size * markScale;
  const offset = (size - markSize) / 2;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <rect width="${size}" height="${size}" rx="${rx}" fill="#fdf5e9" />
    ${
      maskable || apple
        ? ""
        : `<rect x="${Math.max(2, Math.round(size * 0.02))}" y="${Math.max(2, Math.round(size * 0.02))}" width="${size - 2 * Math.max(2, Math.round(size * 0.02))}" height="${size - 2 * Math.max(2, Math.round(size * 0.02))}" rx="${Math.max(4, rx - Math.round(size * 0.015))}" fill="none" stroke="#211915" stroke-width="${Math.max(2, Math.round(size * 0.02))}" stroke-opacity="0.14" />`
    }
    <g transform="translate(${offset}, ${offset}) scale(${markSize / 32})">
      ${BOOKMARK_PATHS}
    </g>
  </svg>`;
}

function renderShortcutIconSvg(glyphSvg, bgColor = "#ffd641") {
  const size = 96;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <rect width="${size}" height="${size}" rx="22" fill="${bgColor}" />
    <rect x="4" y="4" width="${size - 8}" height="${size - 8}" rx="18" fill="none" stroke="#211915" stroke-width="4" />
    <g transform="translate(24, 24) scale(2)">
      ${glyphSvg}
    </g>
  </svg>`;
}

const ICONS = [
  {
    name: "icon-192.png",
    size: 192,
    svg: renderAppIconSvg(192),
    transparent: true,
  },
  {
    name: "icon-512.png",
    size: 512,
    svg: renderAppIconSvg(512),
    transparent: true,
  },
  {
    name: "icon-maskable-512.png",
    size: 512,
    svg: renderAppIconSvg(512, { maskable: true }),
    transparent: false,
  },
  {
    name: "apple-touch-icon.png",
    size: 180,
    svg: renderAppIconSvg(180, { apple: true }),
    transparent: false,
  },
  {
    name: "shortcut-save.png",
    size: 96,
    svg: renderShortcutIconSvg(
      `<path d="M12 5v14M5 12h14" fill="none" stroke="#211915" stroke-width="2.5" stroke-linecap="round" />`,
      "#ffd641",
    ),
    transparent: true,
  },
  {
    name: "shortcut-library.png",
    size: 96,
    svg: renderShortcutIconSvg(
      `<path d="M6 4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18l-6-4-6 4V4Z" fill="#ffd641" stroke="#211915" stroke-width="2.2" stroke-linejoin="round" />`,
      "#fdf5e9",
    ),
    transparent: true,
  },
  {
    name: "shortcut-dashboard.png",
    size: 96,
    svg: renderShortcutIconSvg(
      `<rect x="3" y="3" width="7" height="7" rx="1.5" fill="#2441d5" stroke="#211915" stroke-width="1.8"/><rect x="14" y="3" width="7" height="7" rx="1.5" fill="#ffd641" stroke="#211915" stroke-width="1.8"/><rect x="14" y="14" width="7" height="7" rx="1.5" fill="#efe8fb" stroke="#211915" stroke-width="1.8"/><rect x="3" y="14" width="7" height="7" rx="1.5" fill="#fdf5e9" stroke="#211915" stroke-width="1.8"/>`,
      "#ebeff5",
    ),
    transparent: true,
  },
  {
    name: "shortcut-reminders.png",
    size: 96,
    svg: renderShortcutIconSvg(
      `<circle cx="12" cy="12" r="9" fill="#fff2be" stroke="#211915" stroke-width="2.2"/><path d="M12 7v5l3 2" fill="none" stroke="#211915" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
      "#fdf5e9",
    ),
    transparent: true,
  },
];

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ deviceScaleFactor: 1 });
    const page = await context.newPage();
    for (const icon of ICONS) {
      await page.setViewportSize({ width: icon.size, height: icon.size });
      await page.setContent(
        `<!doctype html><html><body style="margin:0;padding:0;background:transparent;overflow:hidden">${icon.svg}</body></html>`,
      );
      const outPath = path.join(outDir, icon.name);
      await page.screenshot({
        path: outPath,
        omitBackground: icon.transparent,
        clip: { x: 0, y: 0, width: icon.size, height: icon.size },
      });
      const stat = fs.statSync(outPath);
      console.log(`Generated ${icon.name} (${icon.size}x${icon.size}, ${stat.size} bytes)`);
    }
    await context.close();
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
