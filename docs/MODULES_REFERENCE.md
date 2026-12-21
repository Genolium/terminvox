# Справочник модулей Terminvox (`v2.11.0`)

Документ описывает архитектуру, публичные интерфейсы, инварианты конкурентности и проверки каждого рабочего пространства (workspace) монорепозитория Terminvox.

---

## Карта модулей

| Модуль | Путь | Назначение | Стек / Рантайм |
|---|---|---|---|
| **@terminvox/core** | `packages/core/` | Zero-Knowledge криптография, схемы данных Zod, наследование, HLC CRDT, 63 темы, импортёры | Browser, Node.js 22+, WebView |
| **@terminvox/transport** | `packages/transport/` | Контракты `TerminvoxBackend`, HTTP/WebSocket-мост, обнаружение Tauri / Self-Hosted origin | Browser, Node.js 22+ |
| **@terminvox/gateway** | `services/gateway/` | Сервер авторизации, E2EE-синк, SSHv2/SFTP/Tunnels/LocalShell, хостинг статики SPA | Node.js 22+ (`ssh2`, `ws`) |
| **@terminvox/cli** | `apps/cli/` | Консольная утилита `tvx` для автоматизации, генерации ключей и аудита | Node.js 22+ CLI |
| **@terminvox/desktop** | `apps/desktop/` | Кроссплатформенный UI (Desktop, Mobile, Web PWA) + единая генерация иконок | React 19, Vite, Glisse, xterm.js, CodeMirror 6 |
| **terminvox (Rust)** | `apps/desktop/src-tauri/` | Нативная оболочка Tauri v2 (macOS, Windows, Linux, Android, iOS) + системный ConPTY/PTY | Rust 2021, Tauri v2, `portable-pty` |

---

## 1. `@terminvox/core` (`packages/core/`)

### Экспортируемые подсистемы (`src/index.ts`)
- **`crypto/e2ee.ts`**:
  - `deriveMasterKey()` и неблокирующий `deriveMasterKeyAsync()` — KDF `Scrypt` (в браузере/рантайме с принудительной очисткой парольного буфера в `finally`).
  - `encryptPayload(key, plaintext, aad)` / `decryptPayload(key, blob, aad, schema?)` — `XChaCha20-Poly1305` (24-байтный случайный nonce, привязка контекста `AAD`, затирание буферов через `zeroizeBytes`).
  - `generateTeamKeypair()`, `wrapVaultKeyForMember()` (v2 KEM с привязкой `ephemeralPub || recipientPub`), `unwrapVaultKeyForMember()`, `buildTeamEnvelopeDigest()`, `computeTeamKeyFingerprint()` (`ED25519:<HEX>`), `signEnvelopeDigest()`, `verifyEnvelopeDigest()` — командный обмен ключами через `X25519 + HKDF-SHA256` и подписи `Ed25519`.
  - `computeOpenSshPubKeyFingerprint()` и `detectPrivateKeyAlgorithm()` — синхронный pure-JS расчёт `SHA256:` отпечатка OpenSSH (`@noble/hashes/sha256`, работает по HTTP/HTTPS/Tauri) и определение алгоритма по PEM / `openssh-key-v1\0`.
  - `randomUuid()` — безопасный генератор UUID v4: использует `crypto.randomUUID()` или `randomBytes(16)` (`crypto.getRandomValues`) на незащищённых `http://<IP>` адресах.
- **`models/vault.ts`**:
  - Zod v4 схемы всех сущностей (`VaultSchema`, `HostConfigSchema`, `HostGroupSchema`, `IdentityRecordSchema`, `SshKeyRecordSchema`, `KnownHostRecordSchema`, `PortForwardRuleSchema`, `SnippetRecordSchema`, `WorkspacePresetSchema`, `TerminalThemeSchema`, `VaultSnapshotSchema`) с лимитами массивов/строк и проверкой управляющих символов.
  - `parseSafeJson(raw, schema?, maxBytes?)` — JSON-парсер с reviver-фильтром ключей `__proto__`, `constructor`, `prototype`.
