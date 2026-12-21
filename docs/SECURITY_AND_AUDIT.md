# Аудит надёжности и безопасности Terminvox (`v2.11.0`)

Документ фиксирует результаты помодульных аудитов (`v2.3.0` → `v2.4.0` → `v2.5.0` → `v2.6.0`) всех 6 компонентов (`@terminvox/core`, `@terminvox/transport`, `@terminvox/gateway`, `@terminvox/cli`, `@terminvox/desktop`, `src-tauri`) на гонки состояний, утечки ресурсов, необработанные исключения, проблемы с кодировками/часовыми поясами, производительность и уязвимости OWASP Top 10.

---

## 1. Аудит зависимостей (`npm audit`)

- На `v2.3.0` команда `npm audit` возвращает **`0 vulnerabilities`** (`info: 0, low: 0, moderate: 0, high: 0, critical: 0`).
- Зависимости `zod@^4.6.7`, `vitest@^5.1.2`, `ssh2`, `ws`, `@noble/*`, `glisse` актуальны и без известных критических/высоких CVE.

---

## 2. Помодульный разбор найденных и устранённых дефектов

### Модуль 1: `@terminvox/core` (`packages/core/`)

| Категория | Файл | Найденная проблема | Внесённое исправление |
|---|---|---|---|
| **Производительность / DoS** | `crypto/e2ee.ts` | Посимвольная конкатенация в `toBase64()` (`O(N^2)`) | Переписано на чанкование по `8192` байт (`O(N)`) |
| **Защита секретов в RAM** | `crypto/e2ee.ts` | Сырые ключи X25519/Ed25519 в `generateTeamKeypair()`, HKDF и plaintext оставались в памяти | `zeroizeBytes()` в `finally` во всех крипто-функциях (включая `generateTeamKeypair`) + проверка длины nonce и версии |
| **Несовместимость HTTP-контекста** | `crypto/e2ee.ts`, `importers/sshConfig.ts` | `crypto.randomUUID()` недоступен на `http://<VPS_IP>:47821` (не Secure Context) → `TypeError` | Добавлен `randomUuid()` поверх `crypto.getRandomValues` (`randomBytes(16)`) |
| **Prototype Pollution / Deserialization** | `models/vault.ts` | Сырой `JSON.parse()` не фильтровал `__proto__`, `constructor`, `prototype` | `parseSafeJson()` с reviver-фильтром + `VaultSnapshotSchema` с лимитами массивов |
| **Потеря данных при синке** | `sync/crdt.ts` | `mergeVaultSnapshots()` не переносил `commandHistory`; `parseHlc()` мог принять отрицательные/NaN метки | Детерминированное слияние `commandHistory` (MRU, до 300 записей) и клампинг `phys >= 0`, `counter >= 0` |
| **Дрейф часов / Часовые пояса** | `sync/crdt.ts` | Часы одного клиента далеко в будущем блокировали HLC | `MAX_FUTURE_DRIFT_MS = 5 мин` в `tickHlc()` |
| **Утечка удалённых записей** | `vault/inheritance.ts` | Удалённые `IdentityRecord`/`SshKeyRecord` (`deleted: true`) продолжали наследоваться хостами | Явная фильтрация `!raw.deleted` при разрешении `identity` и `key` |
| **Кодировка / Исключения** | `importers/sshConfig.ts` | `decodeURIComponent()` падал с `URIError`; `#` ломал кавычки; не парсился IPv6 `[host]:port` | `safeDecodeUriComponent()`, `stripUnquotedComment()`, `splitHostAndPort()` |
| **Гонка RegExp** | `snippets/template.ts` | Мутабельный глобальный `RegExp` с флагом `/g` | Фабрика `createParamRegex()` для каждого вызова |
| **Оптимизация рендера** | `themes/terminvoxThemes.ts` | Линейный `O(N)` перебор 60 тем в `getThemeById()` при каждом рендере | Добавлен `Map` (`TERMINVOX_THEMES_MAP`) для поиска за `O(1)` |
| **XSS / ReDoS** | `themes/terminvoxThemes.ts` | Неограниченный `.itermcolors` XML и слабая проверка цветов | Лимит `512 КБ`, ограниченные квантификаторы, `sanitizeHexColor()` |

---

### Модуль 2: `@terminvox/transport` (`packages/transport/`)

| Категория | Файл | Найденная проблема | Внесённое исправление |
|---|---|---|---|
| **Утечка секрета (CWE-598)** | `wsTransport.ts` | Токен в query URL `/ws?token=...` | Авторизация через первый WS-фрейм `{ type: "auth", token }` |
| **Mixed Content SecurityError** | `wsTransport.ts` | `new WebSocket("ws://...")` со страницы HTTPS бросал синхронный `SecurityError` и вешал загрузку | `isMixedContentUrl()` + `try/catch` на `new WebSocket(...)`, автовосстановление WS при `health()` |
| **Необработанный SyntaxError (502/504)** | `wsTransport.ts` | При HTML-ошибке прокси (`502 Bad Gateway`) `JSON.parse(text)` перекрывал реальный HTTP-статус `SyntaxError`-ом | Безопасный `parseSafeJson` в `try/catch` с осмысленной ошибкой `HTTP <status>` |
| **Ложная блокировка Mixed Content в Tauri и ввод голого адреса** | `wsTransport.ts` | WebView Tauri на `https://tauri.localhost` блокировал `http://<VPS>` как Mixed Content; адреса без `http://` отклонялись | Явное исключение `isTauriRuntime()` в `isMixedContentUrl()`, добавлена `normalizeGatewayUrl()` |
| **Утечки памяти / WebSocket / Storage** | `wsTransport.ts`, `tauriTransport.ts` | Отсутствовал `sock.on("error")` cleanup, не были обёрнуты `sock.send()` и `localStorage` | Очистка `this.ws` на `error`, `try/catch` вокруг `sock.send` и `localStorage`, лимит очереди `<= 256`, таймаут `25s` |

