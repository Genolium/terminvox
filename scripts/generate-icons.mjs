import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const ICONS_DIR = path.join(ROOT, "apps/desktop/src-tauri/icons");
const PUBLIC_DIR = path.join(ROOT, "apps/desktop/public");

const EDGE_CANDIDATES = [
  process.env.EDGE_PATH,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
].filter(Boolean);

const browserPath = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
if (!browserPath) {
  throw new Error("Could not find Edge or Chrome executable for SVG->PNG rasterization");
}

// Smooth Apple-like superellipse path inside a square of size S at offset (ox, oy)
function squirclePath(ox, oy, s) {
  const c = 0.088; // Bezier handle factor for smooth iOS/macOS squircle
  const r = 0.228;
  const p = (x, y) => `${(ox + x * s).toFixed(2)},${(oy + y * s).toFixed(2)}`;
  return [
    `M ${p(0.5, 0)}`,
    `C ${p(1 - r + c, 0)} ${p(1, r - c)} ${p(1, 0.5)}`,
    `C ${p(1, 1 - r + c)} ${p(1 - r + c, 1)} ${p(0.5, 1)}`,
    `C ${p(r - c, 1)} ${p(0, 1 - r + c)} ${p(0, 0.5)}`,
    `C ${p(0, r - c)} ${p(r - c, 0)} ${p(0.5, 0)}`,
    "Z",
  ].join(" ");
}

function logoGroup({ width, centerX = 512, centerY = 512, monochrome = false, strokeWidth = 2.45 }) {
  const height = (width * 16) / 28;
  // Optical centroid of TerminvoxLogo paths (1.8..26.6 => 14.2)
  const scale = width / 28;
  const tx = centerX - 14.2 * scale;
  const ty = centerY - 8.0 * scale;
  const waveGradId = monochrome ? null : "tvxWaveGrad";

  return `
    ${
      monochrome
        ? ""
        : `<defs>
            <linearGradient id="${waveGradId}" x1="9.6" y1="8" x2="26.6" y2="8" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#10B981" />
              <stop offset="55%" stop-color="#2DD4BF" />
              <stop offset="100%" stop-color="#38BDF8" />
            </linearGradient>
            <filter id="tvxGlow" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="0.95" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>`
    }
    <g transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${scale.toFixed(4)})">
      <path
        d="M1.8 4.2L6.6 8L1.8 11.8"
        fill="none"
        stroke="#FFFFFF"
        stroke-width="${strokeWidth}"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <path
        d="M9.6 11.2H12.2C14.1 11.2 15.1 3.4 17.3 3.4C19.5 3.4 20.6 12.6 22.8 12.6C24.2 12.6 24.9 8.2 26.6 8.2"
        fill="none"
        stroke="${monochrome ? "#FFFFFF" : `url(#${waveGradId})`}"
        stroke-width="${strokeWidth}"
        stroke-linecap="round"
        stroke-linejoin="round"
        ${monochrome ? "" : 'filter="url(#tvxGlow)"'}
      />
    </g>
  `;
}

function buildDesktopAppSvg() {
  const sPath = squirclePath(72, 72, 880);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bgGrad" x1="512" y1="72" x2="512" y2="952" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#1B2432" />
      <stop offset="48%" stop-color="#111722" />
      <stop offset="100%" stop-color="#090D14" />
    </linearGradient>
    <radialGradient id="ambientGlow" cx="62%" cy="54%" r="48%">
      <stop offset="0%" stop-color="#14B8A6" stop-opacity="0.16" />
      <stop offset="65%" stop-color="#0EA5E9" stop-opacity="0.06" />
      <stop offset="100%" stop-color="#090D14" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="rimGrad" x1="512" y1="72" x2="512" y2="952" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.22" />
      <stop offset="45%" stop-color="#FFFFFF" stop-opacity="0.06" />
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.10" />
    </linearGradient>
    <filter id="cardShadow" x="-15%" y="-15%" width="130%" height="135%">
      <feDropShadow dx="0" dy="18" stdDeviation="20" flood-color="#000000" flood-opacity="0.45" />
    </filter>
    <clipPath id="squircleClip">
      <path d="${sPath}" />
    </clipPath>
  </defs>
  <g filter="url(#cardShadow)">
    <path d="${sPath}" fill="url(#bgGrad)" />
    <path d="${sPath}" fill="url(#ambientGlow)" />
    <g clip-path="url(#squircleClip)">
      ${logoGroup({ width: 560, centerX: 512, centerY: 512, strokeWidth: 2.55 })}
    </g>
    <path d="${sPath}" fill="none" stroke="url(#rimGrad)" stroke-width="3" />
  </g>
</svg>`;
}

function buildFullBleedBgSvg() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bgGrad" x1="512" y1="0" x2="512" y2="1024" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#1B2432" />
      <stop offset="50%" stop-color="#111722" />
      <stop offset="100%" stop-color="#090D14" />
    </linearGradient>
    <radialGradient id="ambientGlow" cx="62%" cy="54%" r="50%">
      <stop offset="0%" stop-color="#14B8A6" stop-opacity="0.16" />
      <stop offset="65%" stop-color="#0EA5E9" stop-opacity="0.06" />
      <stop offset="100%" stop-color="#090D14" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="1024" height="1024" fill="url(#bgGrad)" />
  <rect width="1024" height="1024" fill="url(#ambientGlow)" />
</svg>`;
}

function buildIosFullBleedSvg() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bgGrad" x1="512" y1="0" x2="512" y2="1024" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#1B2432" />
      <stop offset="50%" stop-color="#111722" />
      <stop offset="100%" stop-color="#090D14" />
    </linearGradient>
    <radialGradient id="ambientGlow" cx="62%" cy="54%" r="50%">
      <stop offset="0%" stop-color="#14B8A6" stop-opacity="0.18" />
      <stop offset="65%" stop-color="#0EA5E9" stop-opacity="0.07" />
      <stop offset="100%" stop-color="#090D14" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="1024" height="1024" fill="url(#bgGrad)" />
  <rect width="1024" height="1024" fill="url(#ambientGlow)" />
  ${logoGroup({ width: 650, centerX: 512, centerY: 512, strokeWidth: 2.55 })}
</svg>`;
}