- **`vault/inheritance.ts`**:
  - `resolveEffectiveHostConfig()` — каскадное разрешение настроек от корневой группы к дочерней и к хосту/идентификатору/ключу с защитой от циклов (`jumpHostId === host.id`), изоляцией по `vaultId` и пропуском удалённых (`deleted: true`) записей.
- **`sync/crdt.ts`**:
  - `parseHlc()`, `compareHlc()`, `tickHlc()`, `clampRemoteHlc()`, `pruneTombstones()` — Hybrid Logical Clock с ограничением дрейфа часов в будущее (`MAX_FUTURE_DRIFT_MS = 5 мин`), санитизацией `nodeId` и очисткой устаревших tombstones.
  - `mergeVaultSnapshots()` и `compactVaultSnapshot()` — истинная полурешётка объединения (join-semilattice: коммутативность, ассоциативность, идемпотентность) для записей, `customThemes`, `defaultThemeId`, `teamKeypair`/`teamKeypairHlc` и `commandHistoryMeta` / `commandHistory` (Top-K 300), с симметричным клампингом `nowMs`.
- **`updates/semver.ts`**:
  - `parseSemver()`, `compareSemver()`, `isNewerVersion()` и `pickPlatformReleaseAsset()` (`darwin` проверяется до `win`) для проверки обновлений через GitHub Releases.
- **`terminal/syntaxHighlighter.ts`**:
  - `TerminalSyntaxHighlighter` и `highlightTerminalLine()` — потоковый конечный автомат `O(N)` VT/ANSI-парсер (`GROUND`, `ESC`, `CSI`, `OSC`, `DCS_STR`), темозависимая 16-цветная подсветка промптов, команд, `ls -la`, префиксов Docker Compose (`svc  | ...`), логов, `diff`, JSON, Kubernetes/DevOps-статусов (`CrashLoopBackOff`, `OOMKilled`, `Evicted`, `ContainerCreating`, `Completed`, `UNHEALTHY`, `DEGRADED`, `BACKOFF`, `SEGFAULT`, `DRIFTED`, `SYNCED` и др.), контекстно-защищённых HTTP-кодов (`HTTP/1.x 200`, `status=502`), YAML `key: value`, systemd и docker без искажения alt-screen и исходного текста.
- **`themes/terminvoxThemes.ts`**:
  - `TERMINVOX_THEMES` (63 встроенные темы) и `TERMINVOX_THEMES_MAP` для поиска по ID за `O(1)`, плюс парсер `.itermcolors` XML (`parseItermColorsXml`, лимит 512 КБ).
- **`importers/sshConfig.ts`**, **`snippets/template.ts`** и **`snippets/starterPacks.ts`**:
  - Парсинг `~/.ssh/config` (implicit `Host *`, glob/`!negation`, `ForwardAgent`, `ServerAliveInterval`, `SetEnv` с валидацией `SSH_ENV_KEY_RE`/ctrl/лимит 128 и безопасным quoted-экспортом, `LocalForward`/`RemoteForward`/`DynamicForward`, `ProxyJump none`, `%h`/`%%`), PuTTY `.reg`, quick-connect строк с IPv6 и строгой проверкой портов, чистый экспорт `exportHostsToOpenSshConfig()` (без паролей/ключей), рендерер шаблонов `renderSnippet()` / `renderSnippetPartial()` с фильтрами `|sh`, `|ps` (вкл. типографские кавычки `\u2018..\u201b`), `|json`, `|url`, `{{var=default|filter}}` и `{{host.env}}`/`{{host.tags}}`, а также 4 встроенных DevOps-пакета (14 `|sh`-шаблонов) с идемпотентным `buildStarterSnippets()`.

---

## 2. `@terminvox/transport` (`packages/transport/`)

