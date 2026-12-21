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
  const bastionDataDir = path.join(tmpRoot, "data-bastion");
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(bastionDataDir, { recursive: true });
  const scriptFile = path.join(tmpRoot, "e2e-run.js");
  const bastionScriptFile = path.join(tmpRoot, "e2e-bastion.js");
  const backupFile = path.join(tmpRoot, "e2e-backup.tvx.json");
  const port = await getFreePort();
  const bastionPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const bastionUrl = `http://127.0.0.1:${bastionPort}`;
  const sessionName = `tvx-e2e-${process.pid}`;
  const bastionSessionName = `tvx-e2e-bastion-${process.pid}`;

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

  // 1. Onboarding flow -> Local encrypted vault + password strength meter
  await page.getByRole("button", { name: "Работать локально без аккаунта" }).click();
  await page.getByPlaceholder("Надёжная фраза...").fill("StrongE2eVault!2026");
  await page.getByText("Надёжный", { exact: true }).waitFor({ state: "visible", timeout: 5000 });
  await page.getByPlaceholder("Повторите ввод...").fill("StrongE2eVault!2026");
  await page.getByRole("button", { name: "Зашифровать сейф" }).click();
  await page.getByRole("button", { name: /Начать с чистого сейфа|Импортировать и открыть Хосты/ }).click();
  await page.getByRole("heading", { name: "Хосты и инфраструктура" }).waitFor({ state: "visible", timeout: 10000 });

  // 1b. Keyboard "/" quick-focus shortcut focuses host search without leaking "/"
  await page.getByRole("heading", { name: "Хосты и инфраструктура" }).click();
  await page.keyboard.press("/");
  await page.waitForTimeout(100);
  const hostSearch = page.getByRole("searchbox", { name: "Поиск хостов" });
  const searchCheck = await hostSearch.evaluate((el) => ({
    focused: document.activeElement === el,
    value: el.value,
  }));
  if (!searchCheck.focused || searchCheck.value !== "") {
    throw new Error("Expected '/' shortcut to focus empty host search, got " + JSON.stringify(searchCheck));
  }
  await hostSearch.blur();

  // 2. Lock & Unlock cycle (disabled submit while empty)
  await page.getByRole("button", { name: "Заблокировать сейф" }).click();
  await page.getByPlaceholder("Введите мастер-пароль...").waitFor({ state: "visible", timeout: 8000 });
  const unlockBtn = page.getByRole("button", { name: "Разблокировать" });
  if (!(await unlockBtn.isDisabled())) {
    throw new Error("Expected Разблокировать button to be disabled while password is empty");
  }
  await page.getByPlaceholder("Введите мастер-пароль...").fill("StrongE2eVault!2026");
  await unlockBtn.click();
  await page.getByRole("heading", { name: "Хосты и инфраструктура" }).waitFor({ state: "visible", timeout: 10000 });

  // 3. Hosts validation, Effective Config preview, OpenSSH import, password set/clear, nested groups & batch move
  await page.getByRole("button", { name: "+ Новый хост" }).click();
  await page.locator("#h-label").fill("e2e-manual");
  await page.locator("#h-addr").fill("198.51.100.55");
  await page.locator("#h-port").fill("99999");
  await page.getByRole("button", { name: "Сохранить и подключиться" }).click();
  await page.getByText(/Порт SSH должен быть в диапазоне 1–65535/).waitFor({ state: "visible", timeout: 5000 });
  await page.locator("#h-port").fill("2222");
  await page.getByText(/Итоговая конфигурация/).waitFor({ state: "visible", timeout: 5000 });

  // Switch to OpenSSH import (avoid auto-connecting to fake IP)
  await page.getByRole("button", { name: "Импорт SSH Config / PuTTY" }).click();
  await page.locator("textarea").fill(
    "Host e2e-zulu\\n  HostName 198.51.100.11\\n  User ops\\n  Port 2222\\n\\nHost e2e-alpha\\n  HostName 198.51.100.12\\n  User admin\\n"
  );
  await page.getByRole("button", { name: "Импортировать", exact: true }).click();
  await page.getByText(/Импортировано хостов: 2/).waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Закрыть" }).click();

  await page.getByText("e2e-zulu").first().waitFor({ state: "visible", timeout: 5000 });
  await page.getByText("e2e-alpha").first().waitFor({ state: "visible", timeout: 5000 });

  // Edit e2e-zulu: set password, save, reopen, verify & clear password
  const zuluRow = page.locator("tr", { hasText: "e2e-zulu" }).first();
  await zuluRow.getByRole("button", { name: "Изм." }).click();
  await page.locator("#h-pass").fill("TempPw123!");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await page.locator("#h-pass").waitFor({ state: "hidden", timeout: 5000 });
  await zuluRow.getByRole("button", { name: "Изм." }).click();
  const savedPw = await page.locator("#h-pass").inputValue();
  if (savedPw !== "TempPw123!") {
    throw new Error("Expected saved host password TempPw123!, got " + savedPw);
  }
  await page.locator("#h-pass").fill("");
  await page.getByText(/Итоговая конфигурация/).waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await page.locator("#h-pass").waitFor({ state: "hidden", timeout: 5000 });

  // Nested groups: Prod -> Prod EU + batch move e2e-zulu into Prod EU
  await page.getByRole("button", { name: "+ Группа" }).click();
  await page.locator("#grp-name").fill("Prod");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await page.locator("#grp-name").waitFor({ state: "hidden", timeout: 5000 });

  await page.getByRole("button", { name: "+ Группа" }).click();
  await page.locator("#grp-name").fill("Prod EU");
  await page.getByLabel("Родительская группа").selectOption({ label: "Prod" });
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await page.locator("#grp-name").waitFor({ state: "hidden", timeout: 5000 });

  await page.getByRole("button", { name: "Закрепить e2e-zulu" }).first().click();
  await page.getByRole("button", { name: "Открепить e2e-zulu" }).first().waitFor({ state: "visible", timeout: 5000 });
  const sortSel = page.getByLabel("Сортировка хостов");
  if (await sortSel.isVisible()) {
    await sortSel.selectOption("name");
    await page.locator("tbody tr").first().getByText("e2e-alpha").waitFor({ state: "visible", timeout: 5000 });
  }
  await page.getByRole("checkbox", { name: "Выбрать e2e-zulu" }).first().click();
  await page.getByText("Выбрано хостов: 1").waitFor({ state: "visible", timeout: 5000 });
  await page.getByLabel("Назначить группу выбранным хостам").selectOption({ label: "Prod EU" });
  await page.getByRole("button", { name: "В группу" }).click();
  await page.getByRole("button", { name: "Prod (1)" }).waitFor({ state: "visible", timeout: 5000 });

  await page.getByRole("checkbox", { name: "Выбрать e2e-alpha" }).first().click();
  await page.getByText("Выбрано хостов: 1").waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Снять выбор" }).click();

  // 4. CommandPalette (Ctrl+K) focus, combobox role, ssh:// URL parsing, > prefix mode & Escape close
  await page.keyboard.press("Control+k");
  const combo = page.getByRole("combobox", { name: /быстрый вход ssh/i });
  await combo.waitFor({ state: "visible", timeout: 5000 });
  await combo.fill("ssh://deploy@10.0.0.1:2222");
  await page.locator("#tvx-pal-quick").waitFor({ state: "visible", timeout: 5000 });
  await combo.fill(">шелл");
  await page.getByText("Новый локальный шелл").waitFor({ state: "visible", timeout: 5000 });
  await combo.fill("");
  await page.keyboard.press("Escape");
  await combo.waitFor({ state: "hidden", timeout: 5000 });

  // 5. Tunnels port conflict, Keychain in-modal error, Snippets MultiExec param modal
  await page.getByText("Туннели", { exact: true }).first().click();
  await page.locator("#tun-lbl").fill("PG");
  await page.locator("#tun-lp").fill("15432");
  await page.locator("#tun-tp").fill("5432");
  await page.getByRole("button", { name: "Создать", exact: true }).click();
  await page.getByText("PG", { exact: true }).first().waitFor({ state: "visible", timeout: 5000 });
  await page.waitForFunction(() => document.querySelector("#tun-lbl")?.value === "", { timeout: 5000 });
  await page.locator("#tun-lbl").fill("PG-Conflict");
  await page.locator("#tun-lp").fill("15432");
  await page.locator("#tun-tp").fill("5433");
  await page.getByRole("button", { name: "Создать", exact: true }).click();
  await page.getByText(/Конфликт портов/).waitFor({ state: "visible", timeout: 5000 });

  await page.getByText("Ключи", { exact: true }).first().click();
  await page.getByRole("button", { name: "Импорт .pem / ключа" }).click();
  await page.getByRole("button", { name: "Сохранить в Keychain" }).click();
  await page.getByText(/Укажите название и содержимое приватного ключа/).waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Отмена" }).click();

  await page.getByText("Сниппеты", { exact: true }).first().click();
  await page.getByLabel("Название сниппета").fill("Logs");
  await page.getByLabel("Команда сниппета").fill("tail -n {{lines=50}} /var/log/{{app=nginx}}.log");
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  await page.getByText("Logs", { exact: true }).first().waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "В MultiExec" }).first().click();
  await page.getByRole("heading", { name: "Параметры: Logs" }).waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Подставить в MultiExec" }).click();
  const multiVal = await page.getByLabel("Команда MultiExec").inputValue();
  if (multiVal !== "tail -n 50 /var/log/nginx.log") {
    throw new Error("Expected rendered MultiExec cmd, got " + multiVal);
  }
  await page.getByRole("button", { name: "Библиотека шаблонов" }).first().click();
  await page.getByRole("heading", { name: "Библиотека DevOps-шаблонов" }).waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Установить пакет (4)" }).first().click();
  await page.getByText("Добавлено шаблонов: 4.").waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Закрыть" }).first().click();
  await page.getByText("Логи контейнера", { exact: true }).first().waitFor({ state: "visible", timeout: 5000 });

  // 6. Local Shell + Split + Search + Rename + Dangerous Paste dialog
  await page.getByText("Хосты", { exact: true }).first().click();
  await page.getByRole("button", { name: "Локальный шелл" }).click();
  await page.locator(".xterm").first().waitFor({ state: "visible", timeout: 10000 });
  await page.getByRole("button", { name: "Поиск" }).first().click();
  await page.getByRole("button", { name: "Сплит ⫿" }).first().click();
  await page.waitForFunction(() => document.querySelectorAll(".xterm").length >= 2, { timeout: 10000 });

  await page.getByRole("tab").first().dblclick();
  const renameInput = page.getByRole("textbox", { name: "Новое имя вкладки" });
  await renameInput.fill("Prod Tab");
  await renameInput.press("Enter");
  await page.getByRole("tab", { name: "Prod Tab" }).waitFor({ state: "visible", timeout: 5000 });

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

  // 7. SFTP view + Settings / Themes / Plain export confirmation / Encrypted E2EE Backup / Audit
  await page.getByText("SFTP", { exact: true }).first().click();
  await page.waitForTimeout(300);

  await page.getByRole("button", { name: "Темы оформления" }).click();
  await page.getByRole("heading", { name: "Профиль, VoxSync и Настройки" }).waitFor({ state: "visible", timeout: 5000 });
  const draculaBtn = page.getByRole("button", { name: /^Dracula/i }).first();
  await draculaBtn.waitFor({ state: "visible", timeout: 5000 });
  await draculaBtn.click();
  await page.getByText("Безопасность", { exact: true }).first().click();

  await page.getByRole("button", { name: "Экспорт Plain (.json)" }).click();
  await page.getByRole("button", { name: "Подтвердить экспорт без шифрования" }).waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Отмена" }).click();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Экспорт E2EE (.tvx.json)" }).click(),
  ]);
  const dlName = download.suggestedFilename();
  if (!dlName.endsWith(".tvx.json")) {
    throw new Error("Expected .tvx.json download, got " + dlName);
  }
  await download.saveAs(${JSON.stringify(backupFile)});
  await page.getByText("Зашифрованная резервная копия (.tvx.json) сохранена.").waitFor({ state: "visible", timeout: 5000 });
  await page.getByText("Аккаунт", { exact: true }).first().click();
  await page.getByPlaceholder("Действие, цель или email...").waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "SFTP", exact: true }).first().waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Готово" }).click();

  // 8. Mobile viewport (390x844): zero horizontal overflow across all 6 views & touch target >= 40px
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: /Шелл/ }).first().click();
  await page.locator(".tvx-touchbar").first().waitFor({ state: "visible", timeout: 8000 });

  const checkOverflow = async (label) => {
    const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (ov > 1) {
      throw new Error("Horizontal overflow on 390px mobile view [" + label + "]: " + ov + "px");
    }
    return ov;
  };

  const mobileMetrics = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const btns = Array.from(document.querySelectorAll(".tvx-touchbar button"));
    const minHeight = btns.reduce((min, b) => Math.min(min, b.getBoundingClientRect().height), Infinity);
    return { overflow, btnCount: btns.length, minHeight };
  });

  if (mobileMetrics.overflow > 1) {
    throw new Error("Horizontal overflow on 390px mobile viewport [shell]: " + mobileMetrics.overflow + "px");
  }
  if (mobileMetrics.btnCount === 0 || mobileMetrics.minHeight < 40) {
    throw new Error("Touchbar buttons missing or <40px: " + JSON.stringify(mobileMetrics));
  }

  for (const navLabel of ["Хосты", "SFTP", "Туннели", "Ключи", "Снипп."]) {
    await page.locator("nav").getByRole("button", { name: new RegExp("^" + navLabel.replace(".", "\\.")) }).first().click();
    await page.waitForTimeout(150);
    await checkOverflow(navLabel);
  }

  // Mobile Settings modal: 2x2 tab bar with 0 clipping and 0 horizontal overflow
  await page.getByRole("button", { name: "Настройки и аккаунт" }).click();
  await page.getByRole("heading", { name: "Профиль, VoxSync и Настройки" }).waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(300);
  const settingsTabAudit = await page.evaluate(() => {
    const card = document.querySelector(".lg-modal-card");
    const tablist = document.querySelector('[role="tablist"][aria-label="Разделы настроек"]');
    if (!card || !tablist) return { ok: false, reason: "Missing modal card or tablist" };
    const cardRect = card.getBoundingClientRect();
    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
    if (tabs.length !== 4) return { ok: false, reason: "Expected 4 tabs, got " + tabs.length };
    const issues = [];
    for (const tab of tabs) {
      const r = tab.getBoundingClientRect();
      const label = (tab.textContent || "").trim();
      if (r.width <= 60) issues.push(label + " width=" + r.width);
      if (r.height < 40) issues.push(label + " height=" + r.height);
      if (r.left < cardRect.left - 1) issues.push(label + " left clipped");
      if (r.right > cardRect.right + 1) issues.push(label + " right clipped");
      if (tab.scrollWidth > tab.clientWidth + 2) issues.push(label + " text truncated");
    }
    return { ok: issues.length === 0, count: tabs.length, issues };
  });
  if (!settingsTabAudit.ok) {
    throw new Error("Mobile Settings tab bar check failed: " + JSON.stringify(settingsTabAudit));
  }
  await checkOverflow("settings-mobile");
  await page.getByRole("tab", { name: "VoxAI" }).click();
  await page.locator("#ai-prov").waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Готово" }).click();
  await page.getByRole("heading", { name: "Профиль, VoxSync и Настройки" }).waitFor({ state: "hidden", timeout: 5000 });

  // Close open local shell tab cleanly before reset/backup round-trip & gateway SIGTERM
  await page.getByRole("button", { name: /Шелл/ }).first().click();
  await page.waitForTimeout(150);
  const closeTabBtn = page.getByRole("button", { name: /Закрыть вкладку/i }).first();
  if (await closeTabBtn.isVisible().catch(() => false)) {
    await closeTabBtn.click();
    await page.waitForTimeout(200);
  }

  // 9. Full E2EE backup restore round-trip on desktop: reset vault -> empty local -> import .tvx.json -> preview -> apply
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Локально" }).click();
  await page.getByText("Безопасность", { exact: true }).first().click();
  await page.getByRole("button", { name: "Сбросить локальный сейф" }).click();
  await page.getByRole("button", { name: "Подтвердить полный сброс сейфа" }).click();
  await page.getByRole("button", { name: "Работать локально без аккаунта" }).waitFor({ state: "visible", timeout: 10000 });
  await page.getByRole("button", { name: "Работать локально без аккаунта" }).click();
  await page.getByRole("button", { name: "Без пароля" }).click();
  await page.getByRole("button", { name: /Начать с чистого сейфа|Импортировать и открыть Хосты/ }).click();
  await page.getByText("Пока нет добавленных серверов").waitFor({ state: "visible", timeout: 10000 });

  await page.getByRole("button", { name: "Локально" }).click();
  await page.getByText("Безопасность", { exact: true }).first().click();
  await page.locator('input[aria-label="Импорт файла резервной копии JSON"]').setInputFiles(${JSON.stringify(backupFile)});
  const backupPwInput = page.locator('input[aria-label="Мастер-пароль резервной копии"]');
  await backupPwInput.waitFor({ state: "visible", timeout: 5000 });
  await backupPwInput.fill("StrongE2eVault!2026");
  await page.getByRole("button", { name: "Импортировать", exact: true }).click();
  await page.getByText(/Хостов \\+2/).waitFor({ state: "visible", timeout: 8000 });
  await page.getByRole("button", { name: "Применить импорт" }).click();
  await page.getByRole("button", { name: "Готово" }).click();
  await page.getByText("e2e-zulu").first().waitFor({ state: "visible", timeout: 5000 });
  await page.getByText("e2e-alpha").first().waitFor({ state: "visible", timeout: 5000 });

  if (consoleErrors.length > 0 || pageErrors.length > 0) {
    throw new Error("Console/page errors detected: " + JSON.stringify({ consoleErrors, pageErrors }));
  }

  return { ok: true, mobileMetrics, dlName };
}`;

  await fs.writeFile(scriptFile, pwScript, "utf8");

  const bastionScript = `async function(page) {
  const targetUrl = ${JSON.stringify(bastionUrl)};
  const consoleErrors = [];
  const pageErrors = [];
  const httpErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message || String(err));
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      httpErrors.push(res.status() + " " + res.url());
    }
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(targetUrl, { waitUntil: "networkidle" });

  // 1. Calm VoxSync info notice instead of Offline warning on authRequired gateway
  await page.getByText(/Шлюз онлайн \\(защищённый режим VoxSync\\)/).waitFor({ state: "visible", timeout: 10000 });
  await page.getByRole("button", { name: "Работать локально без аккаунта" }).click();
  await page.getByPlaceholder("Надёжная фраза...").fill("BastionLocal!2026");
  await page.getByPlaceholder("Повторите ввод...").fill("BastionLocal!2026");
  await page.getByRole("button", { name: "Зашифровать сейф" }).click();
  await page.getByText(/Автосканирование/).waitFor({ state: "visible", timeout: 5000 });
  await page.getByRole("button", { name: "Начать с чистого сейфа" }).click();
  await page.getByRole("heading", { name: "Хосты и инфраструктура" }).waitFor({ state: "visible", timeout: 10000 });

  // 2. Local E2EE fallback lock/unlock works offline with zero 401 calls
  await page.getByRole("button", { name: "Заблокировать сейф" }).click();
  await page.getByPlaceholder("Введите мастер-пароль...").fill("BastionLocal!2026");
  await page.getByRole("button", { name: "Разблокировать" }).click();
  await page.getByRole("heading", { name: "Хосты и инфраструктура" }).waitFor({ state: "visible", timeout: 10000 });

  // 3. Capsule shows "Войти · VoxSync" (not Offline) & host-local buttons are hidden
  await page.getByRole("button", { name: "Войти · VoxSync" }).waitFor({ state: "visible", timeout: 5000 });
  if ((await page.getByRole("button", { name: "Offline" }).count()) > 0) {
    throw new Error("Expected no Offline indicator on reachable authRequired gateway");
  }
  if ((await page.getByRole("button", { name: "Локальный шелл" }).count()) > 0) {
    throw new Error("Expected Локальный шелл to be hidden in Cloud Bastion mode");
  }

  // 4. Visit all 5 views; SFTP displays clean VoxSync CTA instead of 401 error
  await page.getByText("SFTP", { exact: true }).first().click();
  await page.getByText("Требуется вход в VoxSync").first().waitFor({ state: "visible", timeout: 5000 });
  for (const label of ["Туннели", "Ключи", "Сниппеты", "Хосты"]) {
    await page.getByText(label, { exact: true }).first().click();
    await page.waitForTimeout(150);
  }

  if (consoleErrors.length > 0 || pageErrors.length > 0 || httpErrors.length > 0) {
    throw new Error("Bastion E2E errors: " + JSON.stringify({ consoleErrors, pageErrors, httpErrors }));
  }
  return { ok: true, httpErrors: 0 };
}`;
  await fs.writeFile(bastionScriptFile, bastionScript, "utf8");

  let gwBastion = null;
  let gwBastionStderr = "";

  try {
    const health = await waitForHealth(baseUrl);
    console.log(`[e2e] Gateway ready at ${baseUrl} (version ${health.version})`);

    const browserFlag = process.platform === "win32" ? "--browser=msedge" : "--browser=chromium";
    const openCmd = ["playwright-cli", `-s=${sessionName}`, "open", quoteArg(baseUrl), browserFlag].join(" ");
    const runCmd = ["playwright-cli", `-s=${sessionName}`, "run-code", `--filename=${quoteArg(scriptFile)}`].join(" ");
    const closeCmd = ["playwright-cli", `-s=${sessionName}`, "close"].join(" ");

    const chained = `${openCmd} && ${runCmd}`;

    try {
      await runCommand(chained, [], { shell: true, streamOutput: true });
    } finally {
      await runCommand(closeCmd, [], { shell: true, streamOutput: false }).catch(() => {});
    }

    assert.equal(
      /UnhandledPromiseRejection|uncaughtException|ReferenceError:|TypeError:/i.test(gwStderr),
      false,
      `Unexpected gateway stderr:\n${gwStderr}`
    );

    // Phase 2: Hardened Bastion gateway (TERMINVOX_REQUIRE_AUTH=1 + TERMINVOX_DISABLE_HOST_LOCAL=1)
    gwBastion = spawn(process.execPath, [gatewayEntry], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(bastionPort),
        TERMINVOX_DATA_DIR: bastionDataDir,
        TERMINVOX_STATIC_DIR: path.join(ROOT_DIR, "apps", "desktop", "dist"),
        TERMINVOX_REQUIRE_AUTH: "1",
        TERMINVOX_DISABLE_HOST_LOCAL: "1",
        NODE_ENV: "production",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    gwBastion.stderr.on("data", (d) => {
      gwBastionStderr += d.toString("utf8");
    });
    const bHealth = await waitForHealth(bastionUrl);
    assert.equal(bHealth.authRequired, true);
    assert.equal(bHealth.hostLocalDisabled, true);
    console.log(`[e2e] Bastion gateway ready at ${bastionUrl} (authRequired=true, hostLocalDisabled=true)`);

    const bOpen = ["playwright-cli", `-s=${bastionSessionName}`, "open", quoteArg(bastionUrl), browserFlag].join(" ");
    const bRun = ["playwright-cli", `-s=${bastionSessionName}`, "run-code", `--filename=${quoteArg(bastionScriptFile)}`].join(" ");
    const bClose = ["playwright-cli", `-s=${bastionSessionName}`, "close"].join(" ");
    try {
      await runCommand(`${bOpen} && ${bRun}`, [], { shell: true, streamOutput: true });
    } finally {
      await runCommand(bClose, [], { shell: true, streamOutput: false }).catch(() => {});
    }
    assert.equal(
      /UnhandledPromiseRejection|uncaughtException|ReferenceError:|TypeError:/i.test(gwBastionStderr),
      false,
      `Unexpected bastion gateway stderr:\n${gwBastionStderr}`
    );

    console.log("[e2e] Playwright E2E flow (local + hardened bastion) completed with 0 console/page/HTTP errors.");
  } finally {
    gwChild.kill("SIGTERM");
    gwBastion?.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    await fs.rm(path.join(ROOT_DIR, ".playwright-cli"), { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("[e2e] FAILED:", err);
  process.exit(1);
});