---

### Модуль 3: `@terminvox/gateway` (`services/gateway/`)

| Категория | Файл | Найденная проблема | Внесённое исправление |
|---|---|---|---|
| **Гонка записи + TOCTOU регистрации** | `atomicFs.ts`, `authManager.ts` | Параллельный `register()` одного email успевал пройти проверку `usersByEmail` до конца `scrypt`; `rateBuckets` рос неограниченно; загрузка без `parseSafeJson` | Асинхронный `pendingRegistrations` lock перед `hashPassword`, прунинг `rateBuckets` (`MAX_RATE_BUCKETS = 10_000`), `writeJsonAtomic` (`0o600`), `parseSafeJson` в `init()` |
| **Слабый PRNG (CWE-330) и утечка комнат** | `syncStore.ts` | `Math.random()` в `id` аудита и `roomId` мультиплеера; комнаты не удалялись после закрытия SSH | Замена на `crypto.randomBytes`, метод `removeRoomsForSession()`, `parseSafeJson` при чтении JSON и валидация `vaultId` |
| **Утечки SSH, бесконечный JumpHost и границы PTY** | `sshManager.ts` | Бесконечная рекурсия `jumpHost`; принудительный `TOFU` на jumpHost; утечка старой сессии при повторном `sessionId`; утечка при разрыве `client` до `stream.close`; некорректные `cols`/`rows` | Ограничение `depth <= 3` с сохранением `expectedFingerprintSha256`; идемпотентный `finalize()` на `stream.close` + `client.close`; очистка дублей `sessionId`; клампинг `PTY`; `StringDecoder("utf8")`; `OPENSSH_PUBKEY_RE` от CWE-78 |
| **SFTP: валидация путей, глубина рекурсии, утечка кэша и бинарная передача** | `sftpManager.ts` | Отсутствовала проверка NUL/пустых путей и `encoding`; неограниченная глубина `delete()`; висячий кэш после закрытия SSH | `assertValidRemotePath()`, проверка `encoding` (`utf8`/`base64` без потери байтов), предел рекурсии `<= 64`, `invalidateSession()` при выходе SSH, лимит чтения `5 МБ`, `lstat` против симлинков, криптослучайный `/tmp/.tvx-<hex>` (`0o600`) |
| **Редкий сбой генерации Ed25519 в `ssh2`** | `keygen.ts` | `utils.generateKeyPairSync("ed25519")` ~1 раз на 300–500 запусков возвращал ключ с ошибкой `Malformed OpenSSH private key` | Проверка каждого сгенерированного ключа через `utils.parseKey()` с циклом повтора (`MAX_KEYGEN_ATTEMPTS = 8`) + стресс-тест на 500 итераций |
| **Гонка старта туннелей и зависшие сокеты** | `tunnelManager.ts` | Параллельный `start(rule.id)` создавал потерянный сокет; нет валидации портов и трекинга активных сокетов | Множество `startingRules`, валидация портов `1..65535`, учёт `managed.sockets` и принудительный `sock.destroy()` в `stop()`, таймаут SOCKS5 `10s` |
| **Буфер, EPIPE и гонка переоткрытия локального шелла** | `localShellManager.ts` | Дубликаты `sessionId`, неограниченный `lineBuffer`, необработанный `EPIPE` `stdin`, закрытие старого процесса удаляло новую сессию с тем же ID | Закрытие старой сессии, `proc.stdin.on("error")`, лимит `lineBuffer <= 65_536`, проверка `this.sessions.get(id) === session` в `error`/`close`, `ALLOWED_SHELLS` |
| **IDOR, Traversal-префикс, SSRF, CSP и `Cache-Control`** | `server.ts` | Отсутствовал `tunnelOwners` RBAC; WS `multiplayer-stdin` без проверки подписки; `resolved.startsWith(staticDir)` без `path.sep`; `URIError` давал `500`; узкий SSRF; не было `Cache-Control: no-store` на API и `object-src 'none'`/`frame-ancestors 'none'` в CSP | `tunnelOwners` изоляция (`403`), проверка `subs.has(ws)`, `safeBase` с `path.sep`, `safeDecodeParam` → `400`, `Cache-Control: no-store` на всех JSON-ответах, строгий CSP HTML, поддержка `HEAD`, расширенный SSRF-фильтр (вкл. `100.100.100.200`, `fe80:`, `::ffff:169.254.*`), обработчики `SIGINT`/`SIGTERM` |
| **Docker перезапуск** | `docker-compose.yml`, `Dockerfile` | Жёсткий `container_name` ломал пересоздание контейнера (`Removed` без старта нового) | Удалён `container_name`, добавлен `HEALTHCHECK` |

---

### Модуль 4: `@terminvox/cli` (`apps/cli/src/tvx.ts`)

| Категория | Проблема | Исправление |
|---|---|---|
| **Права токена, URL, logout и даты CLI** | `apps/cli/src/tvx.ts` | Токен писался с дефолтным umask; `logout` при 401/оффлайне оставлял старый токен на диске; некорректный `timestamp` ронял `toISOString()`; невалидный `TERMINVOX_GATEWAY_URL` | Режим `0o600` + `chmod`, `try/finally` в `logout`, `normalizeGatewayUrl()`, проверка `Number.isFinite(l.timestamp)`, whitelist `keygen` |

---

### Модуль 5 и 6: `@terminvox/desktop` & `src-tauri`

