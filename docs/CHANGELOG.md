# История изменений Terminvox (Changelog)

Все заметные улучшения безопасности, архитектуры, CLI, нативного Rust-ядра и пользовательского интерфейса.

---

## `v2.11.0` — Modular Architecture, Recursive SFTP + Cancel, VoxPulse Fleet, Team Vaults E2EE & Update Checker

### Декомпозиция крупных модулей и исправления (Wave 1 & Wave A)
- **`HostsVaultView.tsx` (`1263` → `735` LOC):** выделены `components/hosts/HostQuickStrips.tsx` (`162` LOC: `RecentHostsStrip`, `ProbeSummaryBar`, `BatchHostActionsBar`) и `components/hosts/HostInventoryViews.tsx` (`548` LOC: `MobileHostCards`, `DesktopHostGrid`, `DesktopHostTable`) с сохранением всех `aria-label`, сортировок, RTT-бейджей и действий.
- **`DualPaneSftpView.tsx` (`1361` → `868` LOC):** инлайновый `renderPane` заменён мемоизированным `components/sftp/SftpPane.tsx` (`686` LOC) с локальными `dragDepthRef`/`uploadRef`, мемоизированными `breadcrumbs` и сводкой `summarizeSftpEntries`.
- **`TerminalWorkspace.tsx` (`1491` → `227` LOC):** выделены `components/terminal/TerminalPane.tsx` (`694` LOC: `TerminalPane`, `SplitLeafPane`), `components/terminal/useXtermInstance.ts` (`505` LOC: строго `[sessionId]`-зависимый lifecycle xterm.js с ref-обёртками колбэков, `WebglAddon`, live syntax/theme/font sync) и `components/terminal/useTerminalPaneTools.ts` (`206` LOC: `useCastRecorder`, `useVoxPulsePoller`, `useVoxAiSession`, `useSessionShare`).
- **`useTerminvoxStore.ts` (`2662` → `220` LOC):** переведён в чистый barrel/композитор с `store/storeTypes.ts`, `store/storeEvents.ts` и слайсами `store/slices/{authVaultSlice,vaultCrudSlice,sessionsTunnelsSlice,syncPreferencesSlice}.ts` при сохранении всех публичных экспортов.
- **Исправление `batchMoveHostsToGroup` (`vaultCrudSlice.ts`):** убран ошибочный вызов `cleanupDeletedHostsResources()`, из-за которого перемещение хостов в группу сбрасывало `hostProbes` и останавливало активные туннели; добавлен регрессионный тест в `storeSessions.test.ts`.
- **Декомпозиция `services/gateway/src/server.ts`, `apps/desktop/src-tauri/src/lib.rs`, `apps/cli/src/tvx.ts`, `CommandPalette.tsx` и `SnippetsMultiExecView.tsx`:**
  - Gateway (`1421` → `484` LOC): выделены `gatewayContext.ts`, `wsDispatcher.ts`, `routes/{authRoutes,sessionsTunnelsRoutes,sftpRoutes,vaultMiscRoutes}.ts`.
  - Rust (`1207` → `369` LOC): выделены `platform.rs`, `local_fs.rs`, `pty.rs`.
  - CLI (`1183` → `194` LOC): выделены `cliUtils.ts`, `commands/{authCommands,sftpCommands,tunnelCommands,opsCommands}.ts`.
  - Desktop UI: `palette/{paletteFuzzy,PaletteResultsList}.tsx`, `snippets/MultiExecPanel.tsx`; в `SettingsAuditPanel.tsx` сокращён placeholder поиска до `"Поиск в аудите..."` против усечения на мобильном экране `390×844`.

### Рекурсивный SFTP, отмена передач и VoxPulse Fleet (Wave B)
- **Рекурсивная передача каталогов SFTP (`sftpFolderTransfer.ts`, `sftpTransferRunner.ts`, `local_fs.rs`):** `Local ↔ Remote` и `Remote ↔ Remote` передача папок (с пропуском симлинков и защитой от копирования каталога в самого себя), загрузка папок через `webkitdirectory` в браузере, перетаскивание директорий и нативная Rust-команда `mkdir_local_fs` (`18` `cargo test`).
- **Отмена активных передач:** сквозной `AbortController` в `@terminvox/transport`, привязка `res.once("close")` на POST-маршрутах, реестр `activeTransfers` со scope-изоляцией и `POST /api/sftp/transfers/cancel`; в UI отображаются до 4 передач (активные первыми), счётчик `filesDone/totalFiles` и кнопка «Отменить».
- **VoxPulse Fleet (`VoxPulseFleetView.tsx`, `voxPulseFleetUtils.ts`, `POST /api/pulse/fleet`):** параллельный безагентный опрос до 25 хостов (concurrency 5) с `loadAvg` (`===LOAD===`), ленивой загрузкой дашборда, 3-позиционным переключателем `List / Grid / Fleet` на десктопе (`List / Пульс` на мобильном) и командой `CommandPalette`.

