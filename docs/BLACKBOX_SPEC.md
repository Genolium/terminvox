# Terminvox (Терминвокс) — Полная Black-Box спецификация (Full Feature Specification)

Документ описывает внешнее поведение, структуры данных, протоколы и пользовательские сценарии кроссплатформенного SSH/SFTP-клиента **Terminvox**, спроектированного методом «чёрного ящика» (Clean-Room Engineering).

## Платформенная дорожная карта
1. **Этап I — Desktop Native (macOS, Linux, Windows):** Rust + Tauri v2 ядро + React 19 UI.
2. **Этап II — Cloud Sync & Web Platform:** Zero-Knowledge E2EE Sync (`VoxSync` Cloud & Self-Hosted Docker) + браузерный клиент через Zero-Trust WebSSH Gateway.
3. **Этап III — Mobile Native (iOS & Android):** Tauri v2 Mobile с тем же Rust SSH/SFTP/Mosh ядром, адаптивным UI, тактильной клавиатурой и `Secure Enclave / StrongBox` биометрией.

---

## Модуль 1. Организация инфраструктуры (`VoxVault`)
- **Vaults:** личный сейф (`Personal Vault`) и командные сейфы (`Team Vaults`) с ролями `Owner`, `Admin`, `Editor`, `Connect-Only` (подключение без доступа к открытому виду пароля/ключа).
- **Иерархия групп и каскадное наследование (Group Inheritance):** произвольная вложенность папок; параметры уровня группы (`Identity`, `SSH Key`, `Proxy`, `Jump Host`, `Terminal Theme`, `Env Vars`, `Startup Snippet`) автоматически наследуются дочерними группами и хостами с пометкой источника (`Inherited from <Group>`) и точечным переопределением.
- **Карточка хоста:** `Label`, `Address` (IPv4/IPv6/FQDN), `Port`, `Protocol` (`SSH`, `Mosh`, `Telnet`, `Serial`, `Local`), `Group`, `Tags`, `Markdown Notes`, `Environment` (`prod` / `staging` / `dev`), автодетект ОС при первом входе (`Ubuntu`, `Debian`, `Alpine`, `Arch`, `RHEL`, `FreeBSD`, `macOS`, `Windows`, `Docker`, `MikroTik`, `Cisco`).
- **Навигация:** глобальная палитра `Cmd/Ctrl + K` (fuzzy-поиск по хостам, тегам, сниппетам, открытым вкладкам и командам), строка **Quick Connect** с парсингом `ssh user@host -p 2222 -i key`, режимы `Grid / List / Tree`, мультивыбор для массовых действий и `Recents / History`.
- **Импорт и Экспорт:** `~/.ssh/config` (включая `ProxyJump`, `IdentityFile`, `LocalForward` + режим авто-отслеживания), `JSON/CSV`, `PuTTY (.reg)`, `MobaXterm`, `SecureCRT`, `FileZilla`, `WinSCP`.

## Модуль 2. Сетевое ядро и Протоколы
- **SSHv2:** KEX (`mlkem768x25519-sha256`, `curve25519-sha256`, `ecdh-sha2-nistp*`, `diffie-hellman-group14/16/18`), шифры (`chacha20-poly1305`, `aes256-gcm`, `aes256-ctr`), MAC (`hmac-sha2-256/512-etm`).
- **Legacy Hardware Mode (per-host):** точечное включение `diffie-hellman-group1-sha1`, `ssh-rsa`, `aes128-cbc` для старого сетевого оборудования (Cisco, MikroTik, BMC/iLO).
- **Аутентификация:** `password`, `publickey` (`Ed25519`, `ECDSA`, `RSA`), `SSH Certificates` (`*-cert-v01@openssh.com`), аппаратные ключи `FIDO2 / YubiKey` (`sk-ssh-ed25519`, `sk-ecdsa`), `keyboard-interactive` (интерактивные 2FA/TOTP/PAM модалки), многофакторные цепочки.
- **Host Chaining (`ProxyJump`):** произвольные цепочки бастионов через туннелированный `direct-tcpip` без сохранения ключей на промежуточных узлах.
- **Прокси:** `SOCKS5` (с удалённым DNS), `SOCKS4`, `HTTP CONNECT`.
- **Устойчивость и мультиплексирование:** переиспользование SSH-транспорта между терминалом, SFTP-дровером и `VoxPulse`; `Keep-Alive`, детектор зависших сессий и `Auto-Reconnect` с сохранением scrollback.
- **Local Shell:** Windows `ConPTY` (PowerShell 7, Windows PowerShell, CMD, Git Bash, все WSL2 дистрибутивы), macOS/Linux POSIX PTY (`zsh`, `bash`, `fish`, `nu`).
- **Mosh, Telnet и Serial:** UDP SSP роуминг для Mosh; Telnet; Serial COM/TTY (`Baud Rate 1200–921600`, `Data/Stop/Parity`, `RTS/CTS`, `XON/XOFF`, `BREAK`).

