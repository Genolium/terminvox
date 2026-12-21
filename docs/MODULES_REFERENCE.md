# Справочник модулей Terminvox (`v2.9.0`)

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
  - `generateTeamKeypair()`, `wrapVaultKeyForMember()` (v2 KEM с привязкой `ephemeralPub || recipientPub`), `unwrapVaultKeyForMember()`, `signEnvelopeDigest()`, `verifyEnvelopeDigest()` — командный обмен ключами через `X25519 + HKDF-SHA256` и подписи `Ed25519`.
  - `computeOpenSshPubKeyFingerprint()` и `detectPrivateKeyAlgorithm()` — синхронный pure-JS расчёт `SHA256:` отпечатка OpenSSH (`@noble/hashes/sha256`, работает по HTTP/HTTPS/Tauri) и определение алгоритма по PEM / `openssh-key-v1\0`.
  - `randomUuid()` — безопасный генератор UUID v4: использует `crypto.randomUUID()` или `randomBytes(16)` (`crypto.getRandomValues`) на незащищённых `http://<IP>` адресах.
- **`models/vault.ts`**:
  - Zod v4 схемы всех сущностей (`VaultSchema`, `HostConfigSchema`, `HostGroupSchema`, `IdentityRecordSchema`, `SshKeyRecordSchema`, `KnownHostRecordSchema`, `PortForwardRuleSchema`, `SnippetRecordSchema`, `WorkspacePresetSchema`, `TerminalThemeSchema`, `VaultSnapshotSchema`) с лимитами массивов/строк и проверкой управляющих символов.
  - `parseSafeJson(raw, schema?, maxBytes?)` — JSON-парсер с reviver-фильтром ключей `__proto__`, `constructor`, `prototype`.
- **`vault/inheritance.ts`**:
  - `resolveEffectiveHostConfig()` — каскадное разрешение настроек от корневой группы к дочерней и к хосту/идентификатору/ключу с защитой от циклов (`jumpHostId === host.id`), изоляцией по `vaultId` и пропуском удалённых (`deleted: true`) записей.
- **`sync/crdt.ts`**:
  - `parseHlc()`, `compareHlc()`, `tickHlc()`, `clampRemoteHlc()`, `pruneTombstones()` — Hybrid Logical Clock с ограничением дрейфа часов в будущее (`MAX_FUTURE_DRIFT_MS = 5 мин`), санитизацией `nodeId` и очисткой устаревших tombstones.
  - `mergeVaultSnapshots()` и `compactVaultSnapshot()` — истинная полурешётка объединения (join-semilattice: коммутативность, ассоциативность, идемпотентность) для записей, `customThemes`, `defaultThemeId` и `commandHistoryMeta` / `commandHistory` (Top-K 300), с симметричным клампингом `nowMs`.
- **`terminal/syntaxHighlighter.ts`**:
  - `TerminalSyntaxHighlighter` и `highlightTerminalLine()` — потоковый конечный автомат `O(N)` VT/ANSI-парсер (`GROUND`, `ESC`, `CSI`, `OSC`, `DCS_STR`), темозависимая 16-цветная подсветка промптов, команд, `ls -la`, логов, `diff`, JSON, Kubernetes-статусов (`CrashLoopBackOff`, `OOMKilled`, `Evicted`, `ContainerCreating`, `Completed`), контекстно-защищённых HTTP-кодов (`HTTP/1.x 200`, `status=502`), YAML `key: value`, systemd и docker без искажения alt-screen.
- **`themes/terminvoxThemes.ts`**:
  - `TERMINVOX_THEMES` (63 встроенные темы) и `TERMINVOX_THEMES_MAP` для поиска по ID за `O(1)`, плюс парсер `.itermcolors` XML (`parseItermColorsXml`, лимит 512 КБ).
- **`importers/sshConfig.ts`** и **`snippets/template.ts`**:
  - Парсинг `~/.ssh/config` (implicit `Host *`, glob/`!negation`, `ForwardAgent`, `ServerAliveInterval`, `LocalForward`/`RemoteForward`/`DynamicForward`, `ProxyJump none`, `%h`/`%%`), PuTTY `.reg`, quick-connect строк с IPv6 и строгой проверкой портов, чистый экспорт `exportHostsToOpenSshConfig()` (без паролей/ключей), а также рендерер шаблонов с фильтрами `|sh`, `|ps`, `|json`, `|url`, `{{var=default|filter}}` и `{{host.env}}`/`{{host.tags}}`.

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
  - Rate limiter по IP/email (`10` попыток / `60s` → `429`) с автоматической очисткой старых бакетов (`MAX_RATE_BUCKETS = 10_000`) и TTL сессий `30` дней.