### Командные сейфы E2EE и проверка обновлений (Wave C)
- **Team Vaults E2EE (`core`, `transport`, `gateway`, `TeamVaultsPanel.tsx`, `teamVaultCrypto.ts`):** клиентские ключи `X25519` + `Ed25519`, обёртка ключа сейфа через `X25519 + HKDF-SHA256` (v2 KEM с привязкой `vaultId`), подпись конвертов `Ed25519` (`buildTeamEnvelopeDigest`), отпечаток `ED25519:<HEX>` (`computeTeamKeyFingerprint`), детерминированное CRDT-слияние `teamKeypair`, роли `owner`/`admin`/`editor`/`connect-only`, отказ `403` на push для `connect-only`, `409` при устаревшем `keyVersion`, принудительная ротация ключа при удалении участника и затирание ключей в RAM через `zeroizeBytes`.
- **Проверка обновлений через GitHub Releases (`updates/semver.ts`, `updateChecker.ts`, `GET /api/updates/latest`, `UpdateCheckerCard.tsx`):** семантическое сравнение версий, строгая фильтрация HTTPS URL (`github.com` / `objects.githubusercontent.com`), подбор артефакта под платформу (`darwin` проверен до `win`, исправлен баг `darwin.includes("win")`), честный режим `signedAutoUpdateSupported: false` (ручная загрузка с GitHub Releases, без неподписанной автоустановки) и команда в `CommandPalette`.

### Верификация `v2.11.0`
- `typecheck`: `0` ошибок (все 5 workspaces); `npm run build`: exit `0`.
- Автотесты: `@terminvox/core` (`28/28`), `@terminvox/transport` (`13/13`), `@terminvox/gateway` (`39/39`: `18` модульных + `21` интеграционных), `@terminvox/desktop` (`54/54`, 9 файлов), `@terminvox/cli` (`10/10`) — итого **144/144**.
- Rust: `cargo clippy --all-targets -- -D warnings` (`0` замечаний) и `cargo test` (**18/18**).
- `npm run unslop`: `0` находок в `69` файлах; `npm audit --omit=dev --audit-level=high`: `0 vulnerabilities`.
- Двухфазный `npm run test:e2e` (локальный + hardened Bastion, с обновлённым селектором `"Поиск в аудите..."`): exit `0`, **0 ошибок консоли/страницы/HTTP**.

---

## `v2.10.1` — Mobile Settings 2×2 Grid, SFTP 3-Stage Pipeline, PowerShell `|ps` & Gateway Hardening

### Исправления и укрепления (`@terminvox/core`, `@terminvox/transport`, `@terminvox/gateway`, `@terminvox/desktop`)
- **Журнал аудита и блокировки аккаунта (`SettingsAuditPanel.tsx`, `SettingsAccountModal.tsx`):** журнал аудита вынесен в `apps/desktop/src/components/settings/SettingsAuditPanel.tsx` (с защитой от non-finite timestamp и busy-локом `Обновить`); в `SettingsAccountModal.tsx` добавлены блокировки повторных действий `busy`, `revokingId` и `revokingOthers`.
- **Сниппеты, PowerShell-экранирование и декомпозиция (`template.ts`, `StarterPacksModal.tsx`, `SnippetsMultiExecView.tsx`):**
  - Фильтр `|ps` экранирует ASCII `'` и типографские одиночные кавычки PowerShell (`\u2018`, `\u2019`, `\u201a`, `\u201b`).
  - Добавлена переиспользуемая `renderSnippetPartial()` для подстановки пользовательских параметров с сохранением `{{host.*}}` (включая значения по умолчанию с `|`); модалка библиотеки шаблонов вынесена в `apps/desktop/src/components/snippets/StarterPacksModal.tsx`; добавлены re-entry блокировки `installingStarter` и `running` в `SnippetsMultiExecView.tsx`.
