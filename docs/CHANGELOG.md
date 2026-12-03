# История изменений Terminvox (Changelog)

Все заметные улучшения безопасности, архитектуры, CLI, нативного Rust-ядра и пользовательского интерфейса.

---

## `v2.5.0` — Round-2 Security Hardening, Deep UI Craft & Hardened Deployment

### Безопасность и Backend (`@terminvox/gateway`, `@terminvox/cli`, Docker, Rust)
- **Доверенный прокси и изоляция Docker:** поддержка `TERMINVOX_TRUST_PROXY=1` в `resolveClientIp()` для корректного per-IP rate-limiting за Nginx/Caddy, `TERMINVOX_BIND_HOST` в `docker-compose.yml` (позволяет слушать только `127.0.0.1:47821`), `read_only: true`, `tmpfs` (`noexec,nosuid,nodev`) и `pids_limit: 256`.
- **Управление сессиями устройств:** добавлены эндпоинты `POST /api/auth/logout-all` и `DELETE /api/auth/sessions/:sessionId`, детерминированный `DeviceSessionInfo.id` и мгновенное закрытие отозванных WebSocket-подключений (`disconnectWebSocketsByHashes()`).
- **DoS & Санитизация:** предварительный отказ (HTTP 400) для паролей длиннее `512` символов до `scrypt`, очистка ANSI/управляющих символов на `POST /api/audit` и в именах устройств, лимиты `MAX_SESSIONS_PER_SCOPE = 32` и `MAX_TUNNELS_PER_SCOPE = 32`.
- **SFTP & VoxPulse:** строгая проверка типа файла `isRegularMode(mode)` при чтении/скачивании/передаче, лимит записи `16 МБ`, защита `listLocal` на битых симлинках (`fsp.lstat`), резервный расчёт памяти из `/proc/meminfo` для Alpine/BusyBox.
- **Rust Tauri Core & CLI:** предварительная проверка метаданных до открытия файла в `read_file_base64_bounded`, `10` юнит-тестов `cargo test`, команды `tvx doctor` и `tvx logout-all` с собственным автотестом в `@terminvox/cli`.
- **CI:** в `.github/workflows/ci.yml` добавлены джоб `verify-rust-core` (`cargo test`) и проверка `npm audit --omit=dev --audit-level=high`; в `release.yml` обновлён `macos-latest` для избежания таймаутов очереди раннера.

### Глубокие улучшения UX и продуктивности (`@terminvox/core`, `@terminvox/desktop`)
- **Терминал и подсветка синтаксиса (`TerminalSyntaxHighlighter`):** добавлена подсветка статусов Kubernetes (`CrashLoopBackOff`, `OOMKilled`, `Evicted`, `ContainerCreating`, `Completed` и др.), контекстных HTTP-кодов (`HTTP/1.x 200`, `status=502`) и ключей YAML (`key: value`); добавлены живой статус-индикатор сессии, чистый экспорт `.log`, кнопка «Очистить» буфер и адаптивный перенос панели инструментов без горизонтального обрезания.
- **Хосты (`HostsVaultView`):** фильтры по `#тегам`, дублирование хоста в один клик («Копия») и безопасный экспорт `~/.ssh/config` (`exportHostsToOpenSshConfig()` без утечки секретов).
- **SFTP (`DualPaneSftpView`):** кликабельная сортировка колонок (`Имя`, `Размер`, `Права`), модальное переименование (`sftpRename`), кнопка копирования пути и процентный индикатор прогресса передачи.
- **Сниппеты, MultiExec и Навигация:** экспорт/импорт сниппетов в JSON, копирование вывода MultiExec, глобальные горячие клавиши `Alt+1..Alt+6`, стойкий к спящему режиму таймер автоблокировки + 3s-антидребезг синхронизации после пробуждения, разделение PWA-иконок `"any"`/`"maskable"` и UI отзыва устройств в Настройках.

### Расширенные автотесты и E2E-проверка
- Добавлены 50-итерационный CRDT fuzz-тест (коммутативность, идемпотентность, ассоциативность), `10 000`-строчный бенчмарк + ReDoS-проверка хайлайтера, round-trip тест `exportHostsToOpenSshConfig` -> `parseOpenSshConfig`, интеграционные тесты отзыва сессий/UTF-8 SFTP/rename и fail-closed прогон `{ TERMINVOX_REQUIRE_AUTH=1, TERMINVOX_DISABLE_HOST_LOCAL=1, TERMINVOX_TRUST_PROXY=1 }`.
- Выполнена сквозная визуальная E2E-проверка собранного UI через Playwright на `1440×900` и `390×844` с нулём ошибок консоли и переполнения.

---

## `v2.4.0` — Глубокое усиление безопасности, производительности и мобильной стабильности

- Неблокирующий KDF `deriveMasterKeyAsync()`, v2 X25519 KEM-привязка, строго коммутативный HLC CRDT, потоковый конечный автомат `TerminalSyntaxHighlighter`, хранение токенов в `auth-sessions.json` в виде `SHA-256`, межаккаунтная изоляция `broadcastEvent()`, DNS/CIDR/redirect SSRF-защита VoxAI, чанковый кольцевой буфер терминала, неблокирующий PTY-писатель в Rust и постоянная подпись Android APK/AAB.

---

## `v2.3.0` — Начальный кроссплатформенный релиз Command Center

- Единый стек Zero-Knowledge E2EE (`XChaCha20-Poly1305` + `Scrypt`), SSHv2 (`ProxyJump`, `TOFU/MitM`, Legacy KEX), двухпанельный SFTP `VoxTransfer`, туннели `-L`/`-R`/`-D SOCKS5`, `VoxPulse`, `VoxAI`, `Multiplayer`, `63` темы оформления и нативные сборки для 5 платформ + Web PWA.
