import { randomUuid } from "../crypto/e2ee.js";
import type { SnippetRecord } from "../models/vault.js";
import { tickHlc } from "../sync/crdt.js";

export interface StarterSnippetTemplate {
  name: string;
  script: string;
  tags: string[];
  description: string;
}

export interface StarterSnippetPack {
  id: string;
  title: string;
  packageName: string;
  description: string;
  snippets: readonly StarterSnippetTemplate[];
}

export const STARTER_SNIPPET_PACKS: readonly StarterSnippetPack[] = [
  {
    id: "docker",
    title: "Docker & Compose",
    packageName: "Docker",
    description: "Диагностика контейнеров, журналы, интерактивный shell и очистка места.",
    snippets: [
      {
        name: "Логи контейнера",
        script: "docker logs --tail {{lines=100|sh}} {{container|sh}}",
        tags: ["docker", "logs"],
        description: "Вывести последние строки логов выбранного контейнера.",
      },
      {
        name: "Статус контейнеров",
        script: "docker ps --format 'table {{.Names}}\\t{{.Status}}\\t{{.Ports}}'",
        tags: ["docker", "ps"],
        description: "Компактная таблица запущенных контейнеров и портов.",
      },
      {
        name: "Shell внутри контейнера",
        script: "docker exec -it {{container|sh}} {{shell=/bin/sh|sh}}",
        tags: ["docker", "exec"],
        description: "Открыть интерактивную оболочку внутри контейнера.",
      },
      {
        name: "Использование диска Docker",
        script: "docker system df -v",
        tags: ["docker", "disk"],
        description: "Показать объём образов, томов и кэша сборки Docker.",
      },
    ],
  },
  {
    id: "linux",
    title: "Linux & Systemd",
    packageName: "Systemd",
    description: "Журналы сервисов, слушающие сокеты, диски и потребление памяти.",
    snippets: [
      {
        name: "Журнал systemd-сервиса",
        script: "journalctl -u {{service=nginx|sh}} -n {{lines=80|sh}} --no-pager",
        tags: ["linux", "systemd", "logs"],
        description: "Последние события указанного systemd unit.",
      },
      {
        name: "Слушающие порты (TCP/UDP)",
        script: "ss -lptun | head -n 40",
        tags: ["linux", "network"],
        description: "Список открытых сокетов и процессов.",
      },
      {
        name: "Диск и тяжёлые каталоги",
        script: "df -hT && du -sh /* 2>/dev/null | sort -hr | head -n 15",
        tags: ["linux", "disk"],
        description: "Заполненность файловых систем и топ-15 каталогов.",
      },
      {
        name: "Топ процессов по памяти",
        script: "ps aux --sort=-%mem | head -n 15",
        tags: ["linux", "memory"],
        description: "Процессы с наибольшим потреблением RAM.",
      },
    ],
  },
  {
    id: "nginx",
    title: "Nginx & TLS",
    packageName: "Nginx",
    description: "Проверка конфигурации Nginx, сроки TLS-сертификатов и логи ошибок.",
    snippets: [
      {
        name: "Проверка и reload Nginx",
        script: "nginx -t && systemctl reload nginx",
        tags: ["nginx", "reload"],
        description: "Валидация синтаксиса перед мягким перезапуском Nginx.",
      },
      {
        name: "Срок действия TLS-сертификата",
        script:
          "echo | openssl s_client -servername {{domain|sh}} -connect {{domain|sh}}:443 2>/dev/null | openssl x509 -noout -dates -subject",
        tags: ["nginx", "tls", "ssl"],
        description: "Проверить даты действия и CN сертификата домена.",
      },
      {
        name: "Последние ошибки Nginx",
        script: "tail -n {{lines=80|sh}} /var/log/nginx/error.log",
        tags: ["nginx", "logs"],
        description: "Вывести хвост error.log веб-сервера.",
      },
    ],
  },
  {
    id: "databases",
    title: "PostgreSQL & Redis",
    packageName: "Databases",
    description: "Активные запросы Postgres, размеры баз и сводка памяти Redis.",
    snippets: [
      {
        name: "Активные запросы Postgres",
        script:
          "psql -U {{user=postgres|sh}} -d {{db=postgres|sh}} -c \"SELECT pid, now() - query_start AS dur, state, left(query, 80) FROM pg_stat_activity WHERE state <> 'idle' ORDER BY dur DESC;\"",
        tags: ["postgres", "sql"],
        description: "Длительные и выполняющиеся запросы в PostgreSQL.",
      },
      {
        name: "Размеры баз PostgreSQL",
        script:
          "psql -U {{user=postgres|sh}} -c \"SELECT datname, pg_size_pretty(pg_database_size(datname)) AS size FROM pg_database ORDER BY pg_database_size(datname) DESC;\"",
        tags: ["postgres", "disk"],
        description: "Отсортированный список баз данных по размеру.",
      },
      {
        name: "Память и клиенты Redis",
        script: "redis-cli info memory | grep -E 'used_memory_human|maxmemory_human' && redis-cli info clients | grep connected_clients",
        tags: ["redis", "memory"],
        description: "Краткая телеметрия RAM и числа клиентов Redis.",
      },
    ],
  },
];

export function buildStarterSnippets(
  packIds: string[],
  vaultId: string,
  existing: readonly SnippetRecord[],
  nowMs = Date.now()
): SnippetRecord[] {
  const wanted = new Set(packIds);
  const seenKeys = new Set<string>();
  for (const s of existing) {
    if (s.deleted) continue;
    seenKeys.add(`${s.packageName.toLowerCase()}::${s.name.toLowerCase()}`);
  }

  const out: SnippetRecord[] = [];
  for (const pack of STARTER_SNIPPET_PACKS) {
    if (!wanted.has(pack.id)) continue;
    for (const tpl of pack.snippets) {
      const dedupeKey = `${pack.packageName.toLowerCase()}::${tpl.name.toLowerCase()}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      out.push({
        id: `snip_${randomUuid().slice(0, 8)}`,
        vaultId,
        packageName: pack.packageName,
        name: tpl.name,
        script: tpl.script,
        tags: [...tpl.tags],
        updatedAt: nowMs,
        hlc: tickHlc(`${nowMs}:0:desktop`, nowMs, "desktop"),
      });
    }
  }
  return out;
}
