# Архитектура и API Terminvox (`v2.11.0`)

## 1. Общая гексагональная архитектура

```
┌───────────────────────────────────────────────────────────────────────────┐
│                         Клиентский слой (UI / CLI)                        │
│  apps/desktop (React 19 + Glisse + xterm.js WebGL2 + CodeMirror 6 + PWA)  │
│  apps/cli     (tvx CLI)                                                   │
└───────────────────────────────┬───────────────────────────────────────────┘
                                │  @terminvox/transport (TerminvoxBackend)
               ┌────────────────┴────────────────┐
               ▼                                 ▼
┌──────────────────────────────┐  ┌─────────────────────────────────────────┐
│ WebSocket / HTTP Bridge      │  │ Нативный Tauri v2 (apps/desktop/src-tauri)│
│ WsBridgeTransport            │  │ Rust + portable-pty (ConPTY / POSIX PTY)│
│ Bearer Token + WS Frame Auth │  │ Desktop PTY + Android/iOS Mobile Shell  │
└──────────────┬───────────────┘  └─────────────────────────────────────────┘
               ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                @terminvox/gateway (services/gateway/src/server.ts)        │
│  AuthManager · SyncStore · SshManager · SftpManager · TunnelManager       │
│  LocalShellManager · Static SPA Host (apps/desktop/dist)                  │
└──────────────┬────────────────────────────────────────────────────────────┘
               ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                        @terminvox/core (packages/core)                    │
│  VaultSnapshotSchema · E2EE (XChaCha20-Poly1305, X25519, Ed25519, Scrypt) │
│  63 Themes (O(1) Lookup) · OpenSSH/PuTTY · HLC CRDT · Snippets · UUIDv4   │
└───────────────────────────────────────────────────────────────────────────┘
```

Подробный справочник по внутреннему устройству каждого пакета приведён в [MODULES_REFERENCE.md](MODULES_REFERENCE.md).

---

## 2. Жизненный цикл клиентского состояния (`useTerminvoxStore`)

```
Booting ──(найден vault.enc.json)──────────────▶ Locked ──(unlockVault)──▶ Ready ("hosts")
   │                                                                          ▲
   └──(нет сейфа и onboarding_done !== "1")──▶ Onboarding (3 шага) ───────────┘
```

- **Отсутствие несанкционированных окон:** при старте открывается инвентарь **«Хосты»** (`HostsVaultView`). Каждый клик по серверу или «Локальный шелл» создаёт новую вкладку (`WorkspaceTab`); разделение экрана (`SplitNode`) выполняется только по явному действию пользователя.
- **Устойчивая загрузка (`bootstrap`):** ошибки сети, недоступность шлюза или блокировка `Mixed Content` (`HTTPS → ws://`) не останавливают экран инициализации и переводят UI в локальный/онбординг-режим с диагностическим статусом.
- **Безопасная работа на `http://<IP>` и `https://`:** ID сущностей генерируются через `randomUuid()` (`@terminvox/core`, с fallback на `crypto.getRandomValues`), копирование ключей имеет DOM-fallback без `navigator.clipboard`.
- **Каскадное наследование (`resolveEffectiveHostConfig`):** группа-корень → дочерняя группа → `HostConfig` → `IdentityRecord` → `SshKeyRecord` (игнорирует удалённые записи, отслеживает источник каждого поля в `inheritedFrom`).
- **Адаптивность:** единый responsive layout (`useIsMobile`, `<= 768px`) с мобильной навигацией, карточками и панелью терминальных клавиш (`TouchTerminalBar`).

---

## 3. REST API и WebSocket-протокол (`@terminvox/gateway`)

### Авторизация и аудит
| Метод | Путь | Описание |
|---|---|---|
| `GET` / `HEAD` | `/api/health` | Статус шлюза, версия `2.11.0`, платформа, флаг `hostLocalDisabled`, флаг `authRequired`, заголовок `X-Request-Id`, `Cache-Control: no-store` |
| `GET` | `/api/metrics` | Метрики рантайма (`uptimeSec`, `scopeSessions`, `activeTunnels`, `wsClients`, `memoryRssMb`, `nodeVersion`), защищён Bearer-аутентификацией при `TERMINVOX_REQUIRE_AUTH=1` |
| `GET` | `/api/updates/latest` | Проверка последнего релиза GitHub (`Genolium/terminvox` или `TERMINVOX_UPDATE_REPO`), кэш 15 мин, фильтрация URL и `signedAutoUpdateSupported: false` |
| `POST` | `/api/auth/register` | Регистрация (`email`, `password`, `displayName`, `deviceName`) с защитой от дублирующих гонок и rate limit |
| `POST` | `/api/auth/login` | Вход (`email`, `password` <= 512 символов) + rate limit 10 попыток/мин (`TERMINVOX_TRUST_PROXY=1` учитывает `X-Forwarded-For`) |
| `GET` | `/api/auth/me` | Текущий профиль и список активных устройств (`DeviceSessionInfo` с `id`, `Bearer`) |
| `POST` | `/api/auth/logout` | Отзыв токена текущей сессии и разрыв связанных WS |
| `POST` | `/api/auth/logout-all` | Отзыв всех прочих активных сессий устройств (кроме текущей) |
| `DELETE` | `/api/auth/sessions/:sessionId` | Точечный отзыв конкретной сессии устройства по `id` |
| `GET` / `POST` | `/api/audit` | Журнал событий подключений и авторизации (до 200 записей на пользователя, очистка управляющих символов) |