| Категория | Файл | Найденная проблема | Внесённое исправление |
|---|---|---|---|
| **Гонка `syncNow` ↔ `lockVault`** | `useTerminvoxStore.ts` | Пока шёл `await syncPull/syncPush`, блокировка сейфа (`lockVault`) обнуляла `masterKey`, но завершающийся синк мог использовать старую ссылку ключа или вернуть открытые данные в locked state; булев флаг терял правки во время синка | Монотонный счётчик `localChangeSeq`/`lastSyncedChangeSeq` и проверки `lifecycle === "ready" && masterKey === currentKey` до/после каждого `await`; `VaultSnapshotSchema.parse()` при расшифровке удалённых конвертов; `zeroizeBytes` при Lock/Reset |
| **Гонка загрузки SFTP** | `DualPaneSftpView.tsx` | Быстрое переключение каталогов перезаписывало свежий листинг старым ответом | Счётчик запросов `loadSeqRef` по панелям |
| **HTTP `randomUUID` / Буфер обмена** | `main.tsx`, `KeychainSecurityView.tsx`, `SettingsAccountModal.tsx` | Падение на `http://<VPS_IP>:47821` без HTTPS | Глобальный полифил `randomUuid` + безопасные обёртки `copyTextSafe` и `parseSafeJson` |
| **Часовые пояса** | `SettingsAccountModal.tsx`, `KeychainSecurityView.tsx` | `toISOString().slice(0, 10)` давал вчерашнюю UTC-дату в имени бэкапа/ключа ночью (UTC+3); локаль аудита | Добавлен `formatLocalDateStamp()` для локальной даты + явный `timeZoneName: "shortOffset"` в аудите |
| **Оптимизация UI** | `HostsVaultView.tsx`, `TerminalWorkspace.tsx`, `App.tsx` | Повторный расчёт `resolveEffectiveHostConfig` в списке; тяжёлый SVG displacement-фильтр в Glisse; монолитный бандл | `effectiveByHostId` через `useMemo`, `React.lazy`, отключение SVG-рефракции в движке, разделение чанков Vite |
| **Утечка пароля, MitM MultiExec, порты туннелей, ErrorBoundary и автоблокировка** | `SnippetsMultiExecView.tsx`, `TunnelStudioView.tsx`, `MultiplayerRoomView.tsx`, `VaultGate.tsx`, `App.tsx`, `SettingsAccountModal.tsx` | MultiExec принудительно ставил `trustOnFirstUse: true` в обход `knownHosts`; порты туннелей не ограничивались `1..65535`; кнопка «Войти» молча отключалась в `Offline`; `VaultGate` не чистил state пароля; смена темы переподключала Multiplayer-комнату; отсутствовал `ErrorBoundary` и троттлинг `mousemove` | Проверка `knownHosts` в MultiExec + `try/catch`; валидация портов `1..65535` и `useMemo` `Map`-ы в `TunnelStudioView`; разблокированный вход + «Проверить» + красный `authError`; очистка `password` после unlock; обновление `term.options` без пересоздания сессии в `MultiplayerRoomView`; `WorkspaceErrorBoundary` и троттлинг автоблокировки `5s` |
| **Утечка PTY, гонка потоков и локальная ФС в Rust** | `src-tauri/src/lib.rs` | Не убивался старый PTY при переоткрытии `session_id`; Windows `canonicalize()` давал префикс `\\?\`; TOCTOU-чтение/безлимитные каталоги и нестрогий padding `base64_decode` | Поколения `AtomicU64` + `RunEvent::Exit`; `strip_windows_verbatim_prefix()`; лимит `MAX_LOCAL_FS_ENTRIES = 5000`; ограниченное чтение `File::take(MAX_LOCAL_TRANSFER_BYTES + 1)`; строгий `base64_decode` и NUL-валидация путей + `cargo test` |
| **Постоянная подпись Android APK и `versionCode`** | `.github/workflows/release.yml` | Одноразовый `keytool` при каждой сборке ломал обновления («Приложение не установлено») | Постоянный релизный keystore в GitHub Secrets (`ANDROID_KEYSTORE_BASE64`), жёсткий отказ при отсутствии ключа и монотонный `tauri.android.versionCode` |

---

## 3. Модель угроз Zero-Knowledge E2EE

1. Сервер **VoxSync / Gateway** хранит только `saltB64`, `nonceB64`, зашифрованный `ciphertextB64` (`XChaCha20-Poly1305`) и учётные записи (`scrypt` + 16-байтная случайная соль + `timingSafeEqual`).
2. Мастер-пароль никогда не покидает устройство. Ключ выводится локально и обнуляется в RAM при `Lock`, `Reset` и таймере простоя, а фоновая синхронизация не способна записать данные в заблокированный сейф.
3. Целостность конвертов защищена привязкой к `AAD` (`terminvox-vault:v1` или `${vaultId}:${recordId}:${rev}`) и runtime-валидацией `VaultSnapshotSchema`.

---

## 4. Усиления и аудит релиза `v2.4.0`

- **`@terminvox/core`**:
  - **Криптография (`crypto/e2ee.ts`)**: добавлен неблокирующий `deriveMasterKeyAsync()`, `v2` KEM context binding в `wrapVaultKeyForMember`/`unwrapVaultKeyForMember` (HKDF + AAD с привязкой `ephemeralPub || recipientPub`), принудительная очистка ключа в `signEnvelopeDigest` через `finally`, строгая проверка длины ключа/шифртекста (`>= 16` байт) и безопасный возврат `false` в `verifyEnvelopeDigest` при повреждённых подписях.
  - **Валидация (`models/vault.ts`)**: добавлены границы длины полей (`.max()`), запрет управляющих символов (`[\r\n\0]`) в адресах хостов, прокси и туннелей, проверка ключей окружения `ENV_KEY_RE`, строгая проверка портов и лимит `parseSafeJson` (`16 МБ`).
  - **HLC CRDT (`sync/crdt.ts`)**: обеспечена строгая коммутативность `mergeVaultSnapshots(A, B) === mergeVaultSnapshots(B, A)`, добавлены `clampRemoteHlc()` и `pruneTombstones()`, санитизация `nodeId` и детерминированный tie-breaking.
  - **Stateful VT-подсветка синтаксиса (`terminal/syntaxHighlighter.ts`)**: переписана на потоковый конечный автомат `O(N)` (`GROUND`/`ESC`/`CSI`/`OSC`/`DCS_STR`) с поддержкой разорванных ESC-последовательностей `\x1b\\`, длинных OSC (> 128 байт), colon-SGR (`38:2::...`), комбинированных режимов alt-screen (`?1049;1000;2004h`), сохранением исходного форматирования сервера и темозависимой 16-цветной палитрой.
  - **Наследование, шаблоны и импортёры (`vault/inheritance.ts`, `snippets/template.ts`, `importers/sshConfig.ts`, `themes/terminvoxThemes.ts`)**: защита от `jumpHostId === host.id` и межуровневых ссылок между разными `vaultId`, POSIX-экранирование `{{var|sh}}`, поддержка multi-alias `Host`, изоляции `Match`, `Host *` и научной нотации в `.itermcolors`.
- **`@terminvox/transport`**:
  - Усилена `normalizeGatewayUrl()`: явный запрет опасных схем с цифрами (`javascript:80`, `data:`, `file:`, `vbscript:`), учётных данных `user:pass@` и очистка `?query#hash`.
  - Синхронизация WS-рукопожатия `{ type: "auth-ok" }`, экспоненциальный backoff с jitter, очистка токена и очередей при смене origin, универсальные таймауты `AbortController` (`5s` / `25s` / `120s`) и корректный `dispose()`.
