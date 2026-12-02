# Аудит надёжности и безопасности Terminvox (`v2.1.0`)

Документ фиксирует результаты помодульного аудита всех 5 рабочих пространств (`@terminvox/core`, `@terminvox/transport`, `@terminvox/gateway`, `@terminvox/desktop`, `src-tauri`) на гонки состояний, утечки ресурсов, необработанные исключения, проблемы с кодировками/часовыми поясами и уязвимости OWASP Top 10.

---

## 1. Аудит зависимостей (`npm audit`)

- **До исправления:** 4 уязвимости (`tinypool` critical — prototype pollution RCE, `@vitest/mocker` moderate, `zod <4.6.6` high — DoS при валидации коллекций).
- **Исправление:** обновлены `zod@^4.6.7` и `vitest@^5.1.2` во всех workspace-манифестах, `z.record(k, v)` приведён к совместимости с Zod v4, тесты переведены на `vitest run src`.
- **Итог:** `npm audit` возвращает **`0 vulnerabilities`**.

---

## 2. Помодульный разбор найденных и устранённых дефектов

### Модуль 1: `@terminvox/core` (`packages/core/`)

| Категория | Файл | Найденная проблема | Внесённое исправление |
|---|---|---|---|
| **Производительность / DoS** | `crypto/e2ee.ts` | Посимвольная конкатенация в `toBase64()` (`O(N^2)`) вызывала тормоза на крупных бинарных файлах | Переписано на чанкование по `8192` байт (`O(N)`) |
| **Защита секретов в RAM** | `crypto/e2ee.ts` | Эфемерные приватные ключи X25519, общие секреты HKDF и открытый текст при расшифровке оставались в буферах | Добавлен `zeroizeBytes()`, вызов в `finally` во всех крипто-функциях; валидация длины nonce (24 байта) и версии конверта |
| **Prototype Pollution / Deserialization** | `models/vault.ts` | `JSON.parse()` внутри `decryptPayload` не фильтровал ключи `__proto__`, `constructor`, `prototype`, отсутствовала runtime-схема всего снапшота | Добавлены `parseSafeJson()` с reviver-фильтром и `VaultSnapshotSchema` с верхними лимитами размеров коллекций |
| **Необработанное исключение** | `importers/sshConfig.ts` | `decodeURIComponent()` в `parsePuttyReg()` падал с `URIError`, если имя сессии PuTTY содержало одиночный знак `%` | Обёрнуто в `safeDecodeUriComponent()` с безопасным откатом к исходной строке |
| **Кодировка / IPv6 / Комментарии** | `importers/sshConfig.ts` | `#` внутри кавычек обрезался как комментарий; адреса в квадратных скобках `[2001:db8::1]:2222` не парсились | Добавлены `stripUnquotedComment()` и `splitHostAndPort()` с поддержкой IPv6 |
| **Гонка состояний RegExp** | `snippets/template.ts` | Общий модульный `PARAM_RE` с флагом `/g` разделял мутабельный `lastIndex` между вызовами | Переведено на `createParamRegex()` с новым инстансом на каждый вызов |
| **Часовые пояса / Дрейф часов** | `sync/crdt.ts` | Единственный клиент с часами далеко в будущем (`9999999999999`) навсегда блокировал продвижение физического времени HLC | Добавлен `MAX_FUTURE_DRIFT_MS = 5 мин` в `tickHlc()` и детерминированный выбор `defaultThemeId` по `maxVaultHlc` |
| **XSS / ReDoS** | `themes/termiusThemes.ts` | Отсутствовало ограничение размера XML `.itermcolors` и строгая проверка `#RRGGBB` | Лимит входного XML `512 КБ`, ограниченные квантификаторы и `sanitizeHexColor()` (`/^#[0-9A-Fa-f]{6}$/`) |

---

### Модуль 2: `@terminvox/transport` (`packages/transport/`)

| Категория | Файл | Найденная проблема | Внесённое исправление |
|---|---|---|---|
| **Утечка секрета (CWE-598)** | `wsTransport.ts` | Bearer-токен передавался в query-параметре URL `/ws?token=...` (оседал в access-логах прокси) | Убрана передача в URL; авторизация идёт первым WS-сообщением `{ type: "auth", token }` |
| **Утечка памяти / Зависания** | `wsTransport.ts` | Бесконечная очередь `pendingMessages` при офлайне; `fetch()` без таймаута; произвольный URL в `setBaseUrl` | Кольцевой буфер `pendingMessages` (`<= 256`), `AbortSignal.timeout(25_000)` и проверка схемы `http:`/`https:` |
| **Повреждение бинарников** | `types.ts`, `wsTransport.ts` | `sftpWriteFile` принимал только UTF-8 строку | Добавлен параметр `encoding?: "utf8" \| "base64"` |

---

### Модуль 3: `@terminvox/gateway` (`services/gateway/`)