- **Мобильная модалка настроек и декомпозиция (`SettingsAccountModal.tsx`, `SettingsSecurityTab.tsx`, `app.css`, `SettingsAiTab.tsx`):**
  - Вкладочная панель на экранах `<= 768px` переведена на симметричную 2×2 сетку (`role="tablist"`, `min-height: 44px`, клавиатурная навигация `ArrowLeft`/`ArrowRight`/`Home`/`End`, `@media (hover: hover)` против залипания hover на тач-экранах); на десктопе — `.tvx-segmented-full`.
  - Вкладка безопасности вынесена в `apps/desktop/src/components/settings/SettingsSecurityTab.tsx` с исправлением токена `var(--tvx-surface-soft)` → `var(--tvx-subtle)`; укорочен placeholder API-ключа в `SettingsAiTab.tsx`.
  - В `scripts/e2e-playwright.mjs` стабилизирован выбор чекбокса после сортировки и добавлена регрессионная проверка 4/4 мобильных вкладок настроек.
- **Укрепление шлюза и транспорта (`sshManager.ts`, `sftpManager.ts`, `localShellManager.ts`, `tunnelManager.ts`, `authManager.ts`, `wsTransport.ts`):**
  - `sshManager.ts`: `sanitizeShellEnv` (лимит `128`, отбрасывание `CR`/`LF`/`NUL`), выравнивание `keepAliveSec` (`0..3600`), `sockStream.destroy()` при ошибке, `timer.unref()`, `try/catch` в `write`/`resize`.
  - `sftpManager.ts`: 3-ступенчатый `pipeline(upstream, limiter, ws)` в `writeRemoteStream` с уничтожением всех потоков по idle-таймауту, `unref()` таймеров и `assertValidLocalPath` в `listLocal`.
  - `localShellManager.ts`: изоляция устаревших `stdout`/`stderr` по ссылке `session` и безопасная запись `safeWrite`.
  - `tunnelManager.ts`: `try/catch` вокруг `client.forwardOut` (`-L`/`-D`) и записи SOCKS5, ограничение half-open сокетов `failSocks` (`finish` + `2s` guard), неблокирующий `stop()` с таймаутом `2s`.
  - `authManager.ts`: пропуск повреждённых записей в `users.json` и `auth-sessions.json` без потери валидных сессий.
  - `wsTransport.ts`: отложенное открытие WS при смене origin в `setBaseUrl()` до ответа `health()`, `unref()` таймеров переподключения/рукопожатия и срез `ArrayBuffer` без лишнего копирования в `sftpUploadBlob()`.

### Верификация `v2.10.1`
- `typecheck`: `0` ошибок (все 5 workspaces).
- Автотесты: `@terminvox/core` (`27/27`), `@terminvox/transport` (`12/12`), `@terminvox/gateway` (`36/36`), `@terminvox/desktop` (`47/47`, 7 файлов), `@terminvox/cli` (`10/10`) — итого **132/132**.
- Rust: `cargo clippy --all-targets -- -D warnings` (`0` замечаний) и `cargo test` (**17/17**).
- `npm run build`, `npm run unslop` (`0` находок в `47` файлах), `npm audit --omit=dev --audit-level=high` (`0 vulnerabilities`).
- Двухфазный `npm run test:e2e` (локальный + hardened Bastion, вкл. 4/4 мобильных вкладок настроек): **0 ошибок консоли/страницы/HTTP**.

---

## `v2.10.0` — Hardened Bastion UX, Modular Architecture, Observability, SetEnv & Live Visual Polish

