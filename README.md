# Terminvox (Терминвокс) v2.1.0

Кроссплатформенный SSH/SFTP-клиент и командный центр управления инфраструктурой с нулевым разглашением (Zero-Knowledge E2EE), построенный методом «чёрного ящика» как полный функциональный аналог Termius с открытой self-hosted синхронизацией.

## Живой деплой и документация

- **Web-приложение (GitHub Pages):** `https://genolium.github.io/terminvox/`
- **Репозиторий и релизы:** `https://github.com/Genolium/terminvox`
- **Документация:**
  - [Архитектура, состояние и API-протокол](docs/ARCHITECTURE_AND_API.md)
  - [Отчёт аудита надёжности, безопасности (OWASP) и оптимизации](docs/SECURITY_AND_AUDIT.md)
  - [Руководство по деплою (GitHub Pages, Docker Bastion, Desktop)](docs/DEPLOYMENT.md)
  - [Спецификация функциональности (Black-Box Spec)](docs/BLACKBOX_SPEC.md) · [Брендбук](docs/BRAND_GUIDELINES.md)

## Ключевые возможности v2.1.0

- **Чистый старт и гибридная авторизация (`VoxSync`):**
  - 3-шаговый онбординг без демо-данных: вход/регистрация в `VoxSync` (Cloud или Self-Hosted) с rate-limiting, или автономный локальный режим + мастер-пароль E2EE (`Scrypt + XChaCha20-Poly1305` с обнулением ключей в памяти `zeroizeBytes`) и автопоиск `~/.ssh/config`.
  - Главный экран **«Хосты»** с фильтрацией контуров (`PROD`, `Staging`, `Dev`), каскадным наследованием групп и `Workspaces`.
- **Мульти-вкладки терминала, сплиты и запись `.cast`:**
  - Обычный клик всегда открывает чистую вкладку; сплиты (`⫿` / `⊟`) с перетаскиваемым разделителем вызываются только явно.
  - Интерактивный дозапрос пароля/ключа, переподключение в 1 клик, `TOFU / MitM` защита отпечатков `SHA256`, защита от опасной многострочной вставки, потоковое UTF-8 (`StringDecoder`), запись `.cast` (Asciinema v2), `VoxPulse`, `VoxAI` (`Ctrl+I`) и живой **Multiplayer**.
- **SFTP Pro + Проброс портов + Keychain:**
  - Двухпанельный SFTP (подключение к любому сохранённому хосту из списка, бинарный Drag & Drop через Base64, прямой `Remote ↔ Remote`, редактор `CodeMirror 6` с `Diff` и безопасным `sudo mv`).
  - Port Forwarding (`-L`, `-R`, `-D SOCKS5` с защищённым RFC 1928 парсером), генератор/импорт ключей, `Identities` и безопасный `ssh-copy-id`.
- **Защита продакшена и оптимизация:**
  - `0` уязвимостей по `npm audit`, строгие CORS/Origin (против CSWSH), CSP, `X-Frame-Options: DENY`, лимиты тел запросов (`413`), атомарная запись JSON (`0o600`), ленивая загрузка маршрутов `React.lazy` (каждый JS-чанк `< 500 КБ`) и единый статический хостинг SPA внутри `@terminvox/gateway`.
- **Нативный Rust (`Tauri v2`) + Mobile Touch UX:**
  - Нативный `portable-pty` (`ConPTY` / `POSIX PTY`) в `apps/desktop/src-tauri/` с корректной буферизацией многобайтового UTF-8 и завершением дочернего процесса при закрытии панели; сенсорная панель терминала на экранах `<= 860px`.

## Быстрый старт и проверки качества

```bash
npm install
npm run dev
```

```bash
npm audit
npm run typecheck
npm run build
npm run test
npm run unslop
```

Self-Hosted Web + Bastion Gateway в Docker:

```bash
docker compose up -d --build
```