| Категория | Файл | Найденная проблема | Внесённое исправление |
|---|---|---|---|
| **Гонка записи + права доступа** | `authManager.ts`, `syncStore.ts` | Одновременная запись `fs.writeFile` повреждала JSON; файлы создавались с дефолтными правами ОС; `scryptSync` блокировал event loop | Создан [atomicFs.ts](file:///d:/Projects/thereminvox-ssh/services/gateway/src/atomicFs.ts) (async-очередь + tmp + `rename` с режимом `0o600`), переход на async `scrypt`, добавлен Rate Limiter (`10` попыток / 60с → `429`) и TTL сессий 30 дней |
| **Кодировка UTF-8** | `sshManager.ts`, `localShellManager.ts` | Вызов `chunk.toString("utf8")` на каждом TCP-пакете рвал многобайтовые символы кириллицы/emoji (`U+FFFD`) | Заменено на потоковый `StringDecoder("utf8")` с вызовом `.end()` при закрытии |
| **Инъекция команд (CWE-78)** | `sshManager.ts`, `localShellManager.ts` | `copyPublicKey` экранировал только `'`; `localShellManager` не валидировал белый список шеллов | Введена строгая allowlist-проверка OpenSSH ключа regex `OPENSSH_PUBKEY_RE` и `ALLOWED_SHELLS` + проверка `cwd` |
| **Утечки сокетов / таймаутов** | `sshManager.ts`, `tunnelManager.ts`, `sftpManager.ts` | При таймауте `execSshCommand` поток не закрывался; `ssh2.sftp` не имел обработчика `.on("error")` (зависающий Promise в кэше); необработанные `ECONNRESET` в SOCKS5/туннелях роняли процесс | Полный cleanup потоков (`stream.destroy()`), `node:stream/promises` `pipeline()`, `.on("error")` на всех сокетах и `closeAll()` на shutdown |
| **Выход за границы буфера** | `tunnelManager.ts` | SOCKS5 парсер вызывал `readUInt16BE(offset)` без проверки полной длины фрагментированного TCP-пакета | Накопление буфера по стадиям + строгие проверки длины для IPv4 (`>=10`), Domain (`>=7+len`) и IPv6 (`>=22`) + таймаут 10с |
| **Path/Symlink/OOM SFTP** | `sftpManager.ts` | `delete()` мог рекурсивно зайти в симлинк; `sudo` временный файл создавался предсказуемо (`/tmp/.terminvox-edit-...`); `readRemoteFile` не имел лимита | `lstat` защита от симлинков, криптослучайный `/tmp/.tvx-<hex>` с `0o600` и удалением в `finally`, лимит чтения `5 МБ`, батчевый `stat` |
| **OWASP Web/API** | `server.ts` | `Access-Control-Allow-Origin: *` (CSWSH/CORS), нет лимита JSON тела (`OOM DoS`), нет проверки владения `sessionId` (IDOR), нет SSRF-проверки AI endpoint, нет CSP/Security Headers | Белый список `Origin` (`403` для посторонних), лимиты тела `2 МБ / 10 МБ` (`413`) и `400` на битый JSON, `sessionOwners` RBAC, блокировка `169.254.169.254`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `CSP` |

---

### Модуль 4 и 5: `@terminvox/desktop` & `src-tauri`

| Категория | Файл | Исправление |
|---|---|---|
| **Утечка секретов в RAM** | `useTerminvoxStore.ts` | При `lockVault()` и `resetLocalVault()` вызывается `zeroizeBytes(masterKey)` и сбрасывается открытый `snapshot` в памяти |
| **XSS / URI Scheme** | `TerminalWorkspace.tsx` | `WebLinksAddon` разрешает переход только по `http:` и `https:` с `noopener,noreferrer` |
| **Кодировка Drag-and-Drop** | `DualPaneSftpView.tsx` | Файлы читаются через `arrayBuffer()` → чанковый Base64 вместо `file.text()` |
| **Часовые пояса** | `SettingsAccountModal.tsx` | Журнал аудита форматируется с явной датой, временем и смещением часового пояса (`timeZoneName: "shortOffset"`) |
| **Оптимизация бандла** | `App.tsx`, `vite.config.ts` | Включён `React.lazy` + `<Suspense>` для тяжёлых экранов (`Terminal`, `SFTP`, `Settings`), разделены чанки `codemirror_core` и `codemirror_langs` (**0 предупреждений Vite > 500 КБ**) |
| **Нативный Rust ConPTY** | `src-tauri/src/lib.rs` | Добавлена пограничная буферизация неполных UTF-8 последовательностей между `read()` и сохранение `ChildKiller` для принудительного завершения процесса при `close_native_pty` |

---

## 3. Модель угроз Zero-Knowledge E2EE

1. Сервер **VoxSync / Gateway** хранит только `saltB64`, `nonceB64`, зашифрованный `ciphertextB64` (`XChaCha20-Poly1305`) и конверты аутентификации аккаунта (`scrypt` + 16-байтная случайная соль).
2. Мастер-пароль никогда не покидает клиентское устройство. Ключ `K_master = Scrypt(password, salt, N=16384..32768)` вычисляется локально и обнуляется при блокировке (`Lock`) или по таймеру простоя.
3. Целостность каждого объекта привязана к `AAD` (`terminvox-vault:v1` или `${vaultId}:${recordId}:${rev}`) — подмена конверта между ревизиями или сейфами отклоняется аутентифицированным тегом Poly1305.