### Сейф и CRDT-синхронизация (изолированы по `userId` или `"local"`)
| Метод | Путь | Описание |
|---|---|---|
| `GET` / `PUT` / `DELETE` | `/api/vault` | Чтение, сохранение (с валидацией `saltB64`/`blob`) и сброс зашифрованного блоба `StoredVaultPayload` (до 10 МБ) |
| `POST` | `/api/sync/:vaultId/push` | Публикация зашифрованного конверта `SyncEnvelope` |
| `GET` | `/api/sync/:vaultId/pull?since=N` | Получение пропущенных ревизий E2EE |
| `PUT` | `/api/team/keys` | Регистрация клиентских публичных ключей `X25519` и `Ed25519` пользователя |
| `GET` | `/api/team/users/lookup?email=...` | Поиск публичных ключей участника для приглашения в командный сейф |
| `GET` / `POST` | `/api/team/vaults` | Список доступных командных сейфов и создание нового (`ownerWrappedKey`, подписанный `initialEnvelope`) |
| `POST` | `/api/team/vaults/:id/members` | Приглашение участника (`owner`/`admin`/`editor`/`connect-only`) с `X25519`-обёрткой ключа |
| `DELETE` | `/api/team/vaults/:id/members/:uid` | Удаление участника с обязательной ротацией `keyVersion + 1`, новыми `wrappedKeysByUserId` и подписанным конвертом |
| `POST` | `/api/team/vaults/:id/push` | Публикация подписанного `Ed25519` конверта командного сейфа (`connect-only` → `403`, устаревший `keyVersion` → `409`) |
| `DELETE` | `/api/team/vaults/:id` | Удаление командного сейфа владельцем (`owner`) |

### SSH, SFTP, Туннели, Ключи и Multiplayer
| Метод | Путь | Описание |
|---|---|---|
| `POST` | `/api/hosts/probe` | Пакетный неблокирующий TCP-пробник доступности и RTT указанных хостов/портов |
| `POST` | `/api/sessions/ssh` | Подключение SSHv2 (ProxyJump до 3 хопов, TOFU/MitM fingerprint check, Legacy KEX) |
| `POST` | `/api/sessions/local` | Запуск локальной консоли (отключается при `TERMINVOX_DISABLE_HOST_LOCAL=1`) |
| `DELETE` | `/api/sessions/:id` | Закрытие сессии (проверяет владение `sessionOwners`) |
| `POST` | `/api/sftp/list`, `read`, `write`, `mkdir`, `delete`, `rename`, `chmod`, `remote-to-remote` | Полный набор операций SFTP (`read` поддерживает `encoding: "utf8" \| "base64"`, валидация путей, `write` принимает JSON до `24 MiB` для файлов до `15 МБ`, защита от симлинков; на Desktop локальная панель работает через нативный Rust IPC `list_local_fs` / `mkdir_local_fs` / `read_local_file_base64` / `write_local_file_base64`) |
| `POST` | `/api/sftp/upload-dir-local`, `download-dir-local`, `transfer-dir-remote`, `transfers/cancel` | Рекурсивная передача каталогов `Local ↔ Remote` и `Remote ↔ Remote` (пропуск симлинков, защита от самовложения) и отмена активных передач (`activeTransfers`, HTTP `499`) |
| `GET` / `POST` | `/api/sftp/download-stream`, `/api/sftp/upload-stream` | Потоковая передача файлов до `512 MiB` (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `pipeline`, контроль квот/ошибок и очистка при обрыве соединения) |
| `GET` / `POST` / `DELETE` | `/api/tunnels`, `/api/tunnels/start`, `/api/tunnels/:id` | Проброс портов `-L`, `-R` и RFC 1928 `-D SOCKS5` с изоляцией владельцев (`tunnelOwners`) |
| `POST` | `/api/keys/generate`, `/api/keys/copy-id` | Генерация `Ed25519`/`RSA`/`ECDSA` (валидация алгоритма) и безопасный `ssh-copy-id` |
| `POST` | `/api/multiexec` | Параллельный запуск команды на группе серверов |
| `GET` / `POST` | `/api/pulse/:sessionId`, `/api/pulse/fleet` | Безагентная телеметрия CPU/RAM/Disk/LoadAvg/Uptime/Docker (`VoxPulse` для одной сессии и параллельный опрос флота до 25 хостов, concurrency 5) |
| `POST` | `/api/multiplayer/rooms` | Создание комнаты трансляции (`read-only` / `read-write`) |
| `POST` | `/api/ai/command` | Генерация shell-команды через `Ollama` / `Gemini` / `OpenAI` (SSRF-фильтр) или офлайн-фолбэк |