- **`syncStore.ts`**: партиционированное хранение зашифрованных сейфов по `userId`/`"local"`, журналов конвертов (`<= 500` на сейф, AAD `v2`), аудита (`<= 200` на пользователя), эфемерных комнат Multiplayer (`MAX_ROOM_AGE_MS = 24ч`, криптослучайные `vox_<hex>`, каскадная очистка при выходе SSH-сессии).
- **`sshManager.ts`**: SSHv2 (`ssh2`), JumpHost-цепочка (глубина `<= 3` с сохранением fingerprint verification), TOFU / MitM проверка отпечатков `SHA256`, потоковое декодирование `StringDecoder("utf8")`, идемпотентный cleanup по `stream.close` + `client.close`, ограничение размеров `PTY` (`1..500 × 1..200`) и строгий whitelist публичных ключей OpenSSH для `ssh-copy-id`.
- **`netSecurity.ts`**: канонический 8-сегментный разбор IPv6/IPv4 (`expandIpv6`) против SSRF/DNS-rebinding (включая NAT64, `6to4`, Teredo, IPv4-mapped и cloud metadata) с fail-closed DNS-пиннингом.
- **`sftpManager.ts`**: SFTP-клиент с кэшем по сессии, RPC-таймаутами `20s`, потоковыми `openRemoteReadStream`/`writeRemoteStream` (`<= 512 MiB`), валидацией путей (`assertValidRemotePath`), поддержкой `readRemoteFile(..., "base64" | "utf8")`, проверкой `realpath` от self-overwrite при `Remote ↔ Remote`, защитой `lstat` и глубиной рекурсивного удаления `<= 64`, криптослучайным `/tmp/.tvx-<hex>` (`0o600`) для `sudo -n tee` и атомарным `downloadLocal`.
- **`tunnelManager.ts`**: проброс `-L`, `-R` и RFC 1928 `-D SOCKS5`, сериализация `startingRules` по `rule.id`, трекинг активных сокетов для гарантированного закрытия при `stop()`, таймаут SOCKS5-рукопожатия `10s`.
- **`localShellManager.ts`**: `ALLOWED_SHELLS`, буферизация строки Windows (`<= 65_536` символов), `proc.stdin.on("error")` против `EPIPE`, изоляция обработчиков `error`/`close` при переоткрытии `sessionId`, запрет в облачном режиме (`TERMINVOX_DISABLE_HOST_LOCAL=1`).
- **`server.ts`**: маршрутизатор REST/WS (`OPTIONS 204`, `HEAD` статики без тела, `POST /api/hosts/probe`, `24 MiB` JSON-лимит для `/api/sftp/write`), RBAC для сессий (`sessionOwners`) и туннелей (`tunnelOwners`), проверка базового пути статики (`safeBase`), расширенная SSRF-фильтрация AI-эндпоинтов, `Cache-Control: no-store` на API и строгий `CSP`/`CORS`/security headers, graceful shutdown по `SIGINT`/`SIGTERM`.

---

## 4. `@terminvox/cli` (`apps/cli/src/tvx.ts`)

- Запись токена сессии `~/.terminvox/cli-token` с правами `0o600` (и `chmod 0o600` на POSIX), поддержка флагов `--json` и `--version`, безопасное форматирование дат в `audit`.
- Валидация алгоритмов генерации ключей (`ed25519 | rsa | ecdsa`).
- **Команды:** `health`, `doctor`, `register`, `login`, `whoami`, `logout`, `logout-all`, `revoke`, `audit`, `probe` (`--strict`, `--from-ssh-config`), `exec`, `ssh-copy-id`, `sftp <ls|cat|mkdir|rm|chmod>`, `tunnels`, `tunnel stop`, `themes`, `ai` (`-- --json`), `keygen` (`--force`, `--show-private`), `import-ssh-config`, `parse`.

---

## 5. `@terminvox/desktop` (`apps/desktop/src/`)

