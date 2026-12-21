import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Optional local/manual real-browser verification script using Microsoft Edge
 * (or Chrome via `BROWSER_PATH`) and Chrome DevTools Protocol over Node's
 * built-in WebSocket — zero extra npm dependencies required.
 */
const EDGE_PATH =
  process.env.BROWSER_PATH || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const TARGET_URL = "http://127.0.0.1:4173/";
const DEBUG_PORT = 9223;
const SCREENSHOT_DIR = path.resolve("docs/stages/stage-01/screenshots");

const VIEWPORTS = [
  { name: "mobile-320x568", width: 320, height: 568 },
  { name: "mobile-390x844", width: 390, height: 844 },
  { name: "tablet-768x1024", width: 768, height: 1024 },
  { name: "desktop-1440x900", width: 1440, height: 900 },
];

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-edge-"));

async function waitForJson(url, retries = 40) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve);
      this.ws.addEventListener("error", reject);
    });
    this.ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.ws.close();
  }
}

function killTree(pid) {
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      const k = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
      k.once("exit", resolve);
      k.once("error", resolve);
    } else {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        // ignore
      }
      resolve();
    }
  });
}

const isWin = process.platform === "win32";
const preview = spawn(
  isWin ? process.env.ComSpec || "cmd.exe" : "npm",
  isWin
    ? ["/d", "/s", "/c", "npm.cmd", "run", "preview", "--workspace=@saved-resources/web"]
    : ["run", "preview", "--workspace=@saved-resources/web"],
  { stdio: "ignore", shell: false, detached: !isWin },
);

const browser = spawn(
  EDGE_PATH,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${userDataDir}`,
    "about:blank",
  ],
  { stdio: "ignore", shell: false, detached: !isWin },
);

let client = null;
try {
  await waitForJson(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
  let previewUp = false;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(TARGET_URL);
      if (r.ok) {
        previewUp = true;
        break;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!previewUp) throw new Error("vite preview did not start on :4173");

  const targets = await waitForJson(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
  const pageTarget = targets.find((t) => t.type === "page");
  if (!pageTarget) throw new Error("No page target found in browser");

  client = new CdpClient(pageTarget.webSocketDebuggerUrl);
  await client.send("Page.enable");
  await client.send("Runtime.enable");
  await client.send("Log.enable");

  await client.send("Page.navigate", { url: TARGET_URL });
  await new Promise((r) => setTimeout(r, 1000));

  const consoleErrors = [];
  const runtimeExceptions = [];
  for (const evt of client.events) {
    if (evt.method === "Runtime.exceptionThrown")
      runtimeExceptions.push(evt.params.exceptionDetails?.text);
    if (evt.method === "Log.entryAdded" && evt.params.entry?.level === "error")
      consoleErrors.push(evt.params.entry.text);
    if (evt.method === "Runtime.consoleAPICalled" && evt.params.type === "error")
      consoleErrors.push(JSON.stringify(evt.params.args));
  }

  const results = [];
  for (const vp of VIEWPORTS) {
    await client.send("Emulation.setDeviceMetricsOverride", {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 1,
      mobile: vp.width < 600,
    });
    await new Promise((r) => setTimeout(r, 300));

    const evalRes = await client.send("Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => {
        const colorCanvas = document.createElement("canvas");
        colorCanvas.width = 1;
        colorCanvas.height = 1;
        const colorCtx = colorCanvas.getContext("2d");
        function parseColor(str) {
          colorCtx.clearRect(0, 0, 1, 1);
          colorCtx.fillStyle = str;
          colorCtx.fillRect(0, 0, 1, 1);
          const [r, g, b, a] = colorCtx.getImageData(0, 0, 1, 1).data;
          return { r, g, b, a: a / 255 };
        }
        function relLum({ r, g, b }) {
          const f = (c) => {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        }
        function contrast(fg, bg) {
          const l1 = Math.max(relLum(fg), relLum(bg));
          const l2 = Math.min(relLum(fg), relLum(bg));
          return Number(((l1 + 0.05) / (l2 + 0.05)).toFixed(2));
        }
        function effectiveBg(el) {
          let cur = el;
          while (cur) {
            const c = parseColor(getComputedStyle(cur).backgroundColor);
            if (c.a > 0) return c;
            cur = cur.parentElement;
          }
          return { r: 255, g: 255, b: 255, a: 1 };
        }

        const header = document.querySelector("header");
        const main = document.querySelector("main");
        const footer = document.querySelector("footer");
        const h1 = document.querySelector("h1");
        const h1Rect = h1?.getBoundingClientRect();
        const headerRect = header?.getBoundingClientRect();
        const mainRect = main?.getBoundingClientRect();
        const footerRect = footer?.getBoundingClientRect();

        const samples = [
          { label: "h1", el: h1 },
          { label: "tagline", el: document.querySelector("main section p.text-base") },
          { label: "body-card", el: document.querySelector("main section:nth-of-type(2) p") },
          { label: "footer", el: footer?.querySelector("div") },
          { label: "badge", el: header?.querySelector("span.rounded-full") },
        ].filter((s) => s.el).map((s) => {
          const cs = getComputedStyle(s.el);
          const fg = parseColor(cs.color);
          const bg = effectiveBg(s.el);
          return {
            label: s.label,
            fontSize: cs.fontSize,
            lineHeight: cs.lineHeight,
            color: \`rgb(\${fg.r}, \${fg.g}, \${fg.b})\`,
            bg: \`rgb(\${bg.r}, \${bg.g}, \${bg.b})\`,
            contrast: contrast(fg, bg),
          };
        });

        return {
          title: document.title,
          lang: document.documentElement.lang,
          h1Text: h1?.textContent?.trim(),
          h1Visible: Boolean(h1Rect && h1Rect.width > 0 && h1Rect.height > 0),
          hasHeader: Boolean(header),
          hasMain: Boolean(main),
          hasFooter: Boolean(footer),
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
          headerOverlapsMain: Boolean(headerRect && mainRect && headerRect.bottom > mainRect.top + 1),
          mainOverlapsFooter: Boolean(mainRect && footerRect && mainRect.bottom > footerRect.top + 1),
          samples,
        };
      })()`,
    });

    const shot = await client.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
    });
    fs.writeFileSync(path.join(SCREENSHOT_DIR, `${vp.name}.png`), Buffer.from(shot.data, "base64"));
    results.push({ viewport: vp.name, ...evalRes.result.value });
  }

  console.log(JSON.stringify({ consoleErrors, runtimeExceptions, results }, null, 2));
} finally {
  client?.close();
  if (browser.pid) await killTree(browser.pid);
  if (preview.pid) await killTree(preview.pid);
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch {
    // Temp browser profile may remain briefly locked on Windows.
  }
}