### WebSocket `/ws`
Клиентские фреймы:
- `{"type":"auth","token":"tvx_..."}` — авторизация сокета (без передачи токена в URL; сервер отвечает `{"type":"auth-ok"}` или закрывает сокет при отзыве сессии).
- `{"type":"stdin","sessionId":"...","data":"..."}` — ввод в терминал (проверяет `sessionOwners`).
- `{"type":"resize","sessionId":"...","cols":120,"rows":34}` — изменение PTY (`1..500 × 1..200`).
- `{"type":"multiplayer-join","roomId":"vox_..."}` / `{"type":"multiplayer-leave","roomId":"vox_..."}` / `{"type":"multiplayer-stdin","roomId":"vox_...","data":"..."}` (ввод принимается только от подписанного участника при `mode: "read-write"`).
- `{"type":"ping"}` — heartbeat keep-alive (сервер отвечает `{"type":"pong"}`, клиент держит watchdog 25s/55s).

Серверные события: `data`, `exit`, `error`, `transfer`, `pong`, `sync-update`, `multiplayer-meta`, `multiplayer-data`, `multiplayer-error`.

Дополнительно в `v2.7.0`–`v2.10.1`:
- `netSecurity.ts` выполняет канонический разбор IPv6/IPv4 (включая IPv4-mapped, NAT64, `6to4`, Teredo, `fe80::/10`, `0.0.0.0/8`, `fd00:0ec2::254`, `*.localhost`) и пиннинг проверенного DNS IP (`connectAddress`) на всех 4 SSH-эндпоинтах (`assertAllowedSshTarget`).
- `Dockerfile` и `docker-compose.yml` по умолчанию включают `TERMINVOX_REQUIRE_AUTH=1` и привязывают порт к `127.0.0.1:47821`.
- Квоты и лимиты: WS client cap `256`, `SyncStore` (`MAX_VAULTS_PER_SCOPE = 64`, `MAX_ROOMS_PER_SCOPE = 16`, изоляция повреждённых файлов), route rate limits (`/api/sessions/ssh` `60/min`, `/api/multiexec` `20/min`, `/api/keys/copy-id` `20/min`, `/api/multiplayer/rooms` `30/min`, `POST /api/audit` `60/min`).
- `broadcastEvent()` маршрутизирует события за `O(1)` через индекс `clientsByScope`.
- Отдача статических файлов объединена в один `stat` с асинхронным сжатием `gzip`, сохранением заголовка `Vary: Origin, Accept-Encoding`, слабым `ETag` (`304`), `realpath`-проверкой симлинков и пропуском тела для `HEAD`.
- `SshJumpHostConfig` поддерживает рекурсивные JumpHost-цепочки до 3 переходов с проверкой отпечатков `knownHosts` на каждом уровне.
- **Наблюдаемость (`server.ts`):** валидация/генерация `X-Request-Id` (`^[A-Za-z0-9._-]{1,64}$`, экспонируется через `Access-Control-Expose-Headers`), опциональное структурированное JSON-логирование запросов при `TERMINVOX_LOG_JSON=1` (без query, токенов и тел) и read-only smoke-проверка продакшена `scripts/smoke-prod.mjs`.
- **Декомпозиция модулей (Sprints 9–14):**
  - Gateway: `httpUtils.ts` (`HttpError`, `readBoundedText`, `assertValidEndpointUrl`), `voxAi.ts` (`normalizeVoxAiEndpoint`, `parseSafeAiJson`, `resolveVoxAi`), `hostProbe.ts` (`stripClientConnectAddress`, `assertAllowedSshTarget`, `probeSingleHost`), `staticServer.ts` (SPA-хостинг, RFC `If-None-Match` `304`, `realpath`-защита fallback, `Vary: Accept-Encoding`), `version.ts` (`APP_VERSION` из корневого `package.json`), сериализация `SyncStore.enqueueOp()`.
  - Desktop Store: `splitTree.ts`, `sessionBuffer.ts`, `vaultStorage.ts` (полный реэкспорт через `useTerminvoxStore.ts`, коалесцинг `unlockVault`, очистка ресурсов удалённых хостов, cross-origin reset).
  - UI-модули: `components/sftp/{sftpUtils,SftpActionModals}.tsx`, `components/settings/{SettingsThemesTab,SettingsAiTab}.tsx`, `components/hosts/{HostGroupModals,HostGroupSidebar}.tsx`, `components/terminal/TerminalTabBar.tsx`.
