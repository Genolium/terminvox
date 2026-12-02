# Архитектура и API Terminvox (`v2.1.0`)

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
│ Bearer Token + WS Frame Auth │  │ open_native_pty / write / resize / close│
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
│  54 Themes + .itermcolors · OpenSSH/PuTTY Parsers · HLC CRDT · Snippets   │
└───────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Жизненный цикл клиентского состояния (`useTerminvoxStore`)

```
Booting ──(найден vault.enc.json)──────────────▶ Locked ──(unlockVault)──▶ Ready ("hosts")
   │                                                                          ▲
   └──(нет сейфа и onboarding_done !== "1")──▶ Onboarding (3 шага) ───────────┘
```

- **Отсутствие несанкционированных окон:** при старте открывается инвентарь **«Хосты»** (`HostsVaultView`). Каждый клик по серверу или «Локальный шелл» создаёт новую вкладку (`WorkspaceTab`); разделение экрана (`SplitNode`) выполняется только по явному действию пользователя.
- **Каскадное наследование (`resolveEffectiveHostConfig`):** группа-корень → дочерняя группа → `HostConfig` → `IdentityRecord` → `SshKeyRecord` (с отслеживанием источника каждого поля в `inheritedFrom`).

---

## 3. REST API и WebSocket-протокол (`@terminvox/gateway`)

### Авторизация и аудит
| Метод | Путь | Описание |
|---|---|---|
| `GET` | `/api/health` | Статус шлюза, версия `2.1.0`, платформа, флаг `hostLocalDisabled` |
| `POST` | `/api/auth/register` | Регистрация (`email`, `password`, `displayName`, `deviceName`) |
| `POST` | `/api/auth/login` | Вход (`email`, `password`) + rate limit 10 попыток/мин |
| `GET` | `/api/auth/me` | Текущий профиль и список активных устройств (`Bearer`) |
| `POST` | `/api/auth/logout` | Отзыв токена текущей сессии |
| `GET` / `POST` | `/api/audit` | Журнал событий подключений и авторизации (до 200 записей на пользователя) |

### Сейф и CRDT-синхронизация (изолированы по `userId` или `"local"`)
| Метод | Путь | Описание |
|---|---|---|
| `GET` / `PUT` / `DELETE` | `/api/vault` | Чтение, сохранение и сброс зашифрованного блоба `StoredVaultPayload` (до 10 МБ) |
| `POST` | `/api/sync/:vaultId/push` | Публикация зашифрованного конверта `SyncEnvelope` |
| `GET` | `/api/sync/:vaultId/pull?since=N` | Получение пропущенных ревизий E2EE |

### SSH, SFTP, Туннели, Ключи и Multiplayer
| Метод | Путь | Описание |
|---|---|---|
| `POST` | `/api/sessions/ssh` | Подключение SSHv2 (ProxyJump, TOFU/MitM fingerprint check, Legacy KEX) |
| `POST` | `/api/sessions/local` | Запуск локальной консоли (отключается при `TERMINVOX_DISABLE_HOST_LOCAL=1`) |
| `DELETE` | `/api/sessions/:id` | Закрытие сессии (проверяет владение `sessionOwners`) |
| `POST` | `/api/sftp/list`, `read`, `write`, `mkdir`, `delete`, `rename`, `chmod`, `remote-to-remote` | Полный набор операций SFTP (до 5 МБ на чтение в редактор, base64/utf8 на запись) |
| `GET` / `POST` / `DELETE` | `/api/tunnels`, `/api/tunnels/start`, `/api/tunnels/:id` | Проброс портов `-L`, `-R` и RFC 1928 `-D SOCKS5` |
| `POST` | `/api/keys/generate`, `/api/keys/copy-id` | Генерация `Ed25519`/`RSA`/`ECDSA` и безопасный `ssh-copy-id` |
| `POST` | `/api/multiexec` | Параллельный запуск команды на группе серверов |
| `GET` | `/api/pulse/:sessionId` | Безагентная телеметрия CPU/RAM/Disk/Uptime/Docker (`VoxPulse`) |
| `POST` | `/api/multiplayer/rooms` | Создание комнаты трансляции (`read-only` / `read-write`) |
| `POST` | `/api/ai/command` | Генерация shell-команды через `Ollama` / `Gemini` / `OpenAI` или офлайн-фолбэк |

### WebSocket `/ws`
Клиентские фреймы:
- `{"type":"auth","token":"tvx_..."}` — авторизация сокета (без передачи токена в URL).
- `{"type":"stdin","sessionId":"...","data":"..."}` — ввод в терминал.
- `{"type":"resize","sessionId":"...","cols":120,"rows":34}` — изменение PTY.
- `{"type":"multiplayer-join","roomId":"vox_..."}` / `multiplayer-stdin`.

Серверные события: `data`, `exit`, `error`, `transfer`, `sync-update`, `multiplayer-meta`, `multiplayer-data`.
