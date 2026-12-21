# Руководство по развёртыванию (`v2.11.0`)

Terminvox поддерживает три сценария запуска: **Web PWA (GitHub Pages)**, **Self-Hosted сервер / Bastion (Docker)** и **Нативные приложения (`Tauri v2` для 5 платформ)**.

---

## 1. Web-клиент на GitHub Pages (`https://genolium.github.io/terminvox/`)

Автоматически собирается и публикуется workflow [deploy-pages.yml](../.github/workflows/deploy-pages.yml) при каждом push в ветку `master`:
1. Проходит `npm run typecheck`, `npm run test` и `vite build` с `VITE_BASE_PATH=/terminvox/`.
2. Загружает `apps/desktop/dist` в окружение `github-pages`.
3. В браузере расшифровка сейфа всегда выполняется локально.

> **Важно про `Mixed Content`:** современные браузеры запрещают странице `https://genolium.github.io/...` обращаться к незащищённому `http://<IP>:47821` / `ws://`. Для self-hosted сервера используйте либо прямой URL сервера (`http://<IP>:47821`, контейнер сам раздаёт веб-клиент), либо HTTPS-прокси (Caddy/Nginx), либо нативное приложение.

---

## 2. Единый Self-Hosted Web + Sync/SSH Gateway (Docker)

[services/gateway/Dockerfile](../services/gateway/Dockerfile) собирает фронтенд (`apps/desktop/dist`) и бэкенд (`@terminvox/gateway`) в непривилегированный контейнер (`USER node`) со встроенным `HEALTHCHECK` и корректной обработкой `SIGINT`/`SIGTERM`:

```bash
git clone https://github.com/Genolium/terminvox.git /opt/terminvox
cd /opt/terminvox
docker compose up -d --build
```

### Обновление существующего сервера (чистое пересоздание без коллизии имён)
```bash
cd /opt/terminvox
git pull
docker compose down --remove-orphans
docker compose up -d --build --force-recreate
docker compose ps
curl -i http://127.0.0.1:47821/api/health
```

Ключевые переменные в [docker-compose.yml](../docker-compose.yml) и `.env`:
- `TERMINVOX_BIND_HOST=127.0.0.1` — **по умолчанию в compose**: публикует порт `47821` только на loopback-интерфейс сервера (за Nginx/Caddy).
- `TERMINVOX_TRUST_PROXY=1` — доверять крайнему правому IP в `X-Forwarded-For` от локального reverse proxy при подсчёте rate-limiting (заголовок `X-Real-IP` игнорируется, если явно не задан `TERMINVOX_PROXY_IP_HEADER=x-real-ip`).
- `HOST=0.0.0.0`, `PORT=47821` — внутренний bind процесса внутри Docker-сети.
- `TERMINVOX_DATA_DIR=/data` — volume для зашифрованных сейфов, пользователей и аудита (`0o600`; контейнер работает с `read_only: true`, `init: true`, `tmpfs` `/tmp` `64m noexec` и `pids_limit: 256`).
- `TERMINVOX_DISABLE_HOST_LOCAL=1` — **обязательно для публичного сервера**: отключает локальный шелл контейнера, ФС контейнера и приватные AI-эндпоинты (для разрешения локального Ollama добавьте `TERMINVOX_ALLOW_PRIVATE_AI=1`).
- `TERMINVOX_REQUIRE_AUTH=1` — **включено по умолчанию в Dockerfile и docker-compose.yml**: требует Bearer-аутентификации на всех приватных маршрутах шлюза (кроме `/api/health`, `/api/auth/login`, `/api/auth/register`). Для изолированной домашней LAN можно явно задать `TERMINVOX_REQUIRE_AUTH=0`.
- `TERMINVOX_LOG_JSON=1` — включает структурированный вывод access-логов в JSON (без query-параметров, токенов и тел запросов).
- `TERMINVOX_UPDATE_REPO` — переопределение репозитория GitHub для `GET /api/updates/latest` (по умолчанию `Genolium/terminvox`; автоустановка без подписи отключена, `signedAutoUpdateSupported: false`).
- `TERMINVOX_ALLOWED_ORIGINS` — дополнительные разрешённые `Origin` через запятую (запросы к собственному `Host` сервера и `https://genolium.github.io` разрешены автоматически).

### Вариант A: Автоматический HTTPS через Caddy (рекомендуется для домена + GitHub Pages)
```caddyfile
ssh.example.com {
    reverse_proxy 127.0.0.1:47821
}
```
Caddy сам выпустит TLS-сертификат Let's Encrypt и проксирует WebSocket `/ws` по `wss://`.

### Вариант B: Nginx Reverse Proxy (TLS + WebSocket `/ws` + streaming SFTP 512m)
```nginx
server {
    listen 443 ssl http2;
    server_name ssh.example.com;
    client_max_body_size 25m;

    location = /api/sftp/upload-stream {
        proxy_pass http://127.0.0.1:47821;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 600s;
        proxy_send_timeout 600s;
        client_max_body_size 512m;
    }

    location / {
        proxy_pass http://127.0.0.1:47821;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
```

### Проверка живого сервера (smoke-тест)
```bash
npm run smoke:prod -- https://ssh.example.com
```
Скрипт проверяет `GET /` (CSP/HSTS), `GET /api/health` (эхо `X-Request-Id`), защиту `GET /api/metrics` (`401` при `authRequired: true`) и отклонение невалидного токена на `wss://<host>/ws` (`4001`/`4008`).

### Диагностика `502 Bad Gateway` при открытии по IP
1. Если на самом сервере `curl -i http://127.0.0.1:47821/api/health` отвечает `HTTP/1.1 200 OK`, а в браузере ошибка `502` — трафик к порту `47821` обрывается **VPN/прокси-клиентом** (например, встроенным Opera VPN или зарубежным TUN-туннелем). Добавьте IP сервера в исключения `Direct/Bypass` вашего VPN и откройте порт `ufw allow 47821/tcp`.
2. Если `curl` на самом сервере не отвечает — проверьте `docker compose ps` и `docker compose logs --tail=50`, затем выполните команду обновления с `--remove-orphans --force-recreate` выше.

---

## 3. Нативные Desktop и Mobile приложения (5 платформ)

При создании git-тега `v*` workflow [release.yml](../.github/workflows/release.yml) собирает и публикует единый публичный релиз:
- **macOS Universal** (`.dmg` + `.app.tar.gz`)
- **Linux** (`.AppImage` / `.deb` / `.rpm`)
- **Windows x64** (`-setup.exe` / `.msi` / `terminvox.exe`)
- **Android** (подписанные `.apk` и `.aab` с адаптивными иконками `Terminvox` и `network_security_config.xml` — HTTP разрешён только для `localhost`/LAN-доменов)
- **iOS** (`.ipa` `--no-sign` и `.app.tar.gz` для Simulator с full-bleed `AppIcon.appiconset` и `NSAllowsLocalNetworking` для локальных шлюзов)

Генерация унифицированных иконок для всех платформ:
```bash
node scripts/generate-icons.mjs
npm run tauri --prefix apps/desktop -- icon src-tauri/icons/icon-manifest.json
```

Сквозная E2E-проверка собранного Web PWA и Gateway локально:
```bash
npm run build
npm run test:e2e
```

Полезные команды диагностики `tvx` CLI против развёрнутого шлюза:
```bash
TERMINVOX_GATEWAY_URL=https://ssh.example.com tvx doctor
TERMINVOX_GATEWAY_URL=https://ssh.example.com tvx probe --from-ssh-config --timeout 2000 --strict
tvx import-ssh-config ~/.ssh/config --csv > hosts-inventory.csv
```
