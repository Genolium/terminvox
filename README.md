# Terminvox (Терминвокс) v2.2.0

Кроссплатформенный SSH/SFTP-клиент и командный центр управления инфраструктурой с нулевым разглашением (Zero-Knowledge E2EE), построенный методом «чёрного ящика» как полный функциональный аналог Termius с открытой self-hosted синхронизацией для **macOS, Linux, Windows, Android, iOS и Web PWA**.

## Живой деплой и загрузка сборок

- **Релизы (macOS `.dmg`, Linux `.AppImage`/`.deb`/`.rpm`, Windows `.exe`/`.msi`, Android `.apk`/`.aab`, iOS `.ipa`):** [https://github.com/Genolium/terminvox/releases](https://github.com/Genolium/terminvox/releases)
- **Web-приложение / PWA (GitHub Pages):** `https://genolium.github.io/terminvox/`
- **Документация:**
  - [Архитектура, состояние и API-протокол](docs/ARCHITECTURE_AND_API.md)
  - [Отчёт аудита надёжности, безопасности (OWASP) и оптимизации](docs/SECURITY_AND_AUDIT.md)
  - [Руководство по деплою (GitHub Pages, Docker Bastion, Desktop и Mobile)](docs/DEPLOYMENT.md)
  - [Спецификация функциональности (Black-Box Spec)](docs/BLACKBOX_SPEC.md) · [Брендбук](docs/BRAND_GUIDELINES.md)

## Платформы и установка v2.2.0

- **macOS (Universal Apple Silicon + Intel):** `Terminvox_<ver>_universal.dmg` / `Terminvox_universal.app.tar.gz`.
- **Linux (amd64):** `Terminvox_<ver>_amd64.AppImage`, `.deb` (`dpkg -i`), `.rpm` (`rpm -i`).
- **Windows (x64):** `Terminvox_<ver>_x64-setup.exe`, `Terminvox_<ver>_x64_en-US.msi`, портативный `terminvox.exe` (`ConPTY`).
- **Android:** подписанный `Terminvox_<ver>_android_universal.apk` (прямая установка на устройство) и `Terminvox_<ver>_android.aab` (Google Play). Разрешена работа с локальными LAN-шлюзами (`http://192.168.x.x:47821`).
- **iOS:** неподписанный `Terminvox_<ver>_ios_arm64_unsigned.ipa` (установка через AltStore / SideStore / Apple Configurator или переподпись своим профилем) и `Terminvox_<ver>_ios_simulator.app.tar.gz` для симулятора Xcode. Для установки без переподписи можно также открыть `https://genolium.github.io/terminvox/` в Safari и выбрать **«На экран Домой»** (PWA с адаптацией safe-area).

## Ключевые возможности v2.2.0

- **Начальная локация (`cwd`), keep-alive вкладки и 60 тем для всего приложения:**
  - Мгновенный показ текущего пути и баннера сессии после подключения (SSH и локальный PTY/ConPTY), клик по бейджу локации сразу открывает нужный каталог в SFTP, а переключение вкладок и разделов сохраняет состояние буфера вывода.
  - Глобальный движок тем (`themeEngine.ts`) перекрашивает весь интерфейс (`60` встроенных тем, включая палитры в духе классических городских экшенов и стилизованных RPG, плюс импорт `.itermcolors`).
- **Умные подсказки команд из истории (`Command History`):**
  - Автодополнение из истории команд с привязкой к позиции курсора (автоматически открывается ниже или выше строки ввода, не перекрывая текст, либо под кнопкой `История`), управление `Tab` / `→` / `↑` / `↓` / `Esc`, быстрые чипсы в `MultiExec` и выдача в `⌘K`.

- **Чистый старт и гибридная авторизация (`VoxSync`):**
  - 3-шаговый онбординг без демо-данных: вход/регистрация в `VoxSync` (Cloud или Self-Hosted) с rate-limiting, или автономный локальный режим + мастер-пароль E2EE (`Scrypt + XChaCha20-Poly1305` с обнулением ключей в памяти `zeroizeBytes`) и автопоиск `~/.ssh/config`.
  - Главный экран **«Хосты»** с фильтрацией контуров (`PROD`, `Staging`, `Dev`), каскадным наследованием групп и `Workspaces`.
- **Мульти-вкладки терминала, сплиты и запись `.cast`:**
  - Обычный клик всегда открывает чистую вкладку; сплиты (`⫿` / `⊟`) с перетаскиваемым разделителем вызываются только явно.
  - Интерактивный дозапрос пароля/ключа, переподключение в 1 клик, `TOFU / MitM` защита отпечатков `SHA256`, защита от опасной многострочной вставки, потоковое UTF-8 (`StringDecoder`), запись `.cast` (Asciinema v2), `VoxPulse`, `VoxAI` (`Ctrl+I`) и живой **Multiplayer**.
- **SFTP Pro + Проброс портов + Keychain:**
  - Двухпанельный SFTP (подключение к любому сохранённому хосту из списка, бинарный Drag & Drop через Base64, прямой `Remote ↔ Remote`, редактор `CodeMirror 6` с `Diff` и безопасным `sudo mv`).
  - Port Forwarding (`-L`, `-R`, `-D SOCKS5` с защищённым RFC 1928 парсером), генератор/импорт ключей, `Identities` и безопасный `ssh-copy-id`.
- **Защита продакшена и оптимизация:**
  - `0` уязвимостей по `npm audit`, строгие CORS/Origin (против CSWSH), CSP, `X-Frame-Options: DENY`, лимиты тел запросов (`413`), атомарная запись JSON (`0o600`), ленивая загрузка маршрутов `React.lazy` (каждый JS-чанк `< 500 КБ`) и единый статический хостинг SPA внутри `@terminvox/gateway`.
- **Нативный Rust (`Tauri v2`) + Mobile Touch UX:**
  - Нативный `portable-pty` (`ConPTY` / `POSIX PTY`) в `apps/desktop/src-tauri/` с корректной буферизацией многобайтового UTF-8 и завершением дочернего процесса при закрытии панели; сенсорная панель терминала на экранах `<= 860px`.

## Быстрый старт и проверки качества

```bash
npm install
npm run dev
```

```bash
npm audit
npm run typecheck
npm run build
npm run test
npm run unslop
```

Self-Hosted Web + Bastion Gateway в Docker:

```bash
docker compose up -d --build
```
