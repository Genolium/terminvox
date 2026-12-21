<div align="center">

<img src="apps/desktop/public/pwa-192.png" alt="Terminvox" width="88" />

# Terminvox

**Кроссплатформенный SSH/SFTP-клиент и командный центр инфраструктуры с нулевым разглашением (Zero-Knowledge E2EE), 63 темами оформления и открытой self-hosted синхронизацией.**

[![Releases](https://img.shields.io/github/v/release/Genolium/terminvox?style=flat-square&color=38bdf8&label=Download)](https://github.com/Genolium/terminvox/releases/latest)
[![Platforms](https://img.shields.io/badge/Platforms-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows%20%C2%B7%20iOS%20%C2%B7%20Android%20%C2%B7%20Web-10b981?style=flat-square)](#платформы-и-установка)
[![Encryption](https://img.shields.io/badge/E2EE-Scrypt%20%2B%20XChaCha20--Poly1305-2dd4bf?style=flat-square)](#безопасность-и-zero-knowledge-e2ee)
[![Docker](https://img.shields.io/badge/VoxSync-Self--Hosted%20Docker-0ea5e9?style=flat-square)](#self-hosted-voxsync-за-минуту)

[**Открыть Web PWA**](https://genolium.github.io/terminvox/) · [**Скачать для своей ОС**](https://github.com/Genolium/terminvox/releases/latest) · [**Self-Hosted Docker**](#self-hosted-voxsync-за-минуту) · [**Документация**](#документация)

<br />

<img src="docs/media/terminvox-hero.gif" alt="Terminvox Showcase Animation" width="100%" />

<sub>HD-версии роликов: <a href="docs/media/terminvox-hero.mp4">Overview (1280×720 MP4)</a> · <a href="docs/media/terminvox-mobile-themes.mp4">Mobile &amp; Themes (1280×720 MP4)</a></sub>

</div>

---

## Зачем Terminvox

Terminvox объединяет быстрый нативный терминал, двухпанельный SFTP-менеджер, студию SSH-туннелей, хранилище ключей и зашифрованную синхронизацию между всеми вашими устройствами — без привязки к закрытому облаку и с единым интерфейсом на десктопе, в браузере и на смартфоне.

## Ключевые возможности

- **Инвентарь хостов с наследованием и VoxPulse Fleet:** вложенные группы серверов (`parentId`), живой предпросмотр итоговой конфигурации (Effective Config), импорт из `~/.ssh/config`, PuTTY `.reg` и облаков (Tailscale, Hetzner Cloud, DigitalOcean, AWS EC2), закладки (`Pinned`), сводка доступности TCP-пробника (`POST /api/hosts/probe`), **VoxPulse Fleet** (параллельная телеметрия CPU/RAM/Disk/LoadAvg/Docker до 25 серверов, `List / Grid / Fleet`), атомарные массовые операции, копирование `ssh -J` команд, безопасный экспорт **CSV (UTF-8 BOM, без паролей/ключей)**, быстрый фокус поиска по клавише `/` и контуры окружений (`PROD`, `Staging`, `Dev`).
- **Терминал нового поколения:** вкладки с сохранением буфера, `cwd` и закрытием средней кнопкой мыши, горизонтальные и вертикальные сплиты с неразрушающим CSS-зумом и PointerCapture/клавиатурным ресайзом (`Alt+[` / `Alt+]`), **потоковый 16-цветный синтаксис-хайлайтер v2.1** (Docker Compose `svc | ...`, Kubernetes/DevOps-статусы, YAML, HTTP, локализованный `ls -la`, логи, JSON, diff, защита `atLineStart`), физические горячие клавиши `e.code` (работают на русской раскладке), встроенный пикер сниппетов (`Ctrl+Shift+S`), запись и **плеер воспроизведения Asciicast v2 (`.cast`)**, экспорт логов `.log` и сырого `.ansi`, Smart Auto-Reconnect, панель безопасности мультиввода (`Broadcast Safety Bar`), **VoxPulse**, **VoxAI** и **Multiplayer** (`multiplayer-leave`).
- **Двухпанельный SFTP (`VoxTransfer`):** потоковая передача `Local ↔ Remote` до `512 МБ` (`/api/sftp/download-stream`, `/api/sftp/upload-stream`) и `Remote ↔ Remote`, **рекурсивный перенос каталогов** (включая `webkitdirectory` и нативный Rust `mkdir_local_fs`, пропуск симлинков) и **отмена активных передач**, кросс-панельный Drag-and-Drop в обе стороны, закладки путей, синхронизация «В терминал», кликабельные breadcrumbs, сортировка/фильтр по имени и типу (`Все`/`Папки`/`Файлы`/`Ссылки`), инспекция целей **симлинков** (`readlink`), сводный футер панели, предпросмотр изображений/`.svg`, ленивый редактор кода `CodeMirror 6` (определение бинарных файлов, переключение и сохранение CRLF/LF, `Ctrl/Cmd+S`), визуальный `chmod` (`r/w/x`) и `sudo -n tee`.
- **VoxTunnel, Keychain и Team Vaults E2EE:** фоновые SSH-туннели `-L`, `-R` и `-D` (`SOCKS5`) с явным lifecycle (`start`/`stop`/`restart`), автозапуском (`autoStart`), проверкой конфликтов портов, `bindAddress`, копированием `ssh -L/-R/-D` и локального URL; генератор/импорт ключей с pure-JS SHA-256 fingerprint (`@noble/hashes/sha256`), определением алгоритма по `openssh-key-v1`, сертификатами/passphrase, инспектором «Используется в», поиском по `Known Hosts`, `TOFU / MitM`, **командными сейфами E2EE** (`X25519 + HKDF-SHA256`, подпись `Ed25519`, RBAC и ротация ключа при удалении участника) и **встроенной проверкой обновлений GitHub Releases** (ручная загрузка, без неподписанной автоустановки).
- **Сниппеты, MultiExec и CLI (`tvx`):** встроенная **Библиотека шаблонов** (4 DevOps-пакета, 14 `|sh`-экранированных сниппетов), перенос команды MultiExec в сниппеты в один клик, шаблоны `{{var=default|sh|ps|json|url}}` и контекст `{{host.*}}`, per-host подстановка в MultiExec, подтверждение для PROD/разрушительных команд, вывод `stdout` + `stderr` и единый **Diff-просмотр ответов** относительно базового хоста, безопасный экспорт `.md`/`.json`, экспорт/импорт E2EE-сейфа `.tvx.json` с предпросмотром изменений и CLI `tvx` (`exec`, `ssh-copy-id`, `sftp <ls|cat|get|put|mkdir|rm|chmod>`, `probe --timeout`, `import-ssh-config --csv`, `tunnels`, `tunnel <start|stop>`, `metrics`, `revoke`, `themes`, `ai`, `doctor`, `--json`). Наблюдаемость шлюза: `/api/metrics`, `X-Request-Id`, `TERMINVOX_LOG_JSON=1` и проверка продакшена `npm run smoke:prod`.

## Интерфейс (Десктоп)

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/media/desktop-hosts.png" alt="Хосты и инфраструктура" width="100%" /><br />
      <strong>Хосты, группы и контуры (PROD / Staging / Dev)</strong>
    </td>
    <td width="50%" align="center">
      <img src="docs/media/desktop-terminal.png" alt="Терминал и подсказки из истории" width="100%" /><br />
      <strong>Терминал с курсорными подсказками и быстрым SFTP по cwd</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/media/desktop-sftp.png" alt="Двухпанельный SFTP VoxTransfer" width="100%" /><br />
      <strong>Двухпанельный SFTP и встроенный редактор</strong>
    </td>
    <td width="50%" align="center">
      <img src="docs/media/desktop-themes.png" alt="63 встроенных тем оформления" width="100%" /><br />
      <strong>63 глобальные темы оформления + импорт .itermcolors</strong>
    </td>
  </tr>
</table>

## Мобильный интерфейс и 63 встроенные темы

На смартфонах (`iOS` / `Android` / мобильный браузер и PWA) интерфейс автоматически перестраивается: появляется нижняя панель разделов, адаптивные карточки хостов и туннелей, переключатель SFTP и дополнительная панель клавиш (`Esc`, `Tab`, `Ctrl`, `Alt`, стрелки) для терминала. Любая из 63 тем перекрашивает весь клиент целиком.

<div align="center">
  <img src="docs/media/terminvox-mobile-themes.gif" alt="Адаптивный мобильный интерфейс и темы оформления Terminvox" width="92%" />
</div>

<br />

<table>
  <tr>
    <td width="33%" align="center">
      <img src="docs/media/mobile-hosts.png" alt="Мобильный список хостов" width="240" /><br />
      <strong>Хосты на смартфоне</strong>
    </td>
    <td width="33%" align="center">
      <img src="docs/media/mobile-terminal.png" alt="Мобильный терминал и панель клавиш" width="240" /><br />
      <strong>Терминал + подсказки + Touch Bar</strong>
    </td>
    <td width="33%" align="center">
      <img src="docs/media/mobile-sftp.png" alt="Мобильный SFTP VoxTransfer" width="240" /><br />
      <strong>Адаптивный SFTP</strong>
    </td>
  </tr>
</table>

## Безопасность и Zero-Knowledge E2EE

- Вся криптография выполняется локально на устройстве: вывод ключа через `Scrypt`, шифрование `XChaCha20-Poly1305` и принудительное затирание ключей в памяти (`zeroizeBytes`).
- **Автоматическая синхронизация (`VoxSync`):** при входе в аккаунт и наличии мастер-пароля зашифрованный сейф автоматически синхронизируется при изменениях, при возврате фокуса и каждые 30 секунд.
- Нативная оболочка на **Tauri v2 (Rust)** использует системный `portable-pty` (`ConPTY` на Windows, `POSIX PTY` на macOS и Linux), а серверный шлюз защищён проверкой `Origin` против CSWSH, CSP и rate-limiting.

## Платформы и установка

Готовые сборки для всех платформ доступны на странице [**Releases**](https://github.com/Genolium/terminvox/releases/latest):

| Платформа | Форматы | Примечание |
| :--- | :--- | :--- |
| **macOS** | `.dmg`, `.app.tar.gz` | Universal binary (Apple Silicon + Intel) |
| **Linux** | `.AppImage`, `.deb`, `.rpm` | Архитектура `x86_64` / `amd64` |
| **Windows** | `x64-setup.exe`, `.msi`, `terminvox.exe` | Нативный `ConPTY` |
| **Android** | `.apk`, `.aab` | Подписанный универсальный APK, поддержка LAN-шлюзов |
| **iOS** | `.ipa` (unsigned), Web PWA | Через AltStore / SideStore или Safari **«На экран Домой»** |
| **Web / PWA** | [genolium.github.io/terminvox](https://genolium.github.io/terminvox/) | Работает прямо в браузере, подключается к вашему VoxSync-шлюзу |

## Self-Hosted VoxSync за минуту

Поднимите собственный зашифрованный узел синхронизации и SSH/SFTP-шлюз на любом сервере с Docker:

```bash
git clone https://github.com/Genolium/terminvox.git
cd terminvox
docker compose up -d --build
```

Шлюз запустится на порту `47821` с постоянным Docker volume для хранения зашифрованных конвертов E2EE. Укажите адрес вашего шлюза в **Настройках → URL сервера VoxSync** (при подключении из HTTPS Web-версии проксируйте порт за Nginx/Caddy с TLS-сертификатом и добавьте домен клиента в `TERMINVOX_ALLOWED_ORIGINS`).

## Документация

- [Справочник модулей и внутренних API](docs/MODULES_REFERENCE.md)
- [Архитектура, протоколы и REST/WS API](docs/ARCHITECTURE_AND_API.md)
- [Руководство по развёртыванию (Docker Bastion, TLS, Desktop, Mobile)](docs/DEPLOYMENT.md)
- [Аудит безопасности (OWASP), устранение гонок и оптимизация](docs/SECURITY_AND_AUDIT.md)
- [Спецификация функциональности](docs/BLACKBOX_SPEC.md) · [История изменений (Changelog)](docs/CHANGELOG.md) · [Брендбук](docs/BRAND_GUIDELINES.md)

## Локальная разработка

```bash
npm install
npm run dev
```

Проверки качества:

```bash
npm run typecheck
npm run test
npm run build
npm run test:e2e
npm run unslop
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```