### Новые возможности и UX (`@terminvox/core`, `@terminvox/desktop`, `@terminvox/cli`, Rust)
- **Starter DevOps Packs (`packages/core/src/snippets/starterPacks.ts`):** 4 встроенных пакета (14 `|sh`-экранированных шаблонов) и модальная «Библиотека шаблонов» в `SnippetsMultiExecView`, плюс кнопка **«В сниппеты»** для переноса команды MultiExec в форму сниппета с автофокусом.
- **OpenSSH `SetEnv` & Highlighter v2.1 (`sshConfig.ts`, `syntaxHighlighter.ts`):** импорт/безопасный экспорт `SetEnv` (многострочный, first-match-wins, валидация `SSH_ENV_KEY_RE`/ctrl/лимит 128); подсветка префиксов Docker Compose (`svc  | ...`) и расширенных статусов (`UNHEALTHY`, `DEGRADED`, `BACKOFF`, `SEGFAULT`, `DRIFTED`, `SYNCED` и др.) без мутации текста.
- **Хосты, терминал и SFTP:** безопасный экспорт хостов в CSV (`exportHostsToCsv`, UTF-8 BOM, без секретов), быстрый фокус поиска `/` (capture-phase, без ввода символа), переключение сплит-панелей `Alt+[` / `Alt+]`, автозапуск туннелей (`startAutoStartTunnels()`), инспекция целей симлинков (`readlink` в шлюзе и нативно в Rust `LocalFsEntry.symlink_target` + 17 `cargo test`), фильтр по типу объектов (`Все`/`Папки`/`Файлы`/`Ссылки`), сводный футер панелей SFTP, открытие по `Enter` и фикс зависимостей клавиатурного `useEffect` (`newFileTarget`, `chmodTarget`), сырой ANSI-экспорт (`.ansi`) рядом со stripped `.log`, закрытие вкладок средней кнопкой мыши и очистка `zoomedByTab`.
- **CommandPalette (`Ctrl+K`) и Settings Metrics:** добавлены быстрые команды (`snippets`, `tunnels`, `keychain`, `export-csv`, `export-ssh-config`, `gateway-metrics`, `syntax-toggle`), `scrollIntoView({ block: "nearest" })` и auth-gated живая панель метрик шлюза в `SettingsAccountModal`.
- **CLI `tvx`:** добавлены `tvx metrics [--json]`, `tvx sftp get`/`put` (стриминг до `512 MiB`), `tvx tunnel start <L|R|D>`, динамический `readCliVersion()`, вывод auth/bastion-режима и метрик в `tvx doctor`, `tvx probe --timeout <500..5000>` и формульно-безопасный `tvx import-ssh-config --csv`.
- **HostEditor (`SetEnv`), Keychain, Tunnels & Multiplayer (Sprint 15):** добавлен редактор переменных окружения `SetEnv` (`formatEnvVarsText`/`parseEnvVarsText`, валидация ключей/control-chars/лимит 128, превью `SetEnv: N`), исправлена подпись `KeepAlive (сек, 0–3600)` и явная очистка `password`/`envVarsText`/`importText` при закрытии модалки; в `KeychainSecurityView` добавлены busy-локи (`generatingKey`, `importingKey`, `copyingKeyId`), счётчик/предупреждение связей при удалении `Identity` (`identityUsageMap`) и кнопка `Скачать .pub` (строго публичный ключ); в `TunnelStudioView` добавлена очистка таймера копирования, `Enter`-создание в билдере и сводный индикатор активных туннелей/соединений/трафика; в `MultiplayerRoomView` выровнены `mapThemeToXterm`, живой `cursorBlink` и сброс хайлайтера на чанках `> 32 КБ`.
- **Исправления живого браузерного аудита:** устранена ошибка старта при `authRequired: true` (оффлайн E2EE-фолбэк `ENCRYPTED_LOCAL_VAULT_KEY`, `health()` до открытия WS), скрыт локальный шелл в Cloud Bastion (включая empty-state), удалена двойная стрелка `<select>` (`::picker-icon` + `background-image: none`), исправлено усечение `Terminvox` и верхний отступ на мобильном экране `390×844`.