## Модуль 3. Терминальный эмулятор и Workspaces (`VoxShell`)
- **WebGL2 рендерер (`xterm.js`):** `60–120 FPS`, потоковый backpressure, `xterm-256color` и `24-bit TrueColor`, мышь в TUI (`htop`, `tmux`, `nvim`, `lazygit`), `Bracketed Paste` (с защитным подтверждением для многострочных опасных команд), `OSC 52`, `OSC 7`, `OSC 133`, кликабельные ссылки и пути.
- **Вкладки, Сплиты и Workspaces:** бинарное дерево горизонтальных и вертикальных Split Panes, зум активного сплита (`Cmd/Ctrl+Shift+Enter`), сохранение и восстановление целых рабочих столов (**Workspaces**).
- **Broadcast Input:** одновременный ввод во все или выбранные панели с яркой предупреждающей рамкой.
- **Поиск и Запись:** поиск с `Regex` по буферу до 200k строк, уведомления о завершении долгих фоновых команд, экспорт логов и запись сессий в **Asciinema (`.cast`)**.

## Модуль 4. Коллекция из 48 цветовых тем + Theme Studio
Глобальное или индивидуальное (на хост/группу) переключение с live-preview:
- **Core:** `Terminvox Aether`, `Terminvox Dark`, `Terminvox Light`, `Classic Dark`, `Classic Light`, `Pro`, `Novel`, `Ocean`, `Homebrew`, `Grass`, `Man Page`, `Red Sands`, `Silver Aerogel`.
- **Dev Classics:** `Dracula`, `Nord Dark`, `Nord Light`, `Monokai`, `Solarized Dark`, `Solarized Light`, `Gruvbox Dark`, `Gruvbox Light`, `One Dark`, `One Light`, `Material Dark`, `Material Light`.
- **Modern:** `Catppuccin Mocha`, `Catppuccin Macchiato`, `Catppuccin Frappé`, `Catppuccin Latte`, `Ayu Dark`, `Ayu Mirage`, `Ayu Light`, `Flexoki Dark`, `Flexoki Light`, `Tokyo Night`, `Tokyo Night Storm`, `Rosé Pine`, `Kanagawa`, `Everforest Dark`.
- **Retro:** `Tomorrow Night`, `Tomorrow`, `Twilight`, `Zenburn`, `Cobalt2`, `Ubuntu`, `Matrix`.
- **Specialty Terminvox:** `Cyberpunk`, `Cyberpunk Scarlet`, `Manhattan`, `Plastic World`, `Diwali`, `Movember`, `Halloween`, `Dia De Muertos`.
- **Theme Studio:** визуальный редактор 16 ANSI цветов + импорт/экспорт `.itermcolors`, Windows Terminal JSON и TOML.

## Модуль 5. Встроенный SFTP-клиент и Редактор кода (`VoxTransfer`)
- **Режимы:** полноэкранный двухпанельный коммандер (`Local ↔ Remote`, `Local ↔ Local`, прямой потоковый `Remote A ↔ Remote B` без промежуточной записи на локальный диск) + быстрый SFTP-дровер внутри терминала с автосинхронизацией текущей директории (`cd`).
- **Операции:** нативный Drag & Drop из ОС и обратно, рекурсивная передача папок, работа с symlinks, скрытые файлы, визуальный калькулятор прав **`chmod`** (`rwx` матрица + восьмеричный код + рекурсия) и `chown`.
- **Transfer Engine:** конвейерный pipelining, очередь с `MB/s` и `ETA`, пауза/возобновление, политики конфликтов (*Overwrite*, *Skip*, *Newer*, *Rename*).
- **Встроенный редактор (`CodeMirror 6`):** подсветка синтаксиса конфигов и скриптов, поиск/замена, `Diff` перед сохранением, сохранение на сервер по `Ctrl/Cmd+S` (включая опцию повышения прав через `sudo`).

