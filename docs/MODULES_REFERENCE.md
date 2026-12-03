# Справочник модулей Terminvox (`v2.3.0`)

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
  - `deriveMasterKey(password, salt, costN)` — KDF `Scrypt` (в браузере/рантайме с принудительной очисткой парольного буфера в `finally`).
  - `encryptPayload(key, plaintext, aad)` / `decryptPayload(key, blob, aad)` — `XChaCha20-Poly1305` (24-байтный случайный nonce, привязка контекста `AAD`, затирание буферов через `zeroizeBytes`).
  - `generateTeamKeypair()`, `wrapVaultKeyForMember()`, `unwrapVaultKeyForMember()`, `signEnvelopeDigest()`, `verifyEnvelopeDigest()` — командный обмен ключами через `X25519 + HKDF-SHA256` и подписи `Ed25519`.
  - `randomUuid()` — безопасный генератор UUID v4: использует `crypto.randomUUID()` или `randomBytes(16)` (`crypto.getRandomValues`) на незащищённых `http://<IP>` адресах.
- **`models/vault.ts`**:
  - Zod v4 схемы всех сущностей (`VaultSchema`, `HostConfigSchema`, `HostGroupSchema`, `IdentityRecordSchema`, `SshKeyRecordSchema`, `KnownHostRecordSchema`, `PortForwardRuleSchema`, `SnippetRecordSchema`, `WorkspacePresetSchema`, `TerminalThemeSchema`, `VaultSnapshotSchema`) с жёсткими лимитами массивов/строк.
  - `parseSafeJson(raw, schema?)` — JSON-парсер с reviver-фильтром ключей `__proto__`, `constructor`, `prototype`.
- **`vault/inheritance.ts`**:
  - `resolveEffectiveHostConfig()` — каскадное разрешение настроек от корневой группы к дочерней и к хосту/идентификатору/ключу с защитой от циклов и пропуском удалённых (`deleted: true`) записей.
- **`sync/crdt.ts`**:
  - `parseHlc()`, `compareHlc()`, `tickHlc()` — Hybrid Logical Clock с ограничением дрейфа часов в будущее (`MAX_FUTURE_DRIFT_MS = 5 мин`) и нормализацией некорректных значений.
  - `mergeVaultSnapshots()` — детерминированное LWW-слияние записей, пользовательских тем и дедуплицированной истории команд (`commandHistory`, до 300 записей).
- **`themes/terminvoxThemes.ts`**:
  - `TERMINVOX_THEMES` (63 встроенные темы) и `TERMINVOX_THEMES_MAP` для поиска по ID за `O(1)`, плюс парсер `.itermcolors` XML (`parseItermColorsXml`, лимит 512 КБ).
- **`importers/sshConfig.ts`** и **`snippets/template.ts`**:
  - Парсинг `~/.ssh/config`, PuTTY `.reg`, quick-connect строк с IPv6 и безопасным `safeDecodeUriComponent`, а также безсостояний экстрактор/рендерер параметров `{{var=default}}` (`extractSnippetParams`, `renderSnippet`).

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
- **`syncStore.ts`**: хранение зашифрованных сейфов по `userId`/`"local"`, журналов конвертов (`<= 500` на сейф), аудита (`<= 200` на пользователя), эфемерных комнат Multiplayer (`MAX_ROOM_AGE_MS = 24ч`, криптослучайные `vox_<hex>`, каскадная очистка при выходе SSH-сессии).
- **`sshManager.ts`**: SSHv2 (`ssh2`), JumpHost-цепочка (глубина `<= 3` с сохранением fingerprint verification), TOFU / MitM проверка отпечатков `SHA256`, потоковое декодирование `StringDecoder("utf8")`, идемпотентный cleanup по `stream.close` + `client.close`, ограничение размеров `PTY` (`1..500 × 1..200`) и строгий whitelist публичных ключей OpenSSH для `ssh-copy-id`.
- **`sftpManager.ts`**: SFTP-клиент с кэшем по сессии, принудительной инвалидацией при разрыве SSH, валидацией путей (`assertValidRemotePath`), поддержкой `readRemoteFile(..., "base64" | "utf8")` для бинарного скачивания, лимитом чтения `5 МБ`, защитой `lstat` и глубиной рекурсивного удаления `<= 64`, криптослучайным `/tmp/.tvx-<hex>` (`0o600`) для `sudo`-сохранения.
- **`tunnelManager.ts`**: проброс `-L`, `-R` и RFC 1928 `-D SOCKS5`, сериализация `startingRules` по `rule.id`, трекинг активных сокетов для гарантированного закрытия при `stop()`, таймаут SOCKS5-рукопожатия `10s`.
- **`localShellManager.ts`**: `ALLOWED_SHELLS`, буферизация строки Windows (`<= 65_536` символов), `proc.stdin.on("error")` против `EPIPE`, изоляция обработчиков `error`/`close` при переоткрытии `sessionId`, запрет в облачном режиме (`TERMINVOX_DISABLE_HOST_LOCAL=1`).
- **`server.ts`**: маршрутизатор REST/WS, RBAC для сессий (`sessionOwners`) и туннелей (`tunnelOwners`), поддержка `GET`/`HEAD` статики с проверкой базового пути (`safeBase`), расширенная SSRF-фильтрация AI-эндпоинтов, `Cache-Control: no-store` на API и строгий `CSP`/`CORS`/security headers, graceful shutdown по `SIGINT`/`SIGTERM`.