function buildAndroidForegroundSvg(monochrome = false) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  ${logoGroup({ width: 575, centerX: 512, centerY: 512, monochrome, strokeWidth: 2.55 })}
</svg>`;
}

const faviconPath = squirclePath(4, 4, 56);
const faviconSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <defs>
    <linearGradient id="bg" x1="32" y1="4" x2="32" y2="60" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#1B2432" />
      <stop offset="100%" stop-color="#090D14" />
    </linearGradient>
    <linearGradient id="wave" x1="25" y1="32" x2="50" y2="32" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#10B981" />
      <stop offset="55%" stop-color="#2DD4BF" />
      <stop offset="100%" stop-color="#38BDF8" />
    </linearGradient>
  </defs>
  <path d="${faviconPath}" fill="url(#bg)" stroke="#FFFFFF" stroke-opacity="0.16" stroke-width="1.2" />
  <g transform="translate(11.4 20.4) scale(1.45)">
    <path d="M1.8 4.2L6.6 8L1.8 11.8" stroke="#FFFFFF" stroke-width="2.55" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M9.6 11.2H12.2C14.1 11.2 15.1 3.4 17.3 3.4C19.5 3.4 20.6 12.6 22.8 12.6C24.2 12.6 24.9 8.2 26.6 8.2" stroke="url(#wave)" stroke-width="2.55" stroke-linecap="round" stroke-linejoin="round" />
  </g>
</svg>
`;
fs.writeFileSync(path.join(PUBLIC_DIR, "favicon.svg"), faviconSvg, "utf8");

const jobs = [
  { name: "app-icon.png", svg: buildDesktopAppSvg() },
  { name: "ios-icon.png", svg: buildIosFullBleedSvg() },
  { name: "android-bg.png", svg: buildFullBleedBgSvg() },
  { name: "android-fg.png", svg: buildAndroidForegroundSvg(false) },
  { name: "android-monochrome.png", svg: buildAndroidForegroundSvg(true) },
];

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tvx-icons-"));
const debugPort = 9341;
const browser = spawn(
  browserPath,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    "about:blank",
  ],
  { stdio: "ignore" }
);

async function waitForCdp() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Browser CDP not ready");
}

try {
  const wsUrl = await waitForCdp();
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", rej, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (evt) => {
    const msg = JSON.parse(String(evt.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });
  const cdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await cdp("Page.enable");
  await cdp("Emulation.setDeviceMetricsOverride", {
    width: 1024,
    height: 1024,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp("Emulation.setDefaultBackgroundColorOverride", {
    color: { r: 0, g: 0, b: 0, a: 0 },
  });

  for (const job of jobs) {
    const html = `<!doctype html><html><body style="margin:0;padding:0;background:transparent;overflow:hidden;">${job.svg}</body></html>`;
    const frameTree = await cdp("Page.getFrameTree");
    await cdp("Page.setDocumentContent", {
      frameId: frameTree.frameTree.frame.id,
      html,
    });
    await new Promise((r) => setTimeout(r, 120));
    const shot = await cdp("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      omitBackground: true,
    });
    const outPath = path.join(ICONS_DIR, job.name);
    fs.writeFileSync(outPath, Buffer.from(shot.data, "base64"));
    console.log("Generated", outPath);
  }

  ws.close();
} finally {
  browser.kill();
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch {}
}