### Архитектура, надёжность, наблюдаемость и эксплуатация (`@terminvox/gateway`, `@terminvox/desktop`, `scripts/`)
- **Сериализация и hardening стора/шлюза:** `SyncStore.enqueueOp()` устраняет TOCTOU-гонки при параллельных `pushEnvelope`/`appendAudit` (без unhandled rejections); `TunnelManager` (`unref()` таймеров `-R`/`-D`, `once("close", release)`), `AuthManager` (логирование non-`ENOENT`, откат сессии при сбое сохранения); единый источник версии `services/gateway/src/version.ts`; `useTerminvoxStore` — защита от двойного `unlockVault` и затирание прежнего ключа, `refreshTunnels`/`refreshAuditLogs` при merge-входе в `loginAccount`, остановка туннелей и очистка `hostProbes` в `deleteHost`/`batchDeleteHosts`, полная очистка auth/audit/tunnels при смене origin в `setSyncServerUrl`.
- **Декомпозиция монолитов:** `useTerminvoxStore.ts` → `store/{splitTree,sessionBuffer,vaultStorage}.ts`; `services/gateway/src/server.ts` → `{httpUtils,voxAi,hostProbe,staticServer,version}.ts` (`staticServer.ts` с проверкой `realpath` для fallback `index.html`, RFC `If-None-Match` `304` без `Content-Length`, `Vary: Accept-Encoding` до веток `304`/`HEAD`/gzip); `DualPaneSftpView.tsx` → `sftp/{sftpUtils,SftpActionModals}.tsx`; `SettingsAccountModal.tsx` → `settings/{SettingsThemesTab,SettingsAiTab}.tsx`; `HostsVaultView.tsx` → `hosts/{HostGroupModals,HostGroupSidebar}.tsx`; `TerminalWorkspace.tsx` → `terminal/TerminalTabBar.tsx`.
- **Наблюдаемость и smoke-тест:** `GET /api/metrics` (auth-gated), `X-Request-Id` валидация/эхо, `TERMINVOX_LOG_JSON=1`, Nginx `location = /api/sftp/upload-stream` (`512m` + `proxy_request_buffering off`), скрипт `npm run smoke:prod` (`scripts/smoke-prod.mjs`) и двухфазный `npm run test:e2e` (локальный + hardened Bastion).

### Верификация `v2.10.0`
- `typecheck`: `0` ошибок (все 5 workspaces).
- Автотесты: `@terminvox/core` (`25/25`), `@terminvox/transport` (`11/11`), `@terminvox/gateway` (`29/29`), `@terminvox/desktop` (`47/47`, 7 файлов), `@terminvox/cli` (`10/10`) — итого **122/122**.
- Rust: `cargo clippy --all-targets -- -D warnings` (`0` замечаний) и `cargo test` (**17/17**).
- `npm run build`, `npm run unslop` (`0` находок в `44` файлах), `npm audit --omit=dev --audit-level=high` (`0 vulnerabilities`).
- Двухфазный `npm run test:e2e` (локальный + hardened Bastion `authRequired=true, hostLocalDisabled=true`): **0 ошибок консоли/страницы/HTTP**.

---

## `v2.9.0` — Streaming SFTP, Join-Semilattice CRDT, Asciicast Replay, MultiExec Diff, WCAG AA & Hardened Bastion

### Безопасность, криптография и шлюз (`@terminvox/core`, `@terminvox/gateway`, Rust, Docker, CI/Mobile)
- **Криптография и валидация (`e2ee.ts`, `vault.ts`, `sshConfig.ts`):** добавлены `MAX_SCRYPT_N = 1 << 20`, безопасная проверка степени двойки `isValidScryptN`, constant-time `isAllZeroBytes`, защита от small-order X25519 ключей, синхронный pure-JS `computeOpenSshPubKeyFingerprint` (`@noble/hashes/sha256`) и `detectPrivateKeyAlgorithm` (`openssh-key-v1\0`); санитизация токенов при экспорте OpenSSH и усиленный `NO_CONTROL_RE` / `EnvVarsSchema`.
- **Канонический SSRF-щит и auth-by-default (`netSecurity.ts`, `server.ts`, `Dockerfile`, `docker-compose.yml`):** 8-сегментный разбор IPv6/IPv4 (IPv4-mapped, NAT64, `6to4`, Teredo, `fe80::/10`, `0.0.0.0/8`, `fd00:0ec2::254`, `*.localhost`), fail-closed DNS-пиннинг (`connectAddress`), `TERMINVOX_REQUIRE_AUTH=1` и `127.0.0.1:47821` по умолчанию в Docker, изоляция сбойных файлов и квоты в `SyncStore` (`MAX_VAULTS_PER_SCOPE = 64`, `MAX_ROOMS_PER_SCOPE = 16`), защита от спуфинга `X-Real-IP`, rate-limits на все критичные маршруты, `WS` client cap `256` и `ping`/`pong` heartbeat.
- **SSH/SFTP/LocalShell/Tunnel hardening:** исправлен `finish`→`close` в `ssh2` `WriteStream`, защита от self-overwrite в `Remote ↔ Remote`, атомарный `downloadLocal`, `20s` RPC-таймауты, нормализатор CRLF для разорванных чанков, эскалация завершения дочерних процессов, лимит `128` соединений на туннель, `atomicFs` `0o700`/`wx`/`sync()`.
- **Нативный Rust (`src-tauri/src/lib.rs`) и мобильная безопасность (`ci.yml`, `release.yml`):** `async spawn_blocking` PTY, `MAX_NATIVE_PTYS = 32`, `validate_session_id`, снятие блокировки mutex перед `kill`/`drop`, реальные Unix `uid`/`gid`, `sync_all()`, строгий CSP, устранены 4 замечания `cargo clippy --all-targets -- -D warnings`, добавлен `clippy` + `concurrency` + `timeout-minutes` в CI; на iOS `NSAllowsArbitraryLoads` заменён на `NSAllowsLocalNetworking`, на Android добавлен `network_security_config.xml` (без глобального `usesCleartextTraffic="true"`).