---

## 4. `@terminvox/cli` (`apps/cli/src/tvx.ts`)

- Запись токена сессии `~/.terminvox/cli-token` с правами `0o600` (и `chmod 0o600` на POSIX).
- Валидация алгоритмов генерации ключей (`ed25519 | rsa | ecdsa`).
- Команды: `health`, `register`, `login`, `whoami`, `logout`, `audit`, `tunnels`, `keygen`, `import-ssh-config`, `parse`.

---

## 5. `@terminvox/desktop` (`apps/desktop/src/`)

- **`store/useTerminvoxStore.ts`**: центральный Zustand-стор с жизненным циклом `booting -> onboarding | locked -> ready`, монотонным счётчиком изменений `localChangeSeq` / `lastSyncedChangeSeq` и проверками `lifecycle === "ready" && masterKey === currentKey` на каждом этапе `syncNow()` (исключает гонку с `lockVault()`), автосинхронизацией (`1.5s` debounce / `30s` polling / фокус), автоблокировкой по таймеру простоя и изоляцией `bootstrap()`.
- **Интерфейс**: `React.lazy` разделение модулей + `WorkspaceErrorBoundary` (`App.tsx`), троттлинг таймера автоблокировки (`5s`), мобильная адаптация (`useIsMobile.ts`, нижний таб-бар, карточки, `TouchTerminalBar.tsx`), движок тем (`themeEngine.ts` + 63 темы), `TerminalWorkspace.tsx` (WebGL2 xterm.js, курсорные подсказки команд, `.cast`, VoxPulse, VoxAI), `DualPaneSftpView.tsx` (нативный Tauri IPC + облачная загрузка/Blob-скачивание, `loadSeqRef` + `CodeMirror 6`), `SnippetsMultiExecView.tsx` (проверка `knownHosts` в MultiExec), `TunnelStudioView.tsx` (валидация портов `1..65535`, мемоизированные `Map`), `KeychainSecurityView.tsx` (локальный timestamp и HTTP clipboard fallback), `SettingsAccountModal.tsx` (кнопка «Проверить», статус шлюза, красное отображение ошибок входа, `parseSafeJson` + локальный экспорт бэкапов).

---

## 6. Нативный контейнер `src-tauri` (`apps/desktop/src-tauri/src/lib.rs`)

- **Desktop (Windows / macOS / Linux)**:
  - Системный `portable-pty` с пограничной буферизацией неполных UTF-8 последовательностей, поколенческим трекингом `AtomicU64`, принудительным `killer.kill()` при перезаписи или событии `RunEvent::Exit`.
  - Нативная локальная ФС для SFTP (`list_local_fs`, `read_local_file_base64`, `write_local_file_base64`): снятие префикса `\\?\` (`strip_windows_verbatim_prefix`), ограничение `5000` записей и `7 МБ`, чтение через `File::take`, строгий `base64_decode` и юнит-тесты `cargo test`.
- **Mobile (Android / iOS)**: условная компиляция заглушек локального PTY/FS без потери функциональности SSH, SFTP, туннелей и VoxSync; единый набор нативных иконок `>_` + волна и разрешённое подключение к локальным/LAN шлюзам (`usesCleartextTraffic` / ATS); постоянный релизный keystore Android в GitHub Secrets и монотонный `versionCode`.

---

## Команды верификации

```bash
npm run typecheck
npm run test
npm run build
npm run unslop
npm audit --omit=dev
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```