- **`types.ts`**: единый контракт `TerminvoxBackend` (авторизация, аудит, SSH, LocalShell, SFTP, туннели, ключи, MultiExec, VoxPulse, E2EE Vault/Sync, Multiplayer, VoxAI).
- **`wsTransport.ts`**: `WsBridgeTransport`:
  - Авторизация сокета через первый WS-фрейм `{"type":"auth","token"}` (без токена в query-параметрах).
  - Кольцевой буфер ожидания `pendingMessages` (`<= 256` сообщений), таймауты HTTP (`25s`).
  - `normalizeGatewayUrl()` для автоматической нормализации адресов без схемы (`host:port` → `http://host:port`).
  - Защита от `Mixed Content SecurityError`: превентивно отклоняет не-localhost `http://` / `ws://` запросы со страницы `https://` с кодом `MIXED_CONTENT` (при этом среда Tauri `isTauriRuntime()` освобождена от блокировки), оборачивает `new WebSocket(...)` в `try/catch` и восстанавливает WS-поток при успешном `health()`.
  - Устойчивый к прокси-ошибкам HTTP-клиент: HTML-ответы `502`/`504` преобразуются в структурированную ошибку со `status`, а не падают с `SyntaxError`.
- **`tauriTransport.ts`**:
  - Определение среды Tauri v2 (`__TAURI_INTERNALS__`) или self-hosted Web origin (`resolveDefaultGatewayUrl`), защищённое чтение `localStorage`.

---

## 3. `@terminvox/gateway` (`services/gateway/`)

- **`atomicFs.ts`**: сериализованная по пути очередь `writeQueues` + временный файл + `fs.rename` с правами `0o600`.
- **`authManager.ts`**:
  - Асинхронный `scrypt` с 16-байтной солью на пользователя и `timingSafeEqual`.
  - Множество `pendingRegistrations` блокирует TOCTOU-гонку при параллельной регистрации одинакового email.
  - Валидация записей в `init()` пропускает повреждённые объекты в `users.json` и `auth-sessions.json` без потери валидных аккаунтов/сессий.
  - Rate limiter по IP/email (`10` попыток / `60s` → `429`) с автоматической очисткой старых бакетов (`MAX_RATE_BUCKETS = 10_000`) и TTL сессий `30` дней.