- **`@terminvox/gateway`, `@terminvox/cli` & CI/Docker**:
  - Токены в `auth-sessions.json` теперь хранятся в виде `SHA-256`-дайджестов (с автоматической миграцией старых записей), добавлены выравнивание времени ответа `scrypt`, лимит 25 сессий на пользователя и защита `rateBuckets`.
  - Строгая межаккаунтная изоляция `broadcastEvent()` (включая `transfer` по `sessionId` и `sync-update` по `scopeKey`), принудительный разрыв WS при `logout`, 30s heartbeat и контроль backpressure (8 МБ).
  - HTTP 400 валидация `isValidOpenSshPublicKey` на `POST /api/keys/copy-id`, закрытие всех jump-клиентов `ssh2` при ошибках, запись `sudo`-файлов через `sudo -n tee` без изменения владельца, живая дельта CPU в `VoxPulse`, DNS/CIDR/redirect-защита VoxAI от SSRF и опциональный `TERMINVOX_REQUIRE_AUTH=1`.
  - Усилен `Dockerfile` (multi-stage prune без dev-зависимостей) и `.github/workflows/release.yml` (проверка соответствия тега версии и очистка временного keystore).
- **`@terminvox/desktop` & `src-tauri`**:
  - Неблокирующий `Arc<Mutex<Box<dyn Write + Send>>>` писатель PTY в Rust (исключён deadlock под тяжёлым выводом), фикс хвоста потокового UTF-8 декодера, async FS команды (`spawn_blocking`) и строгий `CSP` в `tauri.conf.json`.
  - Чанковый кольцевой буфер вывода сессий, сериализованная очередь `persistQueue`, отказ от хранения паролей в открытом `LiveSession` UI-состоянии, проверка `knownHosts` MitM в `Keychain` и `VoxTunnel`, санитизация имён файлов SFTP + лимит загрузки `15 МБ` в браузере, доступ к `rwx` правам в `chmod`, sticky `Ctrl`/`Alt` + `^L`/`^R`/`Home`/`End` на сенсорной панели и WCAG AA (`4.5`) контраст акцентов темы.

---

## 5. Усиления второго раунда и верификация (`v2.5.0`)

- **Контейнерная изоляция и проксирование IP (`docker-compose.yml`, `server.ts`)**:
  - Поддержка `TERMINVOX_BIND_HOST` (для привязки к `127.0.0.1:47821` за Nginx/Caddy без прямой публикации порта наружу) и `TERMINVOX_TRUST_PROXY=1` в `resolveClientIp()` для точного rate-limiting по `X-Forwarded-For` за доверенным обратным прокси.
  - В `docker-compose.yml` включены `read_only: true`, эфемерный `tmpfs: [/tmp:size=64m,noexec,nosuid,nodev]` и `pids_limit: 256` (при сохранённом volume `/data`).
- **Управление сессиями устройств, DoS-ограничения и санитизация (`authManager.ts`, `server.ts`)**:
  - Предварительное отклонение паролей длиннее `512` символов на `POST /api/auth/login` до запуска ресурсоёмкого `scrypt`.
  - Эндпоинты `POST /api/auth/logout-all` и `DELETE /api/auth/sessions/:sessionId` с мгновенным закрытием отозванных WebSocket-соединений через `disconnectWebSocketsByHashes()` и аудитом.
  - Очистка управляющих/ANSI-символов (`stripControlChars` / `stripAuditControls`) в `POST /api/audit` и именах устройств; квоты `MAX_SESSIONS_PER_SCOPE = 32` и `MAX_TUNNELS_PER_SCOPE = 32`.