- **`store/useTerminvoxStore.ts`**: центральный Zustand-стор с жизненным циклом `booting -> onboarding | locked -> ready`, общим билдером многошаговых JumpHost-цепочек `buildSshHostConnectPayload()` (глубина `<= 3`, сверка `knownHosts`, защита от циклов), монотонным счётчиком изменений `localChangeSeq` / `lastSyncedChangeSeq`, облачной синхронизацией `v2` AAD, затиранием секретов в RAM, сериализованной очередью `persistQueue` с проверкой блокировки, курсорным кольцевым буфером (`headIdx`), очисткой вытесненных сессий и «призрачных» подключений, автовосстановлением по `ws-status`/`online`/`sync-update`, переименованием/дублированием/фоновой активностью вкладок (`unreadTabIds`) и автоблокировкой (тестируется в `src/__tests__/themeAndStore.test.ts`, `storeSessions.test.ts` и `backupAndSnippets.test.ts`).
- **Интерфейс**: `React.lazy` разделение модулей + условный рендер модальных окон + ленивые стили `xterm.css` и парсеры CodeMirror (`vite.config.ts` с раздельными `react_vendor` и `crypto_core`), `WorkspaceErrorBoundary` (`App.tsx`), `KeyboardShortcutsModal.tsx`, `CommandPalette.tsx` (фокус-ловушка, ARIA `combobox`, нечёткий поиск, `ssh://`, профили локального шелла), мобильная адаптация (`useIsMobile.ts`, `TouchTerminalBar.tsx` с проверкой опасной вставки и целями `>= 44px`), движок тем (`themeEngine.ts` WCAG AA на `63` темах), `TerminalWorkspace.tsx` (inline rename вкладок, дублирование сессий, `UPD`-индикатор, `rAF`-батчинг), `HostsVaultView.tsx` (сортировка, цепочки JumpHost `⟶`, массовые действия и подтверждения удаления), `DualPaneSftpView.tsx` + `RemoteFileEditorModal.tsx` (`+ Файл`, подтверждение несохранённых правок, LCS unified diff, `Перенос строк` через CodeMirror `Compartment`), `SnippetsMultiExecView.tsx`, `TunnelStudioView.tsx`, `KeychainSecurityView.tsx` и `SettingsAccountModal.tsx` (восстановление `.tvx.json` по встроенной соли + поиск/фильтр/CSV-JSON экспорт журнала аудита).
- **Утилиты (`apps/desktop/src/utils/`)**: `clipboard.ts` (`copyTextSafe` с HTTP-fallback), `sshCommand.ts` (`buildSshCliCommand` с `-J`, `buildTunnelCliCommand` для `-L/-R/-D`), `textHelpers.ts` (LCS `buildDiffSummary`, усиленный `csvSafeCell` + `formatCsvWithBom`, `escapeMarkdownFence`, `parseCloudInventoryJson` для Tailscale/Hetzner/DigitalOcean/AWS EC2, `detectBinaryContent`/`detectLineEnding`).
- **Терминал и ленивые модули (`components/terminal/`)**: неразрушающий CSS-зум (`SplitTreeRenderer`), ленивый плеер `CastReplayModal.tsx` (Asciicast v2, `0.5x–4x`, скраббер), `InlineSnippetPicker` (`Ctrl+Shift+S`), физические горячие клавиши `e.code` (RU-раскладка), Smart Auto-Reconnect и Broadcast Safety Bar.
- **Desktop (Windows / macOS / Linux)**:
  - Системный `portable-pty` (`MAX_NATIVE_PTYS = 32`, `async spawn_blocking`, `validate_session_id`, разблокировка mutex перед kill/drop), вынесенный неблокирующий писатель, потоковый UTF-8 декодер, поколенческий трекинг `AtomicU64`, `RunEvent::Exit` и строгий CSP (`frame-ancestors 'none'; form-action 'self'`).
  - Нативная локальная ФС (`list_local_fs`, `read_local_file_base64`, `write_local_file_base64`, `read_local_ssh_config_bounded`): снятие `\\?\`, `5000` записей / `7 МБ` SFTP и `2 МБ` `~/.ssh/config`, `sync_all()` + реальные Unix `uid`/`gid`, `cargo clippy --all-targets -- -D warnings` (`0` замечаний) и `16` юнит-тестов `cargo test`.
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