## Модуль 6. Keychain, Сертификаты, SSH Agent и Known Hosts
- **Keychain:** хранилище `Identities`, ключей и SSH-сертификатов.
- **Генератор и Импорт:** `Ed25519`, `RSA (2048/3072/4096)`, `ECDSA (256/384/521)`, `FIDO2/sk`; импорт OpenSSH, PEM, PKCS#8 и PuTTY `.ppk` (v2/v3).
- **One-Click `ssh-copy-id`:** автоматическая установка публичного ключа на сервер в `~/.ssh/authorized_keys`.
- **Встроенный SSH Agent:** кроссплатформенный агент (`Named Pipe` / `SSH_AUTH_SOCK`) + мост к системному агенту ОС + подтверждение при каждом `Agent Forwarding` запросе.
- **Known Hosts:** таблица `SHA256` + `Randomart`, жёсткая блокировка и сравнение отпечатков при обнаружении смены ключа (MitM Warning).
- **Защита клиента:** автоблокировка по таймеру, мастер-пароль, PIN, **Windows Hello**, **macOS Touch ID**, **iOS Face ID**, **Android BiometricPrompt**.

## Модуль 7. Port Forwarding (`VoxTunnel`)
- Поддержка **Local (`-L`)**, **Remote (`-R`)** и **Dynamic SOCKS5 (`-D`)** туннелей.
- Визуальная схема маршрута, профили запуска, живой счётчик активных соединений и трафика `TX/RX`, работа в фоновом режиме (System Tray) без открытых вкладок терминала.

## Модуль 8. Сниппеты и MultiExec
- Библиотека сниппетов и пакетов + `Startup Snippets`.
- Параметризованные шаблоны `{{var=default}}` и контекстные переменные `{{host.ip}}`, `{{host.user}}`.
- **MultiExec:** параллельное выполнение команды/сниппета на группе серверов с раздельным `stdout`/`stderr`, кодами возврата и экспортом отчёта.

## Модуль 9. Zero-Knowledge E2EE Sync, Team Vaults и Multiplayer (`VoxSync`)
- Клиентская криптография: `Argon2id` → `Master Wrapping Key` → `Vault Key`; шифрование записей `XChaCha20-Poly1305` с `AAD`; обмен ключами команды через `X25519` и подписи `Ed25519`.
- Офлайн Local-First база SQLite + CRDT/HLC синхронизация.
- **Self-Hosted Sync Server:** открытый Docker-образ для развёртывания синхронизации на собственном сервере.
- **Multiplayer:** шеринг live-сессии по E2EE-ссылке (`Read-Only` или `Co-Pilot Read/Write`) + `Audit Log`.

## Модуль 10. ИИ и Автодополнение (`VoxAI`)
- Офлайн автодополнение популярных CLI (`git`, `docker`, `kubectl`, `systemctl`, `nginx` и др.) + современный нечёткий поиск истории `Ctrl+R`.
- Палитра `Cmd/Ctrl+I`: генерация команды по описанию с учётом ОС сервера, разбор флагов, уровень риска, кнопка **Explain Error** по стектрейсу. Поддержка **BYOK** (Gemini, OpenAI, Anthropic, локальный **Ollama**).

## Модуль 11. Облачные коннекторы, Телеметрия `VoxPulse` и CLI `tvx`
- Импорт инстансов из AWS EC2, DigitalOcean, Hetzner, GCP, Azure, Tailscale.
- **VoxPulse:** безагентная панель в реальном времени по существующему SSH-соединению (CPU по ядрам, RAM/Swap, Disk, Network RX/TX, Docker-контейнеры).
- **CLI `tvx`:** `tvx list`, `tvx ssh <alias>`, `tvx scp`, `tvx tunnel start`, `tvx sync`.

## Модуль 12. Web и Mobile (Этапы II–III)
- **Web:** E2EE расшифровка сейфа в браузере + подключение через **Zero-Trust WebSSH/WebSFTP Gateway** или локальный мост `tvx agent`.
- **iOS / Android:** адаптивный интерфейс + Tablet Split-View, надклавиатурная панель (`Esc`, `Tab`, `Ctrl`, `Alt`, `F1–F12`, трекпад курсора с Haptics), Pinch-to-Zoom, Secure Enclave / Android Keystore и фоновый `Mosh`.