- **SFTP & VoxPulse (`sftpManager.ts`, `sshManager.ts`)**:
  - Обязательная проверка регулярного типа файла (`isRegularMode(mode)`) в `readRemoteFile`, `downloadLocal` и `transferRemoteToRemote`, ограничение записи `MAX_WRITE_FILE_BYTES = 16 МБ`, безопасная обработка битых симлинков в `listLocal` через `fsp.lstat`.
  - Резервный расчёт RAM из `/proc/meminfo` для Alpine/BusyBox в `fetchVoxPulse`.
- **Rust Tauri Core (`src-tauri/src/lib.rs`) & Frontend (`App.tsx`)**:
  - Предварительная проверка метаданных перед открытием файла в `read_file_base64_bounded` (отклонение директорий до чтения) + `10` unit-тестов (`cargo test`).
  - Стойкая к спящему режиму автоблокировка по дедлайну времени (`visibilitychange`/`focus` + 15s тикер), защита от шторма sync при пробуждении (debounce `3s`) и `WorkspaceErrorBoundary` с логированием ошибок.
- **CI и тестовое покрытие**:
  - В `.github/workflows/ci.yml` добавлены `cargo test` (`verify-rust-core`) и `npm audit --omit=dev --audit-level=high`.
  - Расширены тесты: 50-итерационный фаззинг коммутативности/ассоциативности CRDT, бенчмарк `10 000` строк + ReDoS-проверка `TerminalSyntaxHighlighter`, round-trip тест `exportHostsToOpenSshConfig` без утечки паролей, тест отзыва устройств/UTF-8 SFTP/rename и отдельный fail-closed тест `{ TERMINVOX_REQUIRE_AUTH=1, TERMINVOX_DISABLE_HOST_LOCAL=1, TERMINVOX_TRUST_PROXY=1 }`.

---

## 6. Усиления третьего раунда и верификация (`v2.6.0`)

- **Криптография, CRDT и OpenSSH (`@terminvox/core`, `useTerminvoxStore`)**:
  - В `unwrapVaultKeyForMember()` добавлена проверка `wrapped.version` и отклонение вырожденного (all-zero) X25519 публичного ключа; облачный `syncNow` использует неизменяемый `v2` AAD `${vaultId}:${recordId}:v2`.
  - В `mergeVaultSnapshots` и HLC используется детерминированный `canonicalJson()` для стабильного разрешения конфликтов; добавлен guard блокировки/диска в `persistSnapshot()` и очистка секретов в памяти при `loginAccount` / `lockVault`.
  - Исправлен импорт `sshConfig.ts` (многосекционный `Port 22` и защита от инъекции аргументов `#`/`!`/`-`).
- **Шлюз и протокол (`@terminvox/gateway`, `@terminvox/transport`)**:
  - Уточнён `resolveClientIp()` при `TERMINVOX_TRUST_PROXY=1` (чтение крайнего правого доверенного значения `X-Forwarded-For`), единый быстрый ответ `OPTIONS 204`, пропуск чтения тела на `HEAD` статики, проверка WS-авторизации, членства `multiplayer-stdin` и владения `sessionOwners`, лимит тела `24 MiB` на `/api/sftp/write` для base64 загрузок до 15 МБ и партиционированный `syncStore`.
  - В `WsBridgeTransport` устранены гонки статуса соединения (`ws-status`) и переподключения.
- **Rust Tauri Core (`src-tauri/src/lib.rs`) и доступность UI (`@terminvox/desktop`)**:
  - Проверка `symlink_metadata` перед чтением/операциями, монотонный `NEXT_TEMP_SEQ` и зачистка `TERMINVOX_*` переменных окружения при запуске дочернего PTY-шелла (`12` тестов `cargo test`).
  - Контрастность WCAG AA подтверждена автотестами (`themeAndStore.test.ts`) на всех `63` встроенных темах, а `npm run unslop` и `npm audit --omit=dev --audit-level=high` подтверждают отсутствие уязвимостей и визуальных антипаттернов.

---

## 7. Надёжность, оптимизация и E2E-верификация (`v2.7.0`)

- **Защита от утечек и зависаний (`@terminvox/gateway`)**:
  - Устранена утечка счётчика `latestGeneration` в `sshManager.ts` через `inFlightConnects` + `finally`.
  - В `sftpManager.ts` добавлен `60s` idle-таймаут потока `writeBufferToStream` с защитой от двойного завершения и безопасный выбор `lstat` при удалении симлинков при сохранении разрешения `isDirectory` для листинга.
  - Полная проверка loopback (`127.0.0.0/8`, `::1`, `::ffff:127.0.0.0/8`) в `probeSingleHost`, `404` для неизвестных `sessionId` и явные ошибки `multiplayer-error` в WS.
- **Стойкость клиента и конфиденциальность (`@terminvox/desktop`, `@terminvox/cli`)**:
  - Защита от «призрачных» сессий при закрытии вкладки во время установления соединения, маршрутизация вставки `TouchTerminalBar` через `DangerousPasteDialog`, подтверждение удаления вьюшек и несохранённых правок в `RemoteFileEditorModal`.
  - Маскирование пароля в TTY raw-mode без эха в `tvx` и строгая валидация `--out` в `keygen`.
- **Верификация `v2.7.0`**:
  - Юнит/интеграционные тесты: `packages/core` (`20`), `packages/transport` (`8`), `services/gateway` (`14`), `apps/desktop` (`17`), `apps/cli` (`6`) и Rust `cargo test` (`14`).
  - Воспроизводимый E2E-прогон `npm run test:e2e` (`scripts/e2e-playwright.mjs`) на `1440×900` и `390×844` с `0` ошибок консоли, а также `npm run unslop` и `npm audit --omit=dev --audit-level=high` (`0` уязвимостей).

---

## 8. Усиления четвертого этапа (`v2.8.0`)

