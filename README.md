# Terminvox (Терминвокс)

Кроссплатформенный SSH/SFTP-клиент и командный центр управления инфраструктурой с нулевым разглашением (Zero-Knowledge E2EE), построенный методом «чёрного ящика» как полный функциональный аналог Termius с открытой self-hosted синхронизацией.

## Архитектура (Hexagonal Monorepo)

- **`packages/core`** (`@terminvox/core`): доменные модели (Vaults, каскадное наследование групп, Hosts, Identities, Keys, Known Hosts, Tunnels, Snippets), E2EE криптография (`Scrypt` + `XChaCha20-Poly1305` + `X25519` + `Ed25519`), **54 цветовые темы** + импорт `.itermcolors`, парсеры `~/.ssh/config`, PuTTY `.reg` и Quick Connect, шаблонизатор сниппетов `{{var=default}}`, CRDT-синхронизация (HLC).
- **`packages/transport`** (`@terminvox/transport`): унифицированный порт `TerminvoxBackend` (`WsBridgeTransport` для Web/Desktop dev + `TauriTransport`).
- **`services/gateway`** (`@terminvox/gateway`): SSHv2-движок (`ssh2` — Ed25519/RSA/ECDSA, ProxyJump, Legacy KEX per-host, строгий Known Hosts MitM-протектор, `ssh-copy-id`, параллельный `MultiExec`, безагентная телеметрия `VoxPulse`), локальный шелл, двухпанельный SFTP (`Local ↔ Remote` и прямой `Remote A ↔ Remote B` стриминг, `chmod`, `sudo`), Port Forwarding (`-L`, `-R`, `-D SOCKS5`), OpenSSH-генератор ключей, `VoxSync` (E2EE) и Multiplayer-ретранслятор.
- **`apps/desktop`** (`@terminvox/desktop`): React 19 + **Glisse 1.0 (Apple Liquid Glass)** + **`xterm.js` (WebGL2)** + **CodeMirror 6** + Zustand + нативная обёртка Tauri v2 (`apps/desktop/src-tauri/`).
- **`apps/cli`** (`@terminvox/cli`): консольная утилита `tvx`.

## Быстрый старт (Desktop / Web Dev)

```bash
npm install
npm run dev
```

Приложение откроется на `http://127.0.0.1:5173`, локальный SSH/SFTP-шлюз — на `http://127.0.0.1:47821`.
Откройте палитру **`Ctrl+K` / `⌘K`** для быстрого подключения, поиска хостов, переключения туннелей и импорта `~/.ssh/config`.

## Self-Hosted E2EE Sync & Web Gateway

```bash
docker compose up -d
```

Затем укажите `http://<your-server>:47821` в разделе **Ключи → VoxSync**.

## Нативная сборка Tauri v2 (Windows / macOS / Linux / iOS / Android)

Если на Windows ещё не установлены C++ Build Tools для `x86_64-pc-windows-msvc`, установите их одной командой от имени администратора:

```powershell
winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --accept-package-agreements --accept-source-agreements --override "--passive --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

## Проверки качества

```bash
npm run typecheck
npm run build
npm run test
npm run unslop
```