- **`syncStore.ts`**: партиционированное хранение зашифрованных сейфов по `userId`/`"local"`, журналов конвертов (`<= 500` на сейф, AAD `v2`), аудита (`<= 200` на пользователя) с сериализацией `enqueueOp()` против TOCTOU-гонок, эфемерных комнат Multiplayer (`MAX_ROOM_AGE_MS = 24ч`, криптослучайные `vox_<hex>`, каскадная очистка при выходе SSH-сессии).
- **`sshManager.ts`**: SSHv2 (`ssh2`), JumpHost-цепочка (глубина `<= 3` с сохранением fingerprint verification), TOFU / MitM проверка отпечатков `SHA256`, потоковое декодирование `StringDecoder("utf8")`, идемпотентный cleanup по `stream.close` + `client.close`, ограничение размеров `PTY` (`1..500 × 1..200`) и строгий whitelist публичных ключей OpenSSH для `ssh-copy-id`.
- **`netSecurity.ts`**: канонический 8-сегментный разбор IPv6/IPv4 (`expandIpv6`) против SSRF/DNS-rebinding (включая NAT64, `6to4`, Teredo, IPv4-mapped и cloud metadata) с fail-closed DNS-пиннингом.
- **`sftpManager.ts` и `sftpFolderTransfer.ts`**: SFTP-клиент с кэшем по сессии, RPC-таймаутами `20s`, 3-ступенчатым потоковым `pipeline(upstream, limiter, ws)` (`<= 512 MiB`) с очисткой всех потоков по idle-таймауту, рекурсивной передачей каталогов (`Local ↔ Remote`, `Remote ↔ Remote`, пропуск симлинков, защита от самовложения), отменой активных передач (`activeTransfers`, `TransferCancelledError` HTTP `499`, `POST /api/sftp/transfers/cancel`), валидацией путей (`assertValidRemotePath`, `assertValidLocalPath` в `listLocal`), поддержкой `readRemoteFile(..., "base64" | "utf8")`, проверкой `realpath` от self-overwrite при `Remote ↔ Remote`, защитой `lstat` и глубиной рекурсивного удаления `<= 64`, криптослучайным `/tmp/.tvx-<hex>` (`0o600`) для `sudo -n tee` и атомарным `downloadLocal`.
- **`tunnelManager.ts`**: проброс `-L`, `-R` и RFC 1928 `-D SOCKS5`, сериализация `startingRules` по `rule.id`, трекинг активных сокетов и `try/catch` вокруг `forwardOut`/SOCKS5, закрытие half-open сокетов `failSocks`, таймаут SOCKS5-рукопожатия `10s` и ограниченный по времени `stop()` (`2s`).
- **`localShellManager.ts`**: `ALLOWED_SHELLS`, буферизация строки Windows (`<= 65_536` символов), `proc.stdin.on("error")` против `EPIPE`, изоляция обработчиков `error`/`close` при переоткрытии `sessionId`, запрет в облачном режиме (`TERMINVOX_DISABLE_HOST_LOCAL=1`).
- **`httpUtils.ts`, `voxAi.ts`, `hostProbe.ts`, `staticServer.ts`, `version.ts`**: выделенные модули HTTP-утилит (`HttpError`, `readBoundedText`, `assertValidEndpointUrl`), провайдеров VoxAI (`Ollama`/`Gemini`/`OpenAI` + офлайн-фолбэк), безопасного зондирования/SSRF-пиннинга SSH-целей (`stripClientConnectAddress`, `assertAllowedSshTarget`, `probeSingleHost`), SPA-хостинга статики (`MIME_TYPES`, `resolveDefaultStaticDir`, RFC `matchesIfNoneMatch`, `realpath`-защита fallback `index.html`, `Vary: Accept-Encoding` до `304`/`HEAD`/gzip) и единого чтения `APP_VERSION` из корневого `package.json`.
- **`teamStore.ts`, `updateChecker.ts`, `gatewayContext.ts`, `wsDispatcher.ts`, `routes/*`**:
  - `teamStore.ts` + `routes/teamRoutes.ts`: хранение публичных ключей `X25519`/`Ed25519` и зашифрованных конвертов командных сейфов (`team-vaults.json`, атомарная запись `0o600`), RBAC (`owner`/`admin`/`editor`/`connect-only`), серверная проверка подписей `Ed25519`, защита от устаревшего `keyVersion` (`409`) и ротация ключа при удалении участника.
  - `updateChecker.ts`: `checkLatestGithubRelease()` с кэшем 15 мин, фильтрацией HTTPS URL (`github.com` / `objects.githubusercontent.com`), `TERMINVOX_UPDATE_REPO` и честным флагом `signedAutoUpdateSupported: false`.
  - `server.ts` (`484` LOC), `gatewayContext.ts`, `wsDispatcher.ts`, `routes/{authRoutes,sessionsTunnelsRoutes,sftpRoutes,vaultMiscRoutes,teamRoutes}.ts`: маршрутизатор REST/WS (`OPTIONS 204`, `HEAD` статики без тела, `GET /api/metrics`, `GET /api/updates/latest`, `POST /api/hosts/probe`, `POST /api/pulse/fleet`, `24 MiB` JSON-лимит для `/api/sftp/write`), `X-Request-Id` и `TERMINVOX_LOG_JSON=1`, RBAC для сессий (`sessionOwners`) и туннелей (`tunnelOwners`), `Cache-Control: no-store` на API и строгий `CSP`/`CORS`/security headers, graceful shutdown по `SIGINT`/`SIGTERM`.

---

## 4. `@terminvox/cli` (`apps/cli/src/`)

- Модульная структура: `tvx.ts` (`194` LOC) + `cliUtils.ts` + `commands/{authCommands,sftpCommands,tunnelCommands,opsCommands}.ts`.

