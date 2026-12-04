# История изменений Terminvox (Changelog)

Все заметные улучшения безопасности, архитектуры, CLI, нативного Rust-ядра и пользовательского интерфейса.

---

## `v2.8.1` — Cloud-Bastion SSH SSRF Guard, Pure Diff/CSV Tests & Expanded E2E Coverage

- **SSH SSRF-защита бастионного шлюза (`server.ts`):** добавлена проверка `assertAllowedSshTarget()` + `isCloudMetadataOrUnspecifiedIp()` (DNS-резолв + проверка крайнего внешнего хопа `jumpHost` и прокси на loopback/metadata-адреса `127.0.0.0/8`, `169.254.0.0/16`, `0.0.0.0`, `::1`, `fe80:*`, `metadata.google.internal`) во всех 4 SSH-эндпоинтах (`/api/sessions/ssh`, `/api/tunnels/start`, `/api/keys/copy-id`, `/api/multiexec`).
- **Модульные тесты & E2E (`textHelpers.ts`, `diffAndCsv.test.ts`, `integration.test.ts`, `e2e-playwright.mjs`):** вынесены и покрыты юнит-тестами чистые функции LCS diff (`buildDiffSummary`) и CSV-санитизации (`csvSafeCell`), добавлены интеграционные проверки 403 SSRF для 2-хопных JumpHost и расширен сценарий `npm run test:e2e` (выбор хостов/панель батч-действий, inline-переименование вкладки, поиск/фильтры журнала аудита).

---

## `v2.8.0` — Multi-Hop JumpHost MitM Verification, Real-Time WS Sync, Audit Viewer, SFTP LCS Diff & Batch Hosts

### Безопасность, криптография и Backend (`@terminvox/transport`, `@terminvox/gateway`, `@terminvox/desktop`, Rust, CLI)
- **Рекурсивная защита JumpHost (`types.ts`, `useTerminvoxStore.ts`):** добавлен рекурсивный тип `SshJumpHostConfig` и единый хелпер `buildSshHostConnectPayload()` (глубина до `3` переходов, пропуск `deleted`-бастионов, защита от циклов и обязательная сверка `expectedFingerprintSha256` / `trustOnFirstUse: false` для сохранённых `knownHosts` на каждом хопе); переиспользуется в `openHostSession`, `toggleTunnel`, `SnippetsMultiExecView` и `KeychainSecurityView`.
- **Реалтайм-синхронизация и защита от цикла реконнектов (`wsTransport.ts`, `useTerminvoxStore.ts`):** обработка `sync-update` по WS (`scheduleAutoSync(250)`), сброс `gatewayOnline: false` на `ws-status: "disconnected"`, эмиссия `auth-error` с подавлением повторного переподключения на `4001`/`4008` до вызова `setAuthToken` и очистка устаревшего токена/сессии в сторе.
- **Шлюз (`server.ts`) и Rust (`lib.rs`):** сохранение `Vary: Origin, Accept-Encoding` на сжатой статике, rate-limit `60/min` на `POST /api/audit`, мгновенная очистка `syncStore.removeRoomsForSession(id)` и подписчиков `roomSubscribers` при `DELETE /api/sessions/:id`, серверное логирование `sftp.delete`, `tunnel.start`, `key.copy_id`, `multiexec.run` в аудит, а также ограниченное чтение `read_local_ssh_config_bounded` (обычный файл `<= 2 MiB`) в Rust.
- **CLI (`tvx.ts`):** ленивое чтение `TERMINVOX_GATEWAY_URL` (локальные команды `--help`/`--version`/`themes`/`parse` больше не падают при невалидной переменной окружения), новая команда `tvx revoke <sessionId>` и фильтры `--limit` / `--action` в `tvx audit`.

### Интерфейс и продуктивность (`@terminvox/desktop`)
- **Терминал и палитра (`useTerminvoxStore.ts`, `TerminalWorkspace.tsx`, `TerminalPaneToolbar.tsx`):** исправлен запуск локального профиля (`pwsh`, `cmd`, `wsl`, `bash`, `zsh`) через быстрый вход ⌘K, добавлены переименование вкладок по двойному клику (`renameTab`), пункт «Дублировать сессию» (`duplicateSession`) и индикатор фоновой активности `UPD` (`unreadTabIds`).
- **Журнал аудита (`SettingsAccountModal.tsx`):** полноценный прокручиваемый список событий аудита с поиском, фильтрацией по категориям (`Все`, `Auth`, `SSH`, `SFTP`, `Туннели`), отображением `actorEmail` и экспортом `.csv` (с экранированием формул) / `.json`.
- **SFTP и редактор кода (`DualPaneSftpView.tsx`, `RemoteFileEditorModal.tsx`):** кнопка `+ Файл` на удалённой панели SFTP, настоящий LCS unified diff и переключатель `Перенос строк` через CodeMirror `Compartment`.
- **Хосты (`HostsVaultView.tsx`):** отображение цепочек маршрутизации `bastion ⟶ host` на карточках/строках и панель массовых действий (`Открыть в сплитах`, `Проверить TCP`, `В группу`, `Удалить`, `Снять выбор`).

---