- **Защита многошагового JumpHost и WS-авторизации (`types.ts`, `wsTransport.ts`, `useTerminvoxStore.ts`)**:
  - Устранена слепая доверчивость бастионным хостам в `buildSshHostConnectPayload()`: для каждого хопа (глубиной до 3, с пропуском `deleted` и защитой от циклов) принудительно передаётся `expectedFingerprintSha256` и `trustOnFirstUse: false` при наличии записи в `knownHosts`.
  - В `WsBridgeTransport` устранена шторм-петля реконнекта при отзыве токена (`4001`/`4008`/`auth-error`), а клиентский стор немедленно затирает недействительный токен.
- **Шлюз, Rust и аудит (`server.ts`, `lib.rs`, `SettingsAccountModal.tsx`)**:
  - `POST /api/audit` ограничен rate-limit `60/min`; на сервере фиксируются `sftp.delete`, `tunnel.start`, `key.copy_id`, `multiexec.run`; при закрытии сессии удаляются активные комнаты мультиплеера; сохраняется заголовок `Vary: Origin, Accept-Encoding` при gzip-сжатии статики.
  - Экспорт аудита `.csv` защищён от CSV formula injection (`=`, `+`, `-`, `@`); `read_local_ssh_config_bounded` проверяет обычный файл и лимит `2 MiB`.
- **Верификация `v2.8.0`–`v2.8.1`**:
  - В `v2.8.1` добавлена SSRF-проверка `assertAllowedSshTarget()` крайнего внешнего SSH/JumpHost/Proxy-адреса (DNS + loopback + cloud metadata) во всех 4 SSH-эндпоинтах в режиме `TERMINVOX_DISABLE_HOST_LOCAL=1`.
  - Юнит/интеграционные тесты: `packages/core` (`20`), `packages/transport` (`9`), `services/gateway` (`15`), `apps/desktop` (`24`), `apps/cli` (`7`) и Rust `cargo test` (`15`), а также расширенный прогон `npm run test:e2e`, `npm run unslop` и `npm audit --omit=dev --audit-level=high`.

---

## 9. Усиления пятого этапа и верификация (`v2.9.0`)

- **Криптография и валидация данных (`@terminvox/core`):**
  - Защита `deriveMasterKey` / `deriveMasterKeyAsync` (`MAX_SCRYPT_N = 1 << 20`, проверка степени двойки `isValidScryptN`, constant-time `isAllZeroBytes`, зачистка `privBytes` в `finally`), проверка small-order X25519 ключей, санитизация токенов OpenSSH-экспорта и `EnvVarsSchema` (`max 128`).
  - Синхронный pure-JS `computeOpenSshPubKeyFingerprint` (`@noble/hashes/sha256`, работает по HTTP/HTTPS/Tauri) и `detectPrivateKeyAlgorithm` (`openssh-key-v1\0`).
- **Канонический SSRF-щит и усиление шлюза (`@terminvox/gateway`, Docker):**
  - Новый модуль `netSecurity.ts`: 8-сегментный парсер IPv6/IPv4 (IPv4-mapped, NAT64, `6to4`, Teredo, `fe80::/10`, `fec0::/10`, `0.0.0.0/8`, `fd00:0ec2::254`, `*.localhost`), fail-closed DNS-пиннинг (`connectAddress`) и запрет клиентского `connectAddress`.
  - `Dockerfile` и `docker-compose.yml`: `TERMINVOX_REQUIRE_AUTH=1` и привязка `127.0.0.1:47821` по умолчанию, `init: true`, изоляция сбойных файлов и квоты в `SyncStore`, защита от спуфинга `X-Real-IP`, потоковый SFTP (`<= 512 MiB`, `nosniff`, `attachment`), rate-limits на все критичные маршруты, `WS` client cap `256` и `ping`/`pong` heartbeat.
  - Надёжность: фикс `ssh2` `WriteStream` (`close` вместо подавляемого `finish`), `realpath`-защита от self-overwrite в `Remote ↔ Remote`, атомарный `downloadLocal`, `createCrLfNormalizer()`, `atomicFs` `0o700`/`wx`/`sync()`, лимит `128` соединений на туннель и очистка ресурсов при выходе последнего сеанса пользователя.
- **CLI, UI, WCAG AA и мобильная безопасность (`@terminvox/cli`, `@terminvox/desktop`, Rust, CI):**
  - `tvx keygen --out`: запрет перезаписи без `--force`, запись `0600`/`0644`, скрытие `privateKeyPem` в `--json` без `--show-private`; усилен `stripAnsiControls` (C0/C1/OSC/DCS/CSI) и `resolvePasswordArg`.
  - Desktop: усиленный `csvSafeCell` (пробелы/переводы строк перед `=+-@`) + UTF-8 BOM, подтверждение незашифрованного `Plain (.json)` экспорта, PROD/destructive диалог подтверждения в MultiExec, dry-run предпросмотр восстановления бэкапа, полная очистка импортируемого PEM/passphrase при закрытии модалки Keychain, `Broadcast Safety Bar` и `16`-парная матрица WCAG AA на всех `63` темах (`--tvx-on-danger: #ffffff`).
  - Rust & CI/Mobile: устранены 4 замечания `cargo clippy --all-targets -- -D warnings`, добавлен `clippy` + `concurrency` + `timeout-minutes` в `ci.yml`; iOS переведён на `NSAllowsLocalNetworking`, Android — на `network_security_config.xml` без глобального `usesCleartextTraffic="true"`.
