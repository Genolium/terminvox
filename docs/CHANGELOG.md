# История изменений Terminvox (Changelog)

Все заметные улучшения безопасности, архитектуры, CLI, нативного Rust-ядра и пользовательского интерфейса.

---

## `v2.6.0` — Security Hardening (Round 3), Modular Terminal & SFTP Overhaul, CLI Expansion

### Безопасность, криптография и надежность (`@terminvox/core`, `@terminvox/transport`, `@terminvox/gateway`, Rust)
- **Криптография и синхронизация (`@terminvox/core` & `useTerminvoxStore`):** привязка контекста AAD `${vaultId}:${recordId}:v2` в облачной синхронизации, проверка all-zero X25519 и `wrapped.version`, детерминированный `canonicalJson()` в CRDT с клампингом HLC и очисткой устаревших tombstones, принудительная очистка секретов при `loginAccount`/`lockVault` и guard записи `persistSnapshot`.
- **OpenSSH и инъекции:** исправлен многосекционный разбор `Port 22` и добавлена защита от `#`/`!`/`-` опций при импорте/экспорте OpenSSH.
- **Шлюз (`@terminvox/gateway`):** добавлен TCP-пробник `POST /api/hosts/probe`, партиционированное хранение `syncStore`, чтение крайнего правого `X-Forwarded-For` при `TERMINVOX_TRUST_PROXY=1`, единая обработка `OPTIONS 204`, корректная отдача `HEAD` статики без чтения тела, увеличенный до `24 MiB` JSON-лимит для `/api/sftp/write` (поддержка 15 МБ base64 загрузок), принудительная WS auth-проверка, проверка прав в мультиплеере и токенов `sessionOwners`.
- **Rust Tauri Core & Транспорт:** проверка `symlink_metadata` без следования по симлинкам, монотонный `NEXT_TEMP_SEQ` для временных файлов, очистка `TERMINVOX_*` переменных окружения при запуске дочернего шелла, улучшенные статусы и переподключение `WsBridgeTransport`.

### Терминал, SFTP, UI и WCAG AA (`@terminvox/desktop`)
- **Модульный терминал (`components/terminal/`):** `TerminalWorkspace.tsx` декомпозирован на специализированные модули (`xtermHelpers`, `CommandSuggestionPopover`, `CommandSuggestionContainer`, `TerminalPaneToolbar`, `TerminalOverlays`, `SplitTreeRenderer`); управление жизненным циклом WebGL при смене видимости, синхронизация PTY при изменении шрифта, пропуск подсказок на alt-screen и оптимизация перерендеров.
- **Продуктивность терминала:** поиск со счётчиком совпадений, регистрацией (`Aa`) и RegExp + декорации скроллбара, `copyOnSelect`, `rightClickPaste`, горячие клавиши (`Ctrl+Shift+C/V/Enter/D/E/R/W`, `Ctrl+Tab`), PointerCapture/клавиатурное изменение ширины сплита, VoxAI с контекстом ОС/ошибок/уровнем риска, прогресс-бар и автообновление VoxPulse, модал шпаргалки клавиш `KeyboardShortcutsModal` (`?` / `Ctrl+/`).
- **Все 63 темы WCAG AA & Палитра:** в `themeEngine.ts` гарантирован контраст WCAG AA для тёмных тем средней яркости (например, `grass`) и светлых тем (например, `silver-aerogel`); `CommandPalette` (`Ctrl+K`) дополнена нечёткой подсветкой, вкладками, глобальными действиями, цветовыми образцами и ARIA-доступностью.
- **Хосты, SFTP, Сниппеты, Туннели и Настройки:**
  - `HostsVaultView` / `HostEditorModal`: избранное/закрепление (`pinning`), недавние хосты, TCP-пинг, сетка/список, отображение источника наследования, `keepAliveSec`, `startupSnippetId`.
  - `DualPaneSftpView` + ленивый `RemoteFileEditorModal`: `CodeMirror 6` через `Compartment`, `Ctrl/Cmd+S`, индикатор несохранённых изменений, мультивыделение, кросс-панельный D&D, предпросмотр изображений/файлов и горячие клавиши (`Backspace`/`F2`/`F7`/`Delete`).
  - `SnippetsMultiExecView`, `TunnelStudioView`, `KeychainSecurityView`, `SettingsAccountModal`: папки и теги сниппетов, контекст `{{host.*}}`, экспорт отчёта `.md`/`.json`, live-поллинг и форматирование трафика туннелей, зашифрованный экспорт сейфа `.tvx.json` и фильтр тем по категориям.

### CLI (`@terminvox/cli`) и верификация
- **Новые команды `tvx`:** `probe`, `tunnel stop`, `themes`, `ai`, флаги `--json` и `--version`, безопасное форматирование дат в `audit` и расширенные тесты CLI.
- **Тесты и E2E:** добавлены модульные тесты `@terminvox/desktop` (`themeAndStore.test.ts` в общем `npm run test`), проверены все тестовые наборы (`core`, `transport`, `gateway`, `desktop`, `cli`, `cargo test`), `npm run unslop` (`0` замечаний), `npm audit --omit=dev --audit-level=high` (`0` уязвимостей) и сквозная проверка Playwright (`1440×900` и `390×844`).

---

## `v2.5.0` — Round-2 Security Hardening, Deep UI Craft & Hardened Deployment