## `v2.7.0` — Bundle Lazy-Splitting, Store & Gateway Reliability, UX/A11y Polish & E2E Suite

### Производительность, сборка и Backend (`@terminvox/desktop`, `@terminvox/gateway`, `@terminvox/core`)
- **Оптимизация бандла (`vite.config.ts`, `App.tsx`, `RemoteFileEditorModal.tsx`):** вынос `@xterm/xterm/css/xterm.css` в ленивые компоненты терминала/мультиплеера, пропуск `.css` в `manualChunks`, разделение `react_vendor` и `crypto_core`, условный рендер и `React.lazy` для модальных окон (`AuthOnboardingFlow`, `CommandPalette`, `HostEditorModal`, `KeyboardShortcutsModal`, `VaultGate`), динамический `import()` языковых парсеров CodeMirror (`json`, `yaml`, `javascript`) — стартовый чанк `index` сокращён с `~360 кБ` до `~108 кБ` без предварительной загрузки `xterm`/`codemirror` на экране входа.
- **Шлюз (`@terminvox/gateway`):** рассылка `broadcastEvent()` за `O(1)` по карте `clientsByScope`, чтение статики через одиночный `stat` + асинхронный `gzip` (с пропуском тела на `HEAD`), ограничение `MAX_SYNC_LOGS_PER_VAULT = 20` в компактном JSON (`atomicFs.ts` + `syncStore.ts`), корректная очистка `latestGeneration` в `sshManager.ts` при завершении подключений, `60s` idle-таймаут потока `writeBufferToStream` и разрешение `isDirectory` симлинков через ограниченный `sftp.stat` (при безопасном удалении через `lstat`), `404` для несуществующих `sessionId` в `/api/sftp/*`, `/api/pulse/*`, `/api/multiplayer/rooms`, передача `multiplayer-error` при отсутствии комнаты, полный loopback-чек в `probeSingleHost` (включая `127.0.0.2` и `::ffff:127.0.0.1`) и `terminalTail` + нормализация URL + проброс HTTP-ошибок в `resolveVoxAi`.
- **Хайлайтер и парсер (`@terminvox/core`):** быстрая проверка `hasColonAfterWhitespace` без лишних аллокаций, блочное копирование CSI/OSC при разорванных ESC-цепочках (`escInString`) и поддержка `ssh://` URL в `parseQuickConnect`.

### Стор, рендеринг терминала, UX, A11y и CLI (`@terminvox/desktop`, `@terminvox/cli`)
- **Надёжность стора (`useTerminvoxStore.ts`):** курсорная очистка кольцевого буфера терминалов `headIdx`, референциальная стабильность `setActivePane`, очистка вытесненных сессий и обновление `broadcastSessionIds` в `placeSessionInWorkspace`, отмена зависшей «призрачной» сессии при закрытии вкладки до ответа backend, автозапуск `startupSnippetId`, автовосстановление при `ws-status: connected` и событии `online`, корректный выход из `leaveMultiplayerRoom` (`locked`/`onboarding`), CRDT re-merge перед `syncNow` и точное сохранение `split-h`/`split-v` в `saveWorkspacePreset`.
- **Производительность и UX вьюшек:** `rAF`-батчинг данных xterm + обход хайлайтера на чанках `> 32 КБ`, лимиты `.cast`-записи (`25 МБ` / `100k` событий), дедупликация `resizeTerminal`, последовательный цикл `VoxPulse` с защитой от размонтирования, безопасная вставка через `DangerousPasteDialog` в `TouchTerminalBar`, фокус-ловушки/ARIA-роли (`combobox`, `tablist`, `dialog`, `alert`), подтверждение несохранённых правок в `RemoteFileEditorModal`, кросс-девайсное восстановление зашифрованного `.tvx.json` по встроенной соли, сортировка и подтверждения в `HostsVaultView`, `SnippetsMultiExecView`, `KeychainSecurityView`, `DualPaneSftpView`, `TunnelStudioView`, и мобильные сенсорные цели `>= 40px` (`44px` в `.tvx-touchbar`).
- **CLI (`@terminvox/cli`):** маскирование ввода пароля в TTY raw-mode без эха, парсинг IPv6-целей `[addr]:port` и `addr` в `tvx probe`, и запись ключа перед `--json` с валидацией аргумента в `keygen --out`.

### Автотесты и сквозная проверка (`E2E`)
- Расширены наборы Vitest (`storeSessions.test.ts`, `backupAndSnippets.test.ts`, `themeAndStore.test.ts`), `integration.test.ts` (VoxAI, SFTP symlink/404, Multiplayer error/share, `127.0.0.2`/`::ffff:127.0.0.1`), `core.test.ts`, `tvx.test.mjs` и Rust `cargo test` (`14` тестов).
- Добавлен воспроизводимый сценарий **`npm run test:e2e`** (`scripts/e2e-playwright.mjs`), проверяющий в реальном браузере (`1440×900` и `390×844`) онбординг, Lock/Unlock, импорт OpenSSH/закрепление/сортировку, палитру `Ctrl+K`, локальный шелл + сплит + защиту опасной вставки, SFTP, переключение темы, экспорт `.tvx.json` и отсутствие горизонтального переполнения на мобильном экране с `0` ошибок консоли.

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