- **Верификация `v2.9.0`:**
  - `typecheck`: `0` ошибок (все 5 workspaces); `npm audit --omit=dev --audit-level=high`: `0 vulnerabilities`; `npm run unslop`: `0` находок в `34` файлах.
  - Тесты: `@terminvox/core` (`23/23`), `@terminvox/transport` (`10/10`), `@terminvox/gateway` (`18/18`), `@terminvox/desktop` (`33/33`), `@terminvox/cli` (`8/8`) — итого **92/92**; Rust `cargo clippy --all-targets -- -D warnings` (`0` замечаний) и `cargo test` (**16/16**).
  - Расширенный `npm run test:e2e` (`1440×900` и `390×844` на всех 6 разделах): пройден с `0` ошибок консоли/страницы и чистым stderr шлюза.

---

## 10. Усиления шестого этапа и верификация (`v2.10.0`)

- **Auth-Required / Offline E2EE Fallback (`wsTransport.ts`, `useTerminvoxStore.ts`):** при `TERMINVOX_REQUIRE_AUTH=1` клиент проверяет `health()` до открытия WebSocket и защищённых REST-вызовов, а локально зашифрованный сейф сохраняется/разблокируется через `ENCRYPTED_LOCAL_VAULT_KEY` без отправки паролей и без ошибок `401` при старте.
- **Экспорт хостов CSV без секретов (`textHelpers.ts`, `HostsVaultView.tsx`):** функция `exportHostsToCsv()` формирует UTF-8 BOM CSV с нейтрализацией CSV formula injection (`=`, `+`, `-`, `@`, пробелы/переводы строк) и полностью исключает пароли, passphrase и приватные ключи.
- **Наблюдаемость и проверка продакшена (`server.ts`, `scripts/smoke-prod.mjs`):**
  - `GET /api/metrics` защищён Bearer-аутентификацией при `TERMINVOX_REQUIRE_AUTH=1`.
  - Входящий `X-Request-Id` принимается только по строгому шаблону `^[A-Za-z0-9._-]{1,64}$`, иначе генерируется UUID v4.
  - `TERMINVOX_LOG_JSON=1` пишет структурированные access-логи без query-строк, токенов и тел запросов.
  - `npm run smoke:prod` (`scripts/smoke-prod.mjs`) проверяет `/`, заголовки CSP/HSTS, эхо `X-Request-Id` на `/api/health`, `401`-затвор `/api/metrics` и отклонение невалидного WS-токена (`4001`/`4008`/`401`).
- **Декомпозиция критических путей (`store/`, `gateway/src/`, `sftp/`, `hosts/`, `settings/`, `terminal/`):** выделены `splitTree.ts`, `sessionBuffer.ts`, `vaultStorage.ts`, `httpUtils.ts`, `voxAi.ts`, `hostProbe.ts`, `staticServer.ts`, `version.ts`, `SftpActionModals.tsx`, `SettingsThemesTab.tsx`, `SettingsAiTab.tsx`, `HostGroupModals.tsx`, `HostGroupSidebar.tsx` и `TerminalTabBar.tsx` с отдельными юнит-тестами.
- **Сериализация `SyncStore`, защита SPA-статики и откаты (`syncStore.ts`, `tunnelManager.ts`, `authManager.ts`, `staticServer.ts`):**
  - `SyncStore.enqueueOp()` сериализует `pushEnvelope` и `appendAudit` по ключу без TOCTOU-гонок и без unhandled rejections.
  - `staticServer.ts` выполняет `realpath`-проверку не только для прямых файлов, но и для fallback `index.html`, добавляет `Vary: Accept-Encoding` до веток `304`/`HEAD`/gzip и убирает `Content-Length` при `304` (RFC 9110 `If-None-Match` списки).
  - `TunnelManager` вызывает `unref()` на таймерах `-R`/`-D` и освобождает счётчик соединений по `once("close")`; `AuthManager` логирует non-`ENOENT` ошибки загрузки и откатывает вытесненные сессии при сбое сохранения.
- **Безопасность клиентского стора, OpenSSH `SetEnv` и CLI CSV (`useTerminvoxStore.ts`, `sshConfig.ts`, `tvx.ts`):**
  - `unlockVault` защищён от параллельного double-submit (`unlockInFlight`) и затирает предыдущий `masterKey` через `zeroizeBytes()`; `deleteHost`/`batchDeleteHosts` останавливают активные туннели удалённых хостов и очищают `hostProbes`; `setSyncServerUrl` при смене origin сбрасывает `authUser`, `authDevices`, `auditLogs`, `activeTunnels` и `autoStartDoneKey`.
  - Импорт/экспорт `SetEnv` в `sshConfig.ts` проверяет ключи по `SSH_ENV_KEY_RE`, отвергает управляющие символы, ограничивает число переменных (`<= 128`) и безопасно квотирует значения при экспорте.
  - `tvx import-ssh-config --csv` нейтрализует формулы (`=`, `+`, `-`, `@`, `\t`, `\r`) с помощью `csvEscapeCell()`.
- **Усиление форм, ключей и Multiplayer (`HostEditorModal.tsx`, `KeychainSecurityView.tsx`, `textHelpers.ts`, `MultiplayerRoomView.tsx`):**
  - `parseEnvVarsText()` валидирует имена ключей (`ENV_KEY_RE`), запрещает управляющие символы, ограничивает длину значений (`<= 2048`) и количество переменных (`<= 128`); `HostEditorModal` явно очищает `password`/`envVarsText`/`importText` при закрытии окна.
  - `KeychainSecurityView` блокирует повторные отправки (`generatingKey`, `importingKey`, `copyingKeyId`), предупреждает о зависимостях при удалении `Identity` и ограничивает выгрузку `Скачать .pub` строго публичными ключами (`ssh-`/`ecdsa-`/`sk-`).