### Безопасность и Backend (`@terminvox/gateway`, `@terminvox/cli`, Docker, Rust)
- **Доверенный прокси и изоляция Docker:** поддержка `TERMINVOX_TRUST_PROXY=1` в `resolveClientIp()` для корректного per-IP rate-limiting за Nginx/Caddy, `TERMINVOX_BIND_HOST` в `docker-compose.yml` (позволяет слушать только `127.0.0.1:47821`), `read_only: true`, `tmpfs` (`noexec,nosuid,nodev`) и `pids_limit: 256`.
- **Управление сессиями устройств:** добавлены эндпоинты `POST /api/auth/logout-all` и `DELETE /api/auth/sessions/:sessionId`, детерминированный `DeviceSessionInfo.id` и мгновенное закрытие отозванных WebSocket-подключений (`disconnectWebSocketsByHashes()`).
- **DoS & Санитизация:** предварительный отказ (HTTP 400) для паролей длиннее `512` символов до `scrypt`, очистка ANSI/управляющих символов на `POST /api/audit` и в именах устройств, лимиты `MAX_SESSIONS_PER_SCOPE = 32` и `MAX_TUNNELS_PER_SCOPE = 32`.
- **SFTP & VoxPulse:** строгая проверка типа файла `isRegularMode(mode)` при чтении/скачивании/передаче, лимит записи `16 МБ`, защита `listLocal` на битых симлинках (`fsp.lstat`), резервный расчёт памяти из `/proc/meminfo` для Alpine/BusyBox.
- **Rust Tauri Core & CLI:** предварительная проверка метаданных до открытия файла в `read_file_base64_bounded`, `10` юнит-тестов `cargo test`, команды `tvx doctor` и `tvx logout-all` с собственным автотестом в `@terminvox/cli`.
- **CI:** в `.github/workflows/ci.yml` добавлены джоб `verify-rust-core` (`cargo test`) и проверка `npm audit --omit=dev --audit-level=high`; в `release.yml` обновлён `macos-latest` для избежания таймаутов очереди раннера.

### Глубокие улучшения UX и продуктивности (`@terminvox/core`, `@terminvox/desktop`)
- **Терминал и подсветка синтаксиса (`TerminalSyntaxHighlighter`):** добавлена подсветка статусов Kubernetes (`CrashLoopBackOff`, `OOMKilled`, `Evicted`, `ContainerCreating`, `Completed` и др.), контекстных HTTP-кодов (`HTTP/1.x 200`, `status=502`) и ключей YAML (`key: value`); добавлены живой статус-индикатор сессии, чистый экспорт `.log`, кнопка «Очистить» буфер и адаптивный перенос панели инструментов без горизонтального обрезания.
- **Хосты (`HostsVaultView`):** фильтры по `#тегам`, дублирование хоста в один клик («Копия») и безопасный экспорт `~/.ssh/config` (`exportHostsToOpenSshConfig()` без утечки секретов).
- **SFTP (`DualPaneSftpView`):** кликабельная сортировка колонок (`Имя`, `Размер`, `Права`), модальное переименование (`sftpRename`), кнопка копирования пути и процентный индикатор прогресса передачи.
- **Сниппеты, MultiExec и Навигация:** экспорт/импорт сниппетов в JSON, копирование вывода MultiExec, глобальные горячие клавиши `Alt+1..Alt+6`, стойкий к спящему режиму таймер автоблокировки + 3s-антидребезг синхронизации после пробуждения, разделение PWA-иконок `"any"`/`"maskable"` и UI отзыва устройств в Настройках.

### Расширенные автотесты и E2E-проверка
- Добавлены 50-итерационный CRDT fuzz-тест (коммутативность, идемпотентность, ассоциативность), `10 000`-строчный бенчмарк + ReDoS-проверка хайлайтера, round-trip тест `exportHostsToOpenSshConfig` -> `parseOpenSshConfig`, интеграционные тесты отзыва сессий/UTF-8 SFTP/rename и fail-closed прогон `{ TERMINVOX_REQUIRE_AUTH=1, TERMINVOX_DISABLE_HOST_LOCAL=1, TERMINVOX_TRUST_PROXY=1 }`.
- Выполнена сквозная визуальная E2E-проверка собранного UI через Playwright на `1440×900` и `390×844` с нулём ошибок консоли и переполнения.

---

## `v2.4.0` — Глубокое усиление безопасности, производительности и мобильной стабильности

- Неблокирующий KDF `deriveMasterKeyAsync()`, v2 X25519 KEM-привязка, строго коммутативный HLC CRDT, потоковый конечный автомат `TerminalSyntaxHighlighter`, хранение токенов в `auth-sessions.json` в виде `SHA-256`, межаккаунтная изоляция `broadcastEvent()`, DNS/CIDR/redirect SSRF-защита VoxAI, чанковый кольцевой буфер терминала, неблокирующий PTY-писатель в Rust и постоянная подпись Android APK/AAB.

---

## `v2.3.0` — Начальный кроссплатформенный релиз Command Center

- Единый стек Zero-Knowledge E2EE (`XChaCha20-Poly1305` + `Scrypt`), SSHv2 (`ProxyJump`, `TOFU/MitM`, Legacy KEX), двухпанельный SFTP `VoxTransfer`, туннели `-L`/`-R`/`-D SOCKS5`, `VoxPulse`, `VoxAI`, `Multiplayer`, `63` темы оформления и нативные сборки для 5 платформ + Web PWA.