### Ядро, транспорт и CLI (`@terminvox/core`, `@terminvox/transport`, `@terminvox/cli`)
- **CRDT v2 (`crdt.ts`), парсер OpenSSH (`sshConfig.ts`), сниппеты (`template.ts`), наследование (`inheritance.ts`) и хайлайтер v2 (`syntaxHighlighter.ts`):** истинная полурешётка объединения для `customThemes`/`defaultThemeId`/`commandHistoryMeta` (`compactVaultSnapshot`), `Host *`/glob/`!negation`/`ForwardAgent`/`ServerAliveInterval`/`Local/Remote/DynamicForward`/`ProxyJump none`, фильтры `|ps`/`|json`/`|url`, приоритет `identityId` над группой, `atLineStart` и локализованный `ls -la` (RU/CJK/`--full-time`).
- **Транспорт и CLI:** `WsBridgeTransport` heartbeat `25s`/`55s`, автопереподключение при `setAuthToken`, буфер ввода во время `OPEN && !wsAuthenticated`, `sftpDownloadBlob`/`sftpUploadBlob` (`<= 512 MiB`); в `tvx` исправлена перезапись/приватность `keygen --out`, добавлены `tvx exec`, `tvx ssh-copy-id` и `tvx sftp <ls|cat|mkdir|rm|chmod>`.

### Интерфейс, доступность и продуктивность (`@terminvox/desktop`)
- **Терминал и SFTP:** неразрушающий CSS-зум (`SplitTreeRenderer`), ленивый плеер `CastReplayModal` (Asciicast v2), встроенный пикер сниппетов (`Ctrl+Shift+S`), физические `e.code` клавиши (RU-раскладка), Smart Auto-Reconnect, Broadcast Safety Bar, защита опасной вставки через `term.paste()`, потоковый SFTP `<= 512 MiB`, закладки путей, «В терминал», Remote→Local D&D, определение бинарных файлов и сохранение CRLF/LF в `CodeMirror 6`.
- **Все 9 вьюшек и WCAG AA:** вложенные группы хостов (`parentId`), живое предпросмотр Effective Config, атомарные batch-операции, `ssh -J`, явный lifecycle туннелей с проверкой конфликтов, MultiExec per-host `{{host.*}}` + PROD-подтверждение + `stdout`/`stderr` + **unified Diff**, импорт облаков (Tailscale, Hetzner, DigitalOcean, AWS EC2), hardened CSV с UTF-8 BOM, Plain JSON confirm, dry-run предпросмотр восстановления бэкапа, prefix-режимы `CommandPalette` (`>`, `#`, `@`), 16-парная матрица WCAG AA на всех `63` темах (`--tvx-on-danger: #ffffff`).

### Верификация `v2.9.0`
- `typecheck`: `0` ошибок (все 5 workspaces).
- Автотесты: `@terminvox/core` (`23/23`), `@terminvox/transport` (`10/10`), `@terminvox/gateway` (`18/18`), `@terminvox/desktop` (`33/33`, 6 файлов), `@terminvox/cli` (`8/8`) — итого **92/92**.
- Rust: `cargo clippy --all-targets -- -D warnings` (`0` замечаний) и `cargo test` (**16/16**).
- `npm run build`, `npm run unslop` (`0` находок в `34` файлах), `npm audit --omit=dev --audit-level=high` (`0 vulnerabilities`).
- Расширенный `npm run test:e2e` (`1440×900` и `390×844` на всех 6 разделах, валидация хостов/портов, пароль, вложенные группы, batch move, `>шелл` в палитре, конфликт туннелей, Keychain error, MultiExec param modal, Plain JSON confirm, E2EE `.tvx.json` экспорт): **0 ошибок консоли/страницы**, чистый stderr шлюза.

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
