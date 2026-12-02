# Руководство по развёртыванию (Deployment Guide)

Terminvox поддерживает три сценария запуска в продакшене: **Web SPA (GitHub Pages)**, **Единый Self-Hosted сервер / Bastion (Docker)** и **Нативные Desktop-инсталляторы (`Tauri v2`)**.

---

## 1. Web-клиент на GitHub Pages (`https://genolium.github.io/terminvox/`)

Автоматически собирается и публикуется workflow [.github/workflows/deploy-pages.yml](file:///d:/Projects/thereminvox-ssh/.github/workflows/deploy-pages.yml) при каждом push в ветку `master`/`main`:
1. Проходит `npm run typecheck`, `npm run test`, `npm run build` с `VITE_BASE_PATH=/terminvox/`.
2. Загружает `apps/desktop/dist` в окружение `github-pages`.
3. Пользователь в браузере открывает приложение с нулевым разглашением: расшифровка сейфа идёт локально, а в качестве адреса шлюза (`VoxSync` / `WebSSH`) можно указать локальный движок (`http://127.0.0.1:47821`) или корпоративный Docker-бастион.

---

## 2. Единый Self-Hosted Web + Sync/SSH Gateway (Docker)

[services/gateway/Dockerfile](file:///d:/Projects/thereminvox-ssh/services/gateway/Dockerfile) собирает фронтенд (`apps/desktop/dist`) и бэкенд (`@terminvox/gateway`) в один непривилегированный контейнер (`USER node`):

```bash
docker compose up -d --build
```

Ключевые переменные окружения в [docker-compose.yml](file:///d:/Projects/thereminvox-ssh/docker-compose.yml):
- `HOST=0.0.0.0`, `PORT=47821`
- `TERMINVOX_DATA_DIR=/data` — том с зашифрованными сейфами, аккаунтами и журналом аудита (`chmod 0600`).
- `TERMINVOX_DISABLE_HOST_LOCAL=1` — **обязательно для общего сервера**: отключает локальный шелл и доступ к файловой системе самого контейнера, оставляя только SSH/SFTP к целевым серверам и E2EE-синхронизацию.
- `TERMINVOX_ALLOWED_ORIGINS=https://ssh.example.com` — белый список доменов для CORS и WebSocket CSWSH.

### Пример Nginx Reverse Proxy (TLS + WebSocket `/ws`)

```nginx
server {
    listen 443 ssl http2;
    server_name ssh.example.com;

    location / {
        proxy_pass http://127.0.0.1:47821;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        client_max_body_size 12m;
    }
}
```

---

## 3. Нативные Desktop-приложения (Windows / macOS / Linux)

### Локальная сборка на Windows
При установленных Rust и Visual Studio 2022 C++ Build Tools:

```powershell
npm run build
cd apps/desktop/src-tauri
cargo build --release
```
Готовый автономный бинарник со встроенным `ConPTY` (`portable-pty`) появится в `apps/desktop/src-tauri/target/release/terminvox.exe` и в релизах GitHub.

### Автоматическая кроссплатформенная сборка (GitHub Actions)
При создании git-тега `v*` (например, `git tag v2.1.0 && git push origin v2.1.0`) workflow [.github/workflows/release.yml](file:///d:/Projects/thereminvox-ssh/.github/workflows/release.yml) собирает инсталляторы для:
- **macOS Universal** (`.dmg` — Apple Silicon + Intel)
- **Windows x64** (`.exe` / `.msi`)
- **Linux** (`.AppImage` / `.deb`)
