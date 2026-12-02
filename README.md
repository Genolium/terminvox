# Terminvox (Терминвокс) v2.0

Кроссплатформенный SSH/SFTP-клиент и командный центр управления инфраструктурой с нулевым разглашением (Zero-Knowledge E2EE), построенный методом «чёрного ящика» как полный функциональный аналог Termius с открытой self-hosted синхронизацией.

## Ключевые возможности v2.0

- **Чистый жизненный цикл без демо-данных**:
  - При первом запуске открывается пошаговый онбординг (`AuthOnboardingFlow`): вход/регистрация в `VoxSync` (Cloud или Self-Hosted URL) или **«Работать локально без аккаунта»**, настройка мастер-пароля `Scrypt + XChaCha20-Poly1305`, авто-обнаружение `~/.ssh/config`.
  - Главный экран после входа — **«Хосты»** (`HostsVaultView`) с каскадным наследованием групп, тегами, фильтрами окружений (`PROD / Staging / Dev`) и сохранёнными `Workspaces`.
- **Гибридная авторизация и изоляция сейфов (`VoxSync`)**:
  - Регистрация/вход (`scrypt`), список активных устройств, журнал аудита подключений (`GET /api/audit`), изоляция зашифрованных сейфов по `userId` на сервере и CRDT-слияние при переходе из локального режима в облако.
- **Терминал (`WorkspaceTabs` + явный `Split` + `.cast`)**:
  - Каждый клик по серверу или локальной консоли открывает новую вкладку в полосе вкладок (`WorkspaceTab`), а разделение экрана (`Сплит ⫿` / `Сплит ⊟` с перетаскиваемым разделителем `SplitResizer`) выполняется только по явному действию.
  - Интерактивный дозапрос пароля/ключа (`awaiting-credentials`), строгий TOFU / MitM-контроль отпечатков `SHA256`, защита от опасной многострочной вставки, запись сессий в формат **Asciinema `.cast`**, телеметрия `VoxPulse`, `VoxAI` (`Ctrl+I`) и живой **Multiplayer** (`/?room=vox_...`).
- **SFTP Pro (`DualPaneSftpView`)**:
  - Подключение к любому сохранённому серверу прямо из выпадающего списка, перетаскивание файлов с рабочего стола (`Drag & Drop`), прямой стриминг `Remote A ↔ Remote B`, визуальный `chmod`, встроенный редактор **CodeMirror 6** с `Diff`-превью и сохранением через `sudo`.
- **Web PWA & Mobile Touch UX**:
  - Веб-манифест (`manifest.webmanifest`) + адаптивная панель сенсорных клавиш терминала (`Esc`, `Tab`, залипающие `Ctrl`/`Alt`, стрелки, `A-`/`A+`) на экранах `<= 860px`.
- **Нативный Rust (`Tauri v2`) + CI/CD**:
  - Нативный `portable-pty` (`ConPTY` / POSIX PTY) в `apps/desktop/src-tauri/` и матричный релизный workflow `.github/workflows/release.yml` под **Windows (`.exe`/`.msi`)**, **macOS (`.dmg` Universal)** и **Linux (`.AppImage`/`.deb`)**.

## Архитектура (Hexagonal Monorepo)

- **`packages/core`** (`@terminvox/core`): доменные модели, каскадное наследование, E2EE (`Scrypt` + `XChaCha20-Poly1305` + `X25519` + `Ed25519`), 54 цветовые темы + `.itermcolors`, парсеры OpenSSH/PuTTY/Quick Connect, шаблонизатор сниппетов `{{var=default}}`, CRDT-синхронизация (HLC).
- **`packages/transport`** (`@terminvox/transport`): единый контракт `TerminvoxBackend` с поддержкой Bearer-авторизации и WebSocket-событий.
- **`services/gateway`** (`@terminvox/gateway`): SSHv2 (`ssh2`), SFTP, `-L/-R/-D SOCKS5` туннели, `AuthManager`, `SyncStore`, `MultiExec`, `VoxPulse`, `VoxAI` и Multiplayer-ретранслятор.
- **`apps/desktop`** (`@terminvox/desktop`): React 19 + **Glisse 1.0 (Apple Liquid Glass)** + **`xterm.js` (WebGL2)** + **CodeMirror 6** + Zustand + нативный Tauri v2 (`apps/desktop/src-tauri/`).
- **`apps/cli`** (`@terminvox/cli`): CLI `tvx` (`health`, `register`, `login`, `whoami`, `logout`, `audit`, `tunnels`, `keygen`, `import-ssh-config`, `parse`).

## Быстрый старт и проверки

```bash
npm install
npm run dev
```

Проверки качества:

```bash
npm run typecheck
npm run build
npm run test
npm run unslop
```

Нативная сборка бинарника Tauri на Windows (при установленных Visual Studio C++ Build Tools):

```powershell
cd apps/desktop/src-tauri
cargo build --release
```