- Запись токена сессии `~/.terminvox/cli-token` с правами `0o600` (и `chmod 0o600` на POSIX), динамическое чтение версии `readCliVersion()` из корневого `package.json`, поддержка флагов `--json` и `--version`, безопасное форматирование дат в `audit` и формульно-безопасный CSV (`csvEscapeCell`).
- Валидация алгоритмов генерации ключей (`ed25519 | rsa | ecdsa`).
- **Команды:** `health`, `metrics`, `doctor` (с отчётом auth/bastion и метрик), `register`, `login`, `whoami`, `logout`, `logout-all`, `revoke`, `audit`, `probe` (`--timeout <500..5000>`, `--strict`, `--from-ssh-config`), `exec`, `ssh-copy-id`, `sftp <ls|cat|get|put|mkdir|rm|chmod>`, `tunnels`, `tunnel <start|stop>`, `themes`, `ai` (`-- --json`), `keygen` (`--force`, `--show-private`), `import-ssh-config` (`--csv`, `--json`), `parse`.

---

## 5. `@terminvox/desktop` (`apps/desktop/src/`)

- **`store/useTerminvoxStore.ts`** (публичный barrel и композитор) + **`store/{storeTypes,storeEvents,splitTree,sessionBuffer,vaultStorage}.ts`** и слайсы **`store/slices/{authVaultSlice,vaultCrudSlice,sessionsTunnelsSlice,syncPreferencesSlice}.ts`**: центральный Zustand-стор с жизненным циклом `booting -> onboarding | locked -> ready`, общим билдером многошаговых JumpHost-цепочек `buildSshHostConnectPayload()`, оффлайн/локальным E2EE-фолбэком `ENCRYPTED_LOCAL_VAULT_KEY`, коалесцингом `unlockVault`, очисткой туннелей/`hostProbes` при удалении хостов (при этом `batchMoveHostsToGroup` сохраняет пробы и активные туннели), сбросом cross-origin auth-состояния при смене `syncServerUrl`, `startAutoStartTunnels()`, монотонным счётчиком изменений `localChangeSeq` / `lastSyncedChangeSeq`, облачной синхронизацией `v2` AAD, затиранием секретов в RAM, сериализованной очередью `persistQueue`, курсорным кольцевым буфером (`headIdx`, `getSessionBufferLength`, `notifySessionListeners`) и автоблокировкой.
- **Интерфейс**: `React.lazy` разделение модулей, `WorkspaceErrorBoundary`, `KeyboardShortcutsModal.tsx` (`Alt+[` / `Alt+]`), `CommandPalette.tsx` + `components/palette/{paletteFuzzy,PaletteResultsList}.tsx` (быстрые команды CSV/SSH export, VoxPulse Fleet, Team Vaults, Check Updates, разделы, метрики шлюза, `scrollIntoView`), `TouchTerminalBar.tsx`, `themeEngine.ts` (WCAG AA на `63` темах), `TerminalWorkspace.tsx` + `components/terminal/{TerminalTabBar,TerminalPane,useXtermInstance,useTerminalPaneTools,TerminalPaneToolbar,TerminalOverlays,SplitTreeRenderer,CastReplayModal,xtermHelpers,CommandSuggestionContainer,CommandSuggestionPopover}.ts(x)` (средний клик, `BroadcastSafetyBar`, `.ansi`/`.log` экспорт, изолированный lifecycle xterm.js), `HostsVaultView.tsx` + `components/hosts/{HostGroupModals,HostGroupSidebar,HostQuickStrips,HostInventoryViews,VoxPulseFleetView,voxPulseFleetUtils}.ts(x)` (переключатель `List / Grid / Fleet`, экспорт CSV, быстрый фокус `/`, цепочки JumpHost `⟶`, массовые действия), `HostEditorModal.tsx` (`SetEnv` редактор, `KeepAlive 0–3600`, очистка чувствительных полей при закрытии), `DualPaneSftpView.tsx` + `components/sftp/{sftpUtils,sftpTransferRunner,SftpActionModals,RemoteFileEditorModal,SftpPane}.ts(x)` (рекурсивный перенос папок, `AbortController`-отмена, `Enter`-открытие, `SftpKindFilter`, `summarizeSftpEntries`, мемоизированные панели с локальным D&D), `SnippetsMultiExecView.tsx` + `components/snippets/{StarterPacksModal,MultiExecPanel}.tsx` (Библиотека шаблонов, «В сниппеты», re-entry блокировки), `TunnelStudioView.tsx` (сводка активных туннелей/трафика, `Enter` в билдере), `KeychainSecurityView.tsx` + `components/keychain/{TeamVaultsPanel,teamVaultCrypto}.ts(x)` (переключатель `SSH-ключи / Командные сейфы E2EE`, `useCallback` feedback, busy-локи, `identityUsageMap`, `Скачать .pub`), `MultiplayerRoomView.tsx` (`mapThemeToXterm`, `cursorBlink`, сброс хайлайтера `> 32 КБ`) и `SettingsAccountModal.tsx` + `components/settings/{UpdateCheckerCard,SettingsAuditPanel,SettingsSecurityTab,SettingsThemesTab,SettingsAiTab}.tsx`.
- **Скрипты проверки (`scripts/`)**: `e2e-playwright.mjs` (двухфазный E2E: локальный + hardened Bastion), `smoke-prod.mjs` (`npm run smoke:prod` — проверка `/`, CSP/HSTS, `/api/health` + `X-Request-Id`, `/api/metrics` auth-gate и WS-отклонения `4001`/`4008`).
- **Утилиты (`apps/desktop/src/utils/`)**: `clipboard.ts` (`copyTextSafe` с HTTP-fallback), `sshCommand.ts` (`buildSshCliCommand` с `-J`, `buildTunnelCliCommand` для `-L/-R/-D`), `textHelpers.ts` (LCS `buildDiffSummary`, усиленный `csvSafeCell` + `formatCsvWithBom`, `exportHostsToCsv`, `formatUptimeCompact`, `formatEnvVarsText`/`parseEnvVarsText`, `escapeMarkdownFence`, `parseCloudInventoryJson` для Tailscale/Hetzner/DigitalOcean/AWS EC2, `detectBinaryContent`/`detectLineEnding`).
- **Терминал и ленивые модули (`components/terminal/`)**: неразрушающий CSS-зум (`SplitTreeRenderer`), ленивый плеер `CastReplayModal.tsx` (Asciicast v2, `0.5x–4x`, скраббер), `InlineSnippetPicker` (`Ctrl+Shift+S`), физические горячие клавиши `e.code` (RU-раскладка), Smart Auto-Reconnect и Broadcast Safety Bar.
- **Desktop (Windows / macOS / Linux)**:
  - Модульная структура Rust (`src-tauri/src/`): `lib.rs` (`369` LOC), `platform.rs`, `local_fs.rs`, `pty.rs`.
  - Системный `portable-pty` (`MAX_NATIVE_PTYS = 32`, `async spawn_blocking`, `validate_session_id`, разблокировка mutex перед kill/drop), вынесенный неблокирующий писатель, потоковый UTF-8 декодер, поколенческий трекинг `AtomicU64`, `RunEvent::Exit` и строгий CSP (`frame-ancestors 'none'; form-action 'self'`).
  - Нативная локальная ФС (`list_local_fs`, `mkdir_local_fs`, `read_local_file_base64`, `write_local_file_base64`, `read_local_ssh_config_bounded`): снятие `\\?\`, `symlink_target` (`read_link`), `5000` записей / `7 МБ` SFTP и `2 МБ` `~/.ssh/config`, `sync_all()` + реальные Unix `uid`/`gid`, `cargo clippy --all-targets -- -D warnings` (`0` замечаний) и `18` юнит-тестов `cargo test`.
- **Mobile (Android / iOS)**: условная компиляция заглушек локального PTY/FS, единые нативные иконки `>_` + волна, `network_security_config.xml` (Android — HTTP только для localhost/LAN) и `NSAllowsLocalNetworking` (iOS ATS), постоянный релизный keystore Android и монотонный `versionCode`.

---

## Команды верификации

```bash
npm run typecheck
npm run test
npm run build
npm run test:e2e
npm run unslop
npm audit --omit=dev
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```