- **Верификация `v2.10.0`:**
  - `typecheck`: `0` ошибок (все 5 workspaces); `npm audit --omit=dev --audit-level=high`: `0 vulnerabilities`; `npm run unslop`: `0` находок в `44` файлах.
  - Тесты: `@terminvox/core` (`25/25`), `@terminvox/transport` (`11/11`), `@terminvox/gateway` (`29/29`), `@terminvox/desktop` (`47/47`), `@terminvox/cli` (`10/10`) — итого **122/122**; Rust `cargo clippy --all-targets -- -D warnings` (`0` замечаний) и `cargo test` (**17/17**).
  - Двухфазный `npm run test:e2e` (локальный + hardened Bastion): пройден с `0` ошибок консоли/страницы/HTTP.

---

## 11. Усиления седьмого этапа и верификация (`v2.10.1`)

- **Сниппеты и PowerShell (`template.ts`, `StarterPacksModal.tsx`, `SnippetsMultiExecView.tsx`):** фильтр `|ps` экранирует ASCII `'` и типографские одиночные кавычки PowerShell (`\u2018`, `\u2019`, `\u201a`, `\u201b`); выделена переиспользуемая `renderSnippetPartial()` для сохранения `{{host.*}}`; модалка библиотеки шаблонов вынесена в `StarterPacksModal.tsx`; добавлены re-entry блокировки `installingStarter` и `running`.
- **SSH/SFTP/LocalShell (`sshManager.ts`, `sftpManager.ts`, `localShellManager.ts`):** `sanitizeShellEnv` (`<= 128`, отбрасывание `CR`/`LF`/`NUL`), выравнивание `keepAliveSec` (`0..3600`), уничтожение `sockStream` при ошибке подключения, 3-ступенчатый `pipeline(upstream, limiter, ws)` с очисткой всех потоков по idle-таймауту, `assertValidLocalPath` в `listLocal`, изоляция устаревшего `stdout`/`stderr` по ссылке `session` и безопасная запись `safeWrite`.
- **TunnelManager и AuthManager (`tunnelManager.ts`, `authManager.ts`):** `try/catch` вокруг `client.forwardOut` (`-L`/`-D`) и записи SOCKS5, ограничение half-open сокетов `failSocks` (`finish` + `2s` guard), неблокирующий `stop()` (`2s`), фильтрация повреждённых/null записей в `users.json` и `auth-sessions.json`.
- **Транспорт и мобильный UI (`wsTransport.ts`, `SettingsAccountModal.tsx`, `SettingsAuditPanel.tsx`, `SettingsSecurityTab.tsx`, `app.css`):** отложенное открытие WS при смене origin до ответа `health()`, `unref()` таймеров, zero-extra-copy срез `ArrayBuffer` в `sftpUploadBlob()`, вынос `SettingsSecurityTab.tsx` (замена неопределённого токена `--tvx-surface-soft` → `--tvx-subtle`) и `SettingsAuditPanel.tsx` (защита от non-finite timestamp и busy-лок `Обновить`), блокировки `busy`/`revokingId`/`revokingOthers` в аккаунте, 2×2 мобильная сетка вкладок (`44px`, `@media (hover: hover)`) и регрессионный E2E-контроль.
- **Верификация:** `typecheck` exit `0`, **132/132 JS-тестов** (`core` `27/27`, `transport` `12/12`, `gateway` `36/36`, `desktop` `47/47`, `cli` `10/10`), `cargo clippy --all-targets -- -D warnings` (`0` замечаний), `cargo test` (**17/17**), `npm run build` exit `0`, `npm run unslop` (`0` находок в `47` файлах), `npm audit --omit=dev --audit-level=high` (`0 vulnerabilities`), двухфазный `npm run test:e2e` exit `0` (`0` ошибок консоли/страницы/HTTP).

---

## 12. Усиления восьмого этапа (`v2.11.0`)

- **Team Vaults E2EE (`teamStore.ts`, `teamRoutes.ts`, `teamVaultCrypto.ts`, `TeamVaultsPanel.tsx`):** нулевое разглашение через клиентские пары `X25519` + `Ed25519`, обёртка ключа сейфа `X25519 + HKDF-SHA256` (v2 KEM с привязкой `vaultId`), подпись конвертов `Ed25519`, проверка ролей (`connect-only` не может делать `push` → `403`), `409` на устаревший `keyVersion`, обязательная ротация `keyVersion + 1` при удалении участника (удалённый ключ больше не расшифровывает новые конверты) и `zeroizeBytes` в `finally`.
- **Отмена передач и SSRF/scope-изоляция SFTP (`sftpFolderTransfer.ts`, `sftpRoutes.ts`, `sessionsTunnelsRoutes.ts`):** `activeTransfers` проверяет владельца до отмены; рекурсивные операции пропускают симлинки и блокируют самовложение каталогов; `POST /api/pulse/fleet` проверяет `assertSessionAccess` и SSRF-лимиты на каждом хосте.
- **Проверка обновлений GitHub Releases (`updates/semver.ts`, `updateChecker.ts`, `UpdateCheckerCard.tsx`):** строгий allowlist HTTPS URL (`https://github.com/` и `https://objects.githubusercontent.com/`), валидация `TERMINVOX_UPDATE_REPO`, честное отключение неподписанного автообновления (`signedAutoUpdateSupported: false`) и исправленная классификация платформ (`darwin` проверяется до `win`).
- **Верификация:** `typecheck` exit `0`, `npm run build` exit `0`, **144/144 JS-тестов** (`core` `28/28`, `transport` `13/13`, `gateway` `39/39`, `desktop` `54/54`, `cli` `10/10`), `cargo clippy --all-targets -- -D warnings` (`0` замечаний), `cargo test` (**18/18**), `npm run unslop` (`0` находок в `69` файлах), `npm audit --omit=dev --audit-level=high` (`0 vulnerabilities`), двухфазный `npm run test:e2e` exit `0` (`0` ошибок консоли/страницы/HTTP).
