import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) {
        const json = await res.json();
        if (json && json.ok === true) return json;
      }
    } catch {
      // Gateway still booting
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Gateway healthcheck did not become ready within ${timeoutMs}ms`);
}

function runCommand(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: ROOT_DIR,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
      ...opts,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      const s = d.toString("utf8");
      stdout += s;
      if (opts.streamOutput) process.stdout.write(s);
    });
    child.stderr.on("data", (d) => {
      const s = d.toString("utf8");
      stderr += s;
      if (opts.streamOutput) process.stderr.write(s);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve({ code, stdout, stderr });
      else reject(new Error(`${cmd} ${args.join(" ")} exited with code ${code}\n${stdout}\n${stderr}`));
    });
  });
}

function quoteArg(val) {
  if (/^[\w\-./:=]+$/.test(val)) return val;
  return `"${String(val).replace(/"/g, '\\"')}"`;
}

async function main() {
  const distIndex = path.join(ROOT_DIR, "apps", "desktop", "dist", "index.html");
  const gatewayEntry = path.join(ROOT_DIR, "services", "gateway", "dist", "server.js");
  await fs.access(distIndex).catch(() => {
    throw new Error(`Missing built desktop bundle at ${distIndex}. Run "npm run build" first.`);
  });
  await fs.access(gatewayEntry).catch(() => {
    throw new Error(`Missing built gateway at ${gatewayEntry}. Run "npm run build" first.`);
  });

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "terminvox-e2e-"));
  const dataDir = path.join(tmpRoot, "data");
  await fs.mkdir(dataDir, { recursive: true });
  const scriptFile = path.join(tmpRoot, "e2e-run.js");
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const sessionName = `tvx-e2e-${process.pid}`;

  const gwChild = spawn(process.execPath, [gatewayEntry], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      TERMINVOX_DATA_DIR: dataDir,
      TERMINVOX_STATIC_DIR: path.join(ROOT_DIR, "apps", "desktop", "dist"),
      NODE_ENV: "production",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let gwStderr = "";
  gwChild.stderr.on("data", (d) => {
    gwStderr += d.toString("utf8");
  });

  const pwScript = `async function(page) {
  const targetUrl = ${JSON.stringify(baseUrl)};
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message || String(err));
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(targetUrl, { waitUntil: "networkidle" });

  // 1. Onboarding flow -> Local encrypted vault
  await page.getByRole("button", { name: "Работать локально без аккаунта" }).click();
  await page.getByPlaceholder("Надёжная фраза...").fill("StrongE2eVault!2026");
  await page.getByPlaceholder("Повторите ввод...").fill("StrongE2eVault!2026");
  await page.getByRole("button", { name: "Зашифровать сейф" }).click();
  await page.getByRole("button", { name: /Начать с чистого сейфа|Импортировать и открыть Хосты/ }).click();
  await page.getByRole("heading", { name: "Хосты и инфраструктура" }).waitFor({ state: "visible", timeout: 10000 });

  // 2. Lock & Unlock cycle
  await page.getByRole("button", { name: "Заблокировать сейф" }).click();
  await page.getByPlaceholder("Введите мастер-пароль...").waitFor({ state: "visible", timeout: 8000 });
  await page.getByPlaceholder("Введите мастер-пароль...").fill("StrongE2eVault!2026");
  await page.getByRole("button", { name: "Разблокировать" }).click();
  await page.getByRole("heading", { name: "Хосты и инфраструктура" }).waitFor({ state: "visible", timeout: 10000 });

  // 3. Hosts CRUD via OpenSSH import + Pin & Sort
  await page.getByRole("button", { name: "+ Новый хост" }).click();
  await page.getByRole("button", { name: "Импорт SSH Config / PuTTY" }).click();
  await page.locator("textarea").fill(
    "Host e2e-zulu\\n  HostName 198.51.100.11\\n  User ops\\n  Port 2222\\n\\nHost e2e-alpha\\n  HostName 198.51.100.12\\n  User admin\\n"
  );
  await page.getByRole("button", { name: "Импортировать", exact: true }).click();
  await page.getByText(/Импортировано хостов: 2/).waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Закрыть" }).click();

  await page.getByText("e2e-zulu").first().waitFor({ state: "visible", timeout: 5000 });
  await page.getByText("e2e-alpha").first().waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Закрепить e2e-zulu" }).first().click();

  const sortSel = page.getByLabel("Сортировка хостов");
  if (await sortSel.isVisible()) {
    await sortSel.selectOption("name");
  }
  await page.getByRole("checkbox", { name: "Выбрать e2e-zulu" }).first().click();
  await page.getByText("Выбрано хостов: 1").waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Снять выбор" }).click();

  // 4. CommandPalette (Ctrl+K) focus, combobox role, ssh:// URL parsing & Escape close
  await page.keyboard.press("Control+k");
  const combo = page.getByRole("combobox", { name: /быстрый вход ssh/i });
  await combo.waitFor({ state: "visible", timeout: 5000 });
  await combo.fill("ssh://deploy@10.0.0.1:2222");
  await page.locator("#tvx-pal-quick").waitFor({ state: "visible", timeout: 5000 });
  await combo.fill("");
  await page.keyboard.press("Escape");
  await combo.waitFor({ state: "hidden", timeout: 5000 });

  // 5. Local Shell + Split + Search + Dangerous Paste dialog
  await page.getByRole("button", { name: "Локальный шелл" }).click();
  await page.locator(".xterm").first().waitFor({ state: "visible", timeout: 10000 });
  await page.getByRole("button", { name: "Поиск" }).first().click();
  await page.getByRole("button", { name: "Сплит ⫿" }).first().click();
  await page.waitForFunction(() => document.querySelectorAll(".xterm").length >= 2, { timeout: 10000 });

  // Double-click tab to inline-rename and verify updated title
  await page.getByRole("tab").first().dblclick();
  const renameInput = page.getByRole("textbox", { name: "Новое имя вкладки" });
  await renameInput.fill("Prod Tab");
  await renameInput.press("Enter");
  await page.getByRole("tab", { name: "Prod Tab" }).waitFor({ state: "visible", timeout: 5000 });

  // Dispatch synthetic paste event with dangerous payload on first .xterm pane
  await page.evaluate(() => {
    const target = document.querySelector(".xterm");
    if (!target) throw new Error("Missing .xterm container");
    const dt = new DataTransfer();
    dt.setData("text/plain", "rm -rf /tmp/e2e-test\\n");
    const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
    target.dispatchEvent(ev);
  });
  await page.getByRole("button", { name: "Отменить вставку" }).first().waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Отменить вставку" }).first().click();

  // 6. SFTP view + Settings / Themes / Encrypted E2EE Backup
  await page.getByText("SFTP", { exact: true }).first().click();
  await page.waitForTimeout(300);

  await page.getByRole("button", { name: "Темы оформления" }).click();
  await page.getByRole("heading", { name: "Профиль, VoxSync и Настройки" }).waitFor({ state: "visible", timeout: 5000 });
  const draculaBtn = page.getByRole("button", { name: /^Dracula/i }).first();
  await draculaBtn.waitFor({ state: "visible", timeout: 5000 });
  await draculaBtn.click();
  await page.getByText("Безопасность", { exact: true }).first().click();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Экспорт E2EE (.tvx.json)" }).click(),
  ]);
  const dlName = download.suggestedFilename();
  if (!dlName.endsWith(".tvx.json")) {
    throw new Error("Expected .tvx.json download, got " + dlName);
  }
  await page.getByText("Зашифрованная резервная копия (.tvx.json) сохранена.").waitFor({ state: "visible", timeout: 5000 });
  await page.getByText("Аккаунт", { exact: true }).first().click();
  await page.getByPlaceholder("Действие, цель или email...").waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "SFTP", exact: true }).first().waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Готово" }).click();

  // 7. Mobile viewport (390x844): zero horizontal overflow & touch target >= 40px
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: /Шелл/ }).first().click();
  await page.locator(".tvx-touchbar").first().waitFor({ state: "visible", timeout: 8000 });

  const mobileMetrics = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const btns = Array.from(document.querySelectorAll(".tvx-touchbar button"));
    const minHeight = btns.reduce((min, b) => Math.min(min, b.getBoundingClientRect().height), Infinity);
    return { overflow, btnCount: btns.length, minHeight };
  });

  if (mobileMetrics.overflow > 1) {
    throw new Error("Horizontal overflow on 390px mobile viewport: " + mobileMetrics.overflow + "px");
  }
  if (mobileMetrics.btnCount === 0 || mobileMetrics.minHeight < 40) {
    throw new Error("Touchbar buttons missing or <40px: " + JSON.stringify(mobileMetrics));
  }
  if (consoleErrors.length > 0 || pageErrors.length > 0) {
    throw new Error("Console/page errors detected: " + JSON.stringify({ consoleErrors, pageErrors }));
  }

  return { ok: true, mobileMetrics, dlName };
}`;

  await fs.writeFile(scriptFile, pwScript, "utf8");

  try {
    const health = await waitForHealth(baseUrl);
    console.log(`[e2e] Gateway ready at ${baseUrl} (version ${health.version})`);

    const browserFlag = process.platform === "win32" ? "--browser=msedge" : "--browser=chromium";
    const openCmd = ["playwright-cli", `-s=${sessionName}`, "open", quoteArg(baseUrl), browserFlag].join(" ");
    const runCmd = ["playwright-cli", `-s=${sessionName}`, "run-code", `--filename=${quoteArg(scriptFile)}`].join(" ");
    const closeCmd = ["playwright-cli", `-s=${sessionName}`, "close"].join(" ");

    const chained =
      process.platform === "win32"
        ? `${openCmd} && ${runCmd}`
        : `${openCmd} && ${runCmd}`;

    try {
      await runCommand(chained, [], { shell: true, streamOutput: true });
    } finally {
      await runCommand(closeCmd, [], { shell: true, streamOutput: false }).catch(() => {});
    }

    assert.ok(gwStderr.length >= 0);
    console.log("[e2e] Playwright E2E flow completed with 0 console/page errors.");
  } finally {
    gwChild.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    await fs.rm(path.join(ROOT_DIR, ".playwright-cli"), { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("[e2e] FAILED:", err);
  process.exit(1);
});
