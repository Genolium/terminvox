/**
 * Theme-aware client-side ANSI syntax highlighter for Terminvox terminal streams.
 *
 * Implements an O(N) stateful VT escape parser (CSI, OSC, DCS/APC/PM/SOS, ISO-2022,
 * colon-delimited ITU T.416 SGR, combined DEC private alt-screen modes) paired with
 * DevOps/SysAdmin semantic highlighting using ONLY standard 16-color ANSI SGR codes
 * (`30-37`, `90-97`, `1`, `4`) so every xterm.js theme renders text in its own palette.
 *
 * Invariant: stripping ANSI SGR sequences from `highlightTerminalLine(line)`
 * must always produce the exact original `line` string with zero added or
 * removed visible characters.
 */

const MAX_HIGHLIGHT_LINE_CHARS = 4096;
const MAX_VT_SEQ_CHARS = 16384;

function buildResetSeq(preserveBold: boolean, preserveUnderline: boolean): string {
  const parts: string[] = [];
  if (!preserveBold) parts.push("22");
  if (!preserveUnderline) parts.push("24");
  parts.push("39");
  return `\x1b[${parts.join(";")}m`;
}

function paint(code: string, text: string, rst = "\x1b[22;24;39m"): string {
  return text ? `\x1b[${code}m${text}${rst}` : "";
}

const KNOWN_UNIX_DIRS = new Set([
  "bin",
  "boot",
  "dev",
  "etc",
  "home",
  "lib",
  "lib32",
  "lib64",
  "libx32",
  "lost+found",
  "media",
  "mnt",
  "opt",
  "proc",
  "root",
  "run",
  "sbin",
  "srv",
  "sys",
  "tmp",
  "usr",
  "var",
  "src",
  "dist",
  "build",
  "apps",
  "packages",
  "services",
  "docs",
  "scripts",
  "public",
  "node_modules",
  ".ssh",
  ".git",
  ".config",
  ".cache",
  ".local",
]);

const ARCHIVE_EXT_RE = /\.(?:tar|gz|tgz|bz2|xz|zst|zip|7z|rar|deb|rpm|apk|ipa|dmg|msi|iso|img)$/i;
const CONFIG_CODE_EXT_RE =
  /\.(?:json|ya?ml|toml|conf|cfg|ini|env|sh|bash|zsh|ps1|py|tsx?|jsx?|rs|go|md|sql|css|html|xml|service|socket|timer)$/i;
const LOG_KEY_EXT_RE = /\.(?:log|pem|key|pub|crt|csr|old|bak|swp|lock|pid)$/i;
const KERNEL_FILE_RE = /^(?:vmlinuz|initrd\.img|config-|System\.map)(?:[.-].*)?$/;

function colorizeFileName(
  name: string,
  rst: string,
  options?: { isDir?: boolean; isExec?: boolean; isLink?: boolean }
): string {
  if (options?.isLink && name.includes(" -> ")) {
    const arrowIdx = name.indexOf(" -> ");
    const src = name.slice(0, arrowIdx);
    const target = name.slice(arrowIdx + 4);
    return `${paint("1;96", src, rst)}${paint("90", " -> ", rst)}${paint("1;94", target, rst)}`;
  }
  if (options?.isLink) return paint("1;96", name, rst);
  const clean = name.endsWith("/") || name.endsWith("*") || name.endsWith("@") ? name.slice(0, -1) : name;
  if (options?.isDir || name.endsWith("/")) return paint("1;94", name, rst);
  if (options?.isExec || name.endsWith("*")) return paint("1;92", name, rst);
  if (clean.startsWith(".")) return paint("96", name, rst);
  if (ARCHIVE_EXT_RE.test(clean) || KERNEL_FILE_RE.test(clean)) return paint("91", name, rst);
  if (CONFIG_CODE_EXT_RE.test(clean)) return paint("95", name, rst);
  if (LOG_KEY_EXT_RE.test(clean)) return paint("33", name, rst);
  return name;
}

const LS_LONG_RE =
  /^([bcdlps-])([rwxsStT-]{9}[.@+]?)(\s+)(\d+)(\s+)(\S+)(\s+)(\S+)(\s+)(\d+(?:[.,]\d+)?[KMGTP]?i?B?|\d+,\s+\d+)(\s+)(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s+[+-]\d{4})?|\d{1,2}月\s+\d{1,2}\s+(?:\d{2}:\d{2}|\d{4})|\d{1,2}\s+[^\s\d]{2,6}\.?\s+(?:\d{2}:\d{2}|\d{4})|[^\s\d]{2,6}\.?\s+\d{1,2}\s+(?:\d{2}:\d{2}|\d{4}))(\s+)(.+)$/;

const TOTAL_LINE_RE = /^(total|итого|insgesamt|totale)(\s+)(\d+(?:[.,]\d+)?[KMGTP]?i?B?)$/i;

const PROMPT_RE =
  /^(\[?)([a-zA-Z0-9._-]+)(@)([a-zA-Z0-9._-]+)([: ]+)([^\s#$%>\]\r\n]{1,96})(\]?)([#$%>])(\s*)(.*)$/;

const DANGEROUS_CMDS = new Set([
  "sudo",
  "rm",
  "kill",
  "killall",
  "pkill",
  "reboot",
  "shutdown",
  "poweroff",
  "mkfs",
  "dd",
]);

// Combined single-pass left-to-right token scanner (ES3-safe lookaheads only, zero lookbehinds).
const TOKEN_SCANNER_RE = new RegExp(
  [
    // 1. URLs (http/https/ws/wss)
    `(?<url>(?:https?|wss?):\\/\\/[^\\s"'<>\\]\\)]+)`,
    // 2. ISO timestamps & Unix login/syslog dates
    `(?<timestamp>\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:?\\d{2})?|(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\\s+)?(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\\s+\\d{1,2}\\s+\\d{2}:\\d{2}:\\d{2}(?:\\s+\\d{4})?)`,
    // 3. SHA256 fingerprints & UUIDs
    `(?<digest>SHA256:[A-Za-z0-9+/=]{12,64}|\\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\\b)`,
    // 4. IPv4 (+ optional /cidr and :port) with leading delimiter guard
    `(?<ipDelim>^|[\\s=(\\["',])(?<ip>(?:(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(?:\\/(?:3[0-2]|[12]?\\d))?(?::\\d{1,5})?)(?=$|[\\s,.;:)\\]}'"/?])`,
    // 5. Quoted strings (escaped double-quotes, delimiter-guarded single quotes so English apostrophes pass untouched)
    `(?<dquote>"(?:[^"\\\\\\r\\n]|\\\\.){0,1024}")`,
    `(?<sqDelim>^|[\\s=(\\[,:])(?<squote>'[^'\\r\\n]{0,1024}')`,
    // 6. Systemd unit names, HTTP methods & HTTP status codes (strict context prefix prevents false positives on sizes)
    `(?<systemdUnit>\\b[a-zA-Z0-9@._-]+\\.(?:service|socket|timer|target|mount)\\b)`,
    `(?<httpMethod>\\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)(?=\\s+\\/))`,
    `(?<httpStatusPrefix>(?:HTTP\\/[12](?:\\.\\d)?"?\\s+|status[=:]\\s*|code[=:]\\s*))(?<httpStatus>[2345]\\d{2})(?=\\b)`,
    // 7. Status / severity keywords (use explicit bracket groups instead of lookbehind for maximum WebView compatibility)
    `(?<kwErr>\\b(?:ERROR|ERR|FATAL|CRITICAL|CRIT|FAIL|FAILED|FAILURE|PANIC|DENIED|REFUSED|UNAUTHORIZED|FORBIDDEN|EXCEPTION|TRACEBACK|KILLED|DEAD|OOM|DOWN|UNHEALTHY|DEGRADED|BACKOFF|SEGFAULT|EXITED|ABORTED|CrashLoopBackOff|ImagePullBackOff|ErrImagePull|OOMKilled|Evicted|CreateContainerConfigError)\\b|\\[(?:error|crit|emerg|alert)\\])`,
    `(?<kwWarn>\\b(?:WARN|WARNING|DEPRECATED|TIMEOUT|RETRY|RETRYING|ALERT|PENDING|STALE|STARTING|STOPPING|RELOADING|RESTARTING|SCALING|DRIFTED|ContainerCreating|PodInitializing|Terminating)\\b|\\[(?:warn|warning)\\])`,
    `(?<kwOk>\\b(?:OK|SUCCESS|SUCCEEDED|ACTIVE|RUNNING|HEALTHY|CONNECTED|READY|PASSED|ONLINE|LISTEN|LISTENING|ESTABLISHED|ENABLED|UP|DONE|COMPLETED|SYNCED|APPLIED|VERIFIED|TRUE|true|active|running|healthy|completed)\\b)`,
    `(?<kwInfo>\\b(?:INFO|NOTICE|DEBUG|TRACE|FALSE|NULL|NONE|DISABLED|INACTIVE|false|null|disabled|inactive)\\b|\\[(?:info|notice|debug)\\])`,
    // 8. Login/meta labels
    `(?<metaLabel>^(?:Last login:|lastlog:|Welcome to)|\\bfrom\\b(?=\\s+(?:\\d{1,3}\\.){3}\\d{1,3}|\\s+[A-Za-z0-9.-]+$))`,
    // 9. Filesystem paths with at least 1 trailing path char (prevents "A / B" false positive)
    `(?<pathDelim>^|[\\s=(\\["'])(?<path>(?:~\\/|\\.\\/|\\/)[A-Za-z0-9._/@:+-]+)`,
    // 10. CLI flags (must start with letter after -/-- so "-10" numbers are not painted as flags)
    `(?<flagDelim>^|\\s)(?<flag>--?[A-Za-z][A-Za-z0-9_.:-]*)`,
    // 11. Env / log KEY=
    `(?<envKey>\\b[A-Za-z_][A-Za-z0-9_]{1,40})(?==)`,
    // 12. Metrics & units (boundary via positive lookahead so % and Cyrillic мс match cleanly)
    `(?<metric>\\b\\d+(?:\\.\\d+)?(?:%|ms|мс|KiB|MiB|GiB|TiB|KB|MB|GB|TB|B\\/s|MB\\/s))(?=$|[\\s,.;:)\\]}'"])`,
  ].join("|"),
  "g"
);

function hasColonAfterWhitespace(line: string, startIdx: number): boolean {
  for (let i = startIdx; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c === 58) return true; // ':'
    if (c !== 32 && c !== 9) return false; // space or tab
  }
  return false;
}

function highlightGeneralTokens(line: string, rst = "\x1b[22;24;39m"): string {
  if (!line) return line;
  TOKEN_SCANNER_RE.lastIndex = 0;
  let out = "";
  let lastIdx = 0;
  let m: RegExpExecArray | null;

  while ((m = TOKEN_SCANNER_RE.exec(line)) !== null) {
    const idx = m.index;
    const raw = m[0];
    if (idx > lastIdx) {
      out += line.slice(lastIdx, idx);
    }

    const g = m.groups;
    if (!g) {
      out += raw;
    } else if (g.url) {
      out += paint("4;96", g.url, rst);
    } else if (g.timestamp) {
      out += paint("36", g.timestamp, rst);
    } else if (g.digest) {
      out += paint("35", g.digest, rst);
    } else if (g.ip) {
      const delim = g.ipDelim ?? "";
      const colonIdx = g.ip.lastIndexOf(":");
      if (colonIdx > 0) {
        out +=
          delim +
          paint("1;96", g.ip.slice(0, colonIdx), rst) +
          paint("90", ":", rst) +
          paint("1;93", g.ip.slice(colonIdx + 1), rst);
      } else {
        out += delim + paint("1;96", g.ip, rst);
      }
    } else if (g.dquote) {
      const isJsonKey = hasColonAfterWhitespace(line, idx + raw.length);
      out += paint(isJsonKey ? "95" : "32", g.dquote, rst);
    } else if (g.squote) {
      const delim = g.sqDelim ?? "";
      const isJsonKey = hasColonAfterWhitespace(line, idx + raw.length);
      out += delim + paint(isJsonKey ? "95" : "32", g.squote, rst);
    } else if (g.systemdUnit) {
      out += paint("1;96", g.systemdUnit, rst);
    } else if (g.httpMethod) {
      out += paint("1;96", g.httpMethod, rst);
    } else if (g.httpStatus) {
      const codeNum = g.httpStatus.charCodeAt(0);
      const statusColor = codeNum === 50 ? "1;92" : codeNum === 51 ? "96" : codeNum === 52 ? "1;93" : "1;91";
      out += (g.httpStatusPrefix ?? "") + paint(statusColor, g.httpStatus, rst);
    } else if (g.kwErr) {
      out += paint("1;91", g.kwErr, rst);
    } else if (g.kwWarn) {
      out += paint("1;93", g.kwWarn, rst);
    } else if (g.kwOk) {
      out += paint("1;92", g.kwOk, rst);
    } else if (g.kwInfo) {
      out += paint("95", g.kwInfo, rst);
    } else if (g.metaLabel) {
      out += paint("90", g.metaLabel, rst);
    } else if (g.path) {
      out += (g.pathDelim ?? "") + paint("1;94", g.path, rst);
    } else if (g.flag) {
      out += (g.flagDelim ?? "") + paint("1;93", g.flag, rst);
    } else if (g.envKey) {
      out += paint("95", g.envKey, rst);
    } else if (g.metric) {
      out += paint("1;93", g.metric, rst);
    } else {
      out += raw;
    }

    lastIdx = idx + raw.length;
    if (raw.length === 0) TOKEN_SCANNER_RE.lastIndex++;
  }

  if (lastIdx === 0) return line;
  if (lastIdx < line.length) out += line.slice(lastIdx);
  return out;
}

// Quote-aware shell pipeline splitter: preserves "|" inside "..." or '...'
function splitShellSegments(cmdText: string): Array<{ text: string; isOp: boolean }> {
  const result: Array<{ text: string; isOp: boolean }> = [];
  let quote: '"' | "'" | null = null;
  let segStart = 0;

  for (let i = 0; i < cmdText.length; i++) {
    const ch = cmdText[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < cmdText.length) {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "|" || ch === "&" || ch === ";" || ch === ">" || ch === "<") {
      let opLen = 0;
      if (ch === "|" && cmdText[i + 1] === "|") opLen = 2;
      else if (ch === "&" && cmdText[i + 1] === "&") opLen = 2;
      else if (ch === ">" && cmdText[i + 1] === ">") opLen = 2;
      else if (ch !== "&") opLen = 1;
      if (opLen > 0) {
        // Expand to capture surrounding spaces so exact text stays untouched
        let left = i;
        while (left > segStart && cmdText[left - 1] === " ") left--;
        let right = i + opLen;
        while (right < cmdText.length && cmdText[right] === " ") right++;
        if (left > segStart) result.push({ text: cmdText.slice(segStart, left), isOp: false });
        result.push({ text: cmdText.slice(left, right), isOp: true });
        segStart = right;
        i = right - 1;
      }
    }
  }
  if (segStart < cmdText.length) {
    result.push({ text: cmdText.slice(segStart), isOp: false });
  }
  return result;
}

function highlightShellCommand(cmdText: string, rst: string): string {
  if (!cmdText) return cmdText;
  const parts = splitShellSegments(cmdText);
  return parts
    .map(({ text, isOp }) => {
      if (isOp) return paint("1;95", text, rst);

      // Walk leading ENV=val prefixes before the actual command binary
      let cursor = 0;
      let out = "";
      let foundCmd = false;
      while (cursor < text.length && !foundCmd) {
        const slice = text.slice(cursor);
        const envMatch = /^(\s*)([A-Za-z_][A-Za-z0-9_]*=[^\s]*)(\s+|$)/.exec(slice);
        if (envMatch) {
          const eqPos = envMatch[2].indexOf("=");
          out +=
            envMatch[1] +
            paint("95", envMatch[2].slice(0, eqPos), rst) +
            "=" +
            highlightGeneralTokens(envMatch[2].slice(eqPos + 1), rst) +
            envMatch[3];
          cursor += envMatch[0].length;
          continue;
        }
        const cmdMatch = /^(\s*)([^\s;|&><]+)(.*)$/.exec(slice);
        if (!cmdMatch) {
          out += highlightGeneralTokens(slice, rst);
          cursor = text.length;
          break;
        }
        const [, lead, cmdWord, rest] = cmdMatch;
        if (cmdWord.startsWith("-") || cmdWord.startsWith('"') || cmdWord.startsWith("'")) {
          out += highlightGeneralTokens(slice, rst);
          cursor = text.length;
          break;
        }
        const baseCmd = cmdWord.includes("/") ? cmdWord.slice(cmdWord.lastIndexOf("/") + 1) : cmdWord;
        const cmdCode = DANGEROUS_CMDS.has(baseCmd) ? "1;91" : "1;92";
        out += lead + paint(cmdCode, cmdWord, rst);
        // Handle standalone "/" root arg (e.g. `cd /`, `df /`, `ls /`) while passing remaining args to scanner
        const restRootFix = rest.replace(/^(\s+)(\/)(\s*)$/, (_f, s1: string, sl: string, s2: string) => {
          return s1 + paint("1;94", sl, rst) + s2;
        });
        out += restRootFix === rest ? highlightGeneralTokens(rest, rst) : restRootFix;
        foundCmd = true;
      }
      return out;
    })
    .join("");
}

function looksLikeLsColumnEntry(token: string): boolean {
  if (!token || token.includes("://")) return false;
  if (KNOWN_UNIX_DIRS.has(token) || token.endsWith("/") || token.endsWith("*") || token.endsWith("@")) return true;
  if (token.startsWith(".") && token.length > 1) return true;
  return ARCHIVE_EXT_RE.test(token) || CONFIG_CODE_EXT_RE.test(token) || LOG_KEY_EXT_RE.test(token) || KERNEL_FILE_RE.test(token);
}

function tryHighlightMultiColumnLs(line: string, rst: string): string | null {
  if (line.includes(": ") || line.includes("=")) return null;
  const trimmed = line.trim();
  if (!trimmed) return null;
  const tokens = trimmed.split(/\s+/);
  if (tokens.length < 2) return null;

  let recognized = 0;
  for (const tok of tokens) {
    if (!/^[A-Za-z0-9._+@~/*-]+$/.test(tok)) return null;
    if (looksLikeLsColumnEntry(tok)) recognized++;
  }
  if (recognized < Math.ceil(tokens.length / 2)) return null;

  const chunks = line.split(/(\s+)/);
  return chunks
    .map((part) => {
      if (!part || /^\s+$/.test(part)) return part;
      const isDir = KNOWN_UNIX_DIRS.has(part) || part.endsWith("/");
      const isExec = part.endsWith("*");
      const isLink = part.endsWith("@");
      return colorizeFileName(part, rst, { isDir, isExec, isLink });
    })
    .join("");
}

function highlightLsLongLine(m: RegExpExecArray, rst: string): string {
  const [, ftype, perms, s1, links, s2, owner, s3, group, s4, size, s5, dateStr, s6, name] = m;

  const typeCode =
    ftype === "d" ? "1;94" : ftype === "l" ? "1;96" : ftype === "b" || ftype === "c" ? "1;93" : "90";
  let coloredPerms = "";
  let runCode = "";
  let runText = "";
  for (const ch of perms) {
    const code =
      ch === "r"
        ? "33"
        : ch === "w"
          ? "31"
          : ch === "x" || ch === "s" || ch === "S" || ch === "t" || ch === "T"
            ? "32"
            : "90";
    if (code === runCode) {
      runText += ch;
    } else {
      if (runText) coloredPerms += paint(runCode, runText, rst);
      runCode = code;
      runText = ch;
    }
  }
  if (runText) coloredPerms += paint(runCode, runText, rst);

  const ownerCode = owner === "root" ? "31" : "35";
  const isDir = ftype === "d";
  const isLink = ftype === "l";
  const isExec = !isDir && !isLink && /[xsS]/.test(perms);

  return (
    paint(typeCode, ftype, rst) +
    coloredPerms +
    s1 +
    paint("90", links, rst) +
    s2 +
    paint(ownerCode, owner, rst) +
    s3 +
    paint("90", group, rst) +
    s4 +
    paint("1;93", size, rst) +
    s5 +
    paint("36", dateStr, rst) +
    s6 +
    colorizeFileName(name, rst, { isDir, isExec, isLink })
  );
}

/**
 * Applies theme-aware 16-color ANSI syntax highlighting to a single plain terminal line.
 */
export function highlightTerminalLine(
  line: string,
  options?: { preserveBold?: boolean; preserveUnderline?: boolean; atLineStart?: boolean }
): string {
  if (!line || line.length > MAX_HIGHLIGHT_LINE_CHARS) return line;
  const rst = buildResetSeq(Boolean(options?.preserveBold), Boolean(options?.preserveUnderline));
  if (options?.atLineStart === false) {
    return highlightGeneralTokens(line, rst);
  }
  const firstCh = line.charCodeAt(0);

  if (firstCh === 45 || firstCh === 100 || firstCh === 108 || firstCh === 99 || firstCh === 98 || firstCh === 112 || firstCh === 115) {
    const lsLong = LS_LONG_RE.exec(line);
    if (lsLong) return highlightLsLongLine(lsLong, rst);
  }

  if (firstCh === 116 || firstCh === 84 || firstCh === 105 || firstCh === 73 || firstCh === 1080 || firstCh === 1048) {
    const totalMatch = TOTAL_LINE_RE.exec(line);
    if (totalMatch) {
      return paint("90", totalMatch[1], rst) + totalMatch[2] + paint("1;93", totalMatch[3], rst);
    }
  }

  // Unified diff / git diff header & hunks (checked after ls -la so regular files `-rw-r--r--` are never miscolored)
  if (line.startsWith("diff --git ")) return paint("1;95", line, rst);
  if (line.startsWith("--- ") || line.startsWith("+++ ") || /^index [0-9a-f]+\.\.[0-9a-f]+/.test(line)) {
    return paint("90", line, rst);
  }
  if (firstCh === 64) {
    const hunk = /^(@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)(.*)$/.exec(line);
    if (hunk) return paint("1;96", hunk[1], rst) + paint("90", hunk[2], rst);
  }
  if (firstCh === 43 && !line.startsWith("+++") && !line.startsWith("+ ")) return paint("32", line, rst);
  if (firstCh === 45 && !line.startsWith("---") && !/^-\s/.test(line) && !/^-{3,}$/.test(line)) {
    return paint("31", line, rst);
  }

  if (line.includes("@")) {
    const promptMatch = PROMPT_RE.exec(line);
    if (promptMatch) {
      const [, openBr, user, at, host, sep, cwdPart, closeBr, sigil, space, rest] = promptMatch;
      const bracketsMatched = (openBr === "[" && closeBr === "]") || (openBr === "" && closeBr === "");
      const pathLike = cwdPart.startsWith("~") || cwdPart.startsWith("/") || cwdPart.startsWith(".");
      const numericPercentFalsePositive = sigil === "%" && /^\d+$/.test(cwdPart);
      const validSep = openBr === "[" ? true : sep === ":" || pathLike;
      const validPromptPath =
        bracketsMatched &&
        validSep &&
        !numericPercentFalsePositive &&
        !cwdPart.includes("@") &&
        (pathLike || !rest || space.length > 0);
      if (validPromptPath) {
        const userCode = user === "root" ? "1;91" : "1;92";
        const sigilCode = sigil === "#" ? "1;91" : "1;93";
        return (
          (openBr ? paint("90", openBr, rst) : "") +
          paint(userCode, user, rst) +
          paint("90", at, rst) +
          paint("1;95", host, rst) +
          paint("90", sep, rst) +
          paint("1;96", cwdPart, rst) +
          (closeBr ? paint("90", closeBr, rst) : "") +
          paint(sigilCode, sigil, rst) +
          space +
          (rest ? highlightShellCommand(rest, rst) : "")
        );
      }
    }
  }

  const lsCols = tryHighlightMultiColumnLs(line, rst);
  if (lsCols !== null) return lsCols;

  // 6b. Docker Compose / multi-service prefixed log lines (`api-1  | 2026-... ERROR ...`)
  if (line.includes(" | ")) {
    const composeMatch = /^([a-zA-Z0-9][a-zA-Z0-9._-]{0,48})(\s+\|\s)(.*)$/.exec(line);
    if (composeMatch) {
      const [, svc, pipeSep, body] = composeMatch;
      return paint("1;36", svc, rst) + paint("90", pipeSep, rst) + highlightGeneralTokens(body, rst);
    }
  }

  // 7. Structured YAML / key: value output lines (e.g. kubectl describe, docker inspect, YAML configs)
  if (line.includes(":")) {
    const kvMatch = /^(\s*)([A-Za-z_][A-Za-z0-9_.-]{0,48})(:)(\s+.*|\s*)$/.exec(line);
    if (kvMatch && kvMatch[2].toLowerCase() !== "http" && kvMatch[2].toLowerCase() !== "https") {
      const [, indent, keyName, colon, rest] = kvMatch;
      return indent + paint("96", keyName, rst) + paint("90", colon, rst) + highlightGeneralTokens(rest, rst);
    }
  }

  return highlightGeneralTokens(line, rst);
}

type VtState = "GROUND" | "ESC" | "ESC_INTERMEDIATE" | "CSI" | "OSC" | "DCS_STR";

/**
 * Stateful VT ANSI stream processor that applies semantic 16-color highlighting only
 * where the remote shell did not already emit colors and outside alternate-screen /
 * graphics / control-heavy TUI streams.
 */
export class TerminalSyntaxHighlighter {
  private enabled: boolean;
  private inAltScreen = false;
  private remoteFgActive = false;
  private remoteBgActive = false;
  private remoteReverse = false;
  private remoteBold = false;
  private remoteUnderline = false;
  private inOsc8Link = false;
  private lineHasCursorControl = false;
  private atLineStart = true;

  private vtState: VtState = "GROUND";
  private seqBuf = "";
  private escInString = false;

  constructor(options: { enabled?: boolean } = {}) {
    this.enabled = options.enabled !== false;
  }

  setEnabled(enabled: boolean): void {
    if (!enabled && this.enabled) {
      this.reset();
    }
    this.enabled = enabled;
  }

  reset(): void {
    this.inAltScreen = false;
    this.remoteFgActive = false;
    this.remoteBgActive = false;
    this.remoteReverse = false;
    this.remoteBold = false;
    this.remoteUnderline = false;
    this.inOsc8Link = false;
    this.lineHasCursorControl = false;
    this.atLineStart = true;
    this.vtState = "GROUND";
    this.seqBuf = "";
    this.escInString = false;
  }

  private updateSgrState(rawParams: string): void {
    if (!/^[0-9;:]*$/.test(rawParams)) return;
    const parts = rawParams === "" ? ["0"] : rawParams.split(";");
    for (let i = 0; i < parts.length; i++) {
      const tok = parts[i] ?? "";
      if (tok.includes(":")) {
        const sub = tok.split(":").map((s) => Number.parseInt(s || "0", 10));
        const head = sub[0];
        if (head === 38) this.remoteFgActive = true;
        else if (head === 48) this.remoteBgActive = true;
        else if (head === 4) this.remoteUnderline = sub[1] !== 0;
        continue;
      }

      const n = Number.parseInt(tok || "0", 10);
      if (Number.isNaN(n) || n === 0) {
        this.remoteFgActive = false;
        this.remoteBgActive = false;
        this.remoteReverse = false;
        this.remoteBold = false;
        this.remoteUnderline = false;
      } else if (n === 1) {
        this.remoteBold = true;
      } else if (n === 22) {
        this.remoteBold = false;
      } else if (n === 4) {
        this.remoteUnderline = true;
      } else if (n === 24) {
        this.remoteUnderline = false;
      } else if (n === 7) {
        this.remoteReverse = true;
      } else if (n === 27) {
        this.remoteReverse = false;
      } else if (n === 39) {
        this.remoteFgActive = false;
      } else if (n === 49) {
        this.remoteBgActive = false;
      } else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) {
        this.remoteFgActive = true;
      } else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) {
        this.remoteBgActive = true;
      } else if (n === 38 || n === 48) {
        if (n === 38) this.remoteFgActive = true;
        else this.remoteBgActive = true;
        const mode = Number.parseInt(parts[i + 1] || "0", 10);
        if (mode === 5) i += 2;
        else if (mode === 2) i += 4;
      }
    }
  }

  private handleCompleteCsi(seq: string): void {
    // seq starts with "\x1b[" and ends with final byte [@-~]
    const body = seq.slice(2, -1);
    const finalByte = seq.slice(-1);
    // Split parameter bytes (0x30-0x3f) from intermediate bytes (0x20-0x2f)
    const interIdx = body.search(/[\x20-\x2f]/);
    const params = interIdx === -1 ? body : body.slice(0, interIdx);
    const intermediates = interIdx === -1 ? "" : body.slice(interIdx);

    if (finalByte === "m" && intermediates === "") {
      this.updateSgrState(params);
      return;
    }

    if ((finalByte === "h" || finalByte === "l") && params.startsWith("?")) {
      const codes = params.slice(1).split(";");
      if (codes.some((c) => c === "1049" || c === "1047" || c === "47")) {
        this.inAltScreen = finalByte === "h";
      }
    }

    if (/^[A-HJ-MPSTX@dfsu]$/.test(finalByte)) {
      this.lineHasCursorControl = true;
    }
  }

  private handleCompleteOsc(seq: string): void {
    // Strip ESC ] and trailing BEL or ESC \
    const payload = seq.endsWith("\x07") ? seq.slice(2, -1) : seq.slice(2, -2);
    if (payload.startsWith("8;")) {
      const secondSemi = payload.indexOf(";", 2);
      const uri = secondSemi !== -1 ? payload.slice(secondSemi + 1) : "";
      this.inOsc8Link = uri.length > 0;
    }
  }

  processChunk(chunk: string, isAltScreenHint = false): string {
    if (!chunk) return chunk;
    if (!this.enabled) {
      return chunk;
    }

    let out = "";
    let plainStart = 0;
    let activeAltScreen = this.inAltScreen || isAltScreenHint;

    const updateLineStartFromRaw = (segment: string) => {
      if (!segment) return;
      const lastChar = segment.charCodeAt(segment.length - 1);
      this.atLineStart = lastChar === 10 || lastChar === 13;
    };

    const flushPlain = (endIdx: number) => {
      if (endIdx <= plainStart) return;
      const segment = chunk.slice(plainStart, endIdx);
      plainStart = endIdx;

      const hasLf = segment.includes("\n");
      const crWithoutLf = !hasLf && segment.includes("\r");
      const interactiveSingleChar = !hasLf && segment.length < 4;
      const hasInteractiveCtl =
        segment.includes("\b") || segment.includes("\x07") || segment.includes("\x7f") || crWithoutLf;
      const hasRemoteStyling = this.remoteFgActive || this.remoteBgActive || this.remoteReverse;

      if (
        !this.enabled ||
        activeAltScreen ||
        hasRemoteStyling ||
        hasInteractiveCtl ||
        (this.lineHasCursorControl && !hasLf) ||
        interactiveSingleChar
      ) {
        if (hasLf) this.lineHasCursorControl = false;
        updateLineStartFromRaw(segment);
        out += segment;
        return;
      }

      const opts = {
        preserveBold: this.remoteBold,
        preserveUnderline: this.remoteUnderline || this.inOsc8Link,
        atLineStart: this.atLineStart,
      };

      // Single-line fast path avoids regex split allocations
      if (!hasLf) {
        out += highlightTerminalLine(segment, opts);
        this.atLineStart = false;
        return;
      }

      const lines = segment.split(/(\r\n|\n)/);
      for (let i = 0; i < lines.length; i++) {
        const part = lines[i];
        if (!part) continue;
        if (i % 2 === 1) {
          this.lineHasCursorControl = false;
          this.atLineStart = true;
          out += part;
        } else if (this.lineHasCursorControl) {
          // Leave text preceding the first newline raw after cursor-movement CSI
          this.atLineStart = false;
          out += part;
        } else {
          out += highlightTerminalLine(part, {
            preserveBold: this.remoteBold,
            preserveUnderline: this.remoteUnderline || this.inOsc8Link,
            atLineStart: this.atLineStart,
          });
          this.atLineStart = false;
        }
      }
    };

    for (let i = 0; i < chunk.length; i++) {
      const code = chunk.charCodeAt(i);
      const ch = chunk[i];

      if (this.vtState === "GROUND") {
        const escIdx = chunk.indexOf("\x1b", i);
        if (escIdx === -1) {
          i = chunk.length;
          break;
        }
        i = escIdx;
        flushPlain(i);
        this.vtState = "ESC";
        this.seqBuf = "\x1b";
        this.escInString = false;
        plainStart = i + 1;
        continue;
      }

      plainStart = i + 1;

      if (this.vtState === "ESC") {
        this.seqBuf += ch;
        if (ch === "[") {
          this.vtState = "CSI";
        } else if (ch === "]") {
          this.vtState = "OSC";
          this.escInString = false;
        } else if (ch === "P" || ch === "X" || ch === "^" || ch === "_") {
          this.vtState = "DCS_STR";
          this.escInString = false;
        } else if (code >= 0x20 && code <= 0x2f) {
          this.vtState = "ESC_INTERMEDIATE";
        } else {
          out += this.seqBuf;
          this.seqBuf = "";
          this.vtState = "GROUND";
        }
        continue;
      }

      if (this.vtState === "ESC_INTERMEDIATE") {
        this.seqBuf += ch;
        if (code >= 0x20 && code <= 0x2f && this.seqBuf.length < MAX_VT_SEQ_CHARS) {
          continue;
        }
        out += this.seqBuf;
        this.seqBuf = "";
        this.vtState = "GROUND";
        continue;
      }

      if (this.vtState === "CSI") {
        let j = i;
        let ended = false;
        let abortedEsc = false;
        const maxTake = MAX_VT_SEQ_CHARS - this.seqBuf.length;
        const limit = Math.min(chunk.length, i + Math.max(1, maxTake));
        for (; j < limit; j++) {
          const c = chunk.charCodeAt(j);
          if (c === 0x1b) {
            abortedEsc = true;
            break;
          }
          if (c >= 0x40 && c <= 0x7e) {
            ended = true;
            break;
          }
        }
        if (abortedEsc) {
          out += this.seqBuf + chunk.slice(i, j);
          this.seqBuf = "\x1b";
          this.vtState = "ESC";
          i = j;
          plainStart = j + 1;
          continue;
        }
        if (ended) {
          this.seqBuf += chunk.slice(i, j + 1);
          this.handleCompleteCsi(this.seqBuf);
          activeAltScreen = this.inAltScreen || isAltScreenHint;
          out += this.seqBuf;
          this.seqBuf = "";
          this.vtState = "GROUND";
          i = j;
          plainStart = j + 1;
          continue;
        }
        this.seqBuf += chunk.slice(i, limit);
        if (this.seqBuf.length >= MAX_VT_SEQ_CHARS) {
          out += this.seqBuf;
          this.seqBuf = "";
          this.vtState = "GROUND";
        }
        i = limit - 1;
        plainStart = limit;
        continue;
      }

      // OSC or DCS_STR (terminated by ST = ESC \, or BEL for OSC)
      if (this.escInString) {
        this.escInString = false;
        if (ch === "\\") {
          this.seqBuf += ch;
          if (this.vtState === "OSC") this.handleCompleteOsc(this.seqBuf);
          out += this.seqBuf;
          this.seqBuf = "";
          this.vtState = "GROUND";
          plainStart = i + 1;
          continue;
        }
        if (code === 0x1b) {
          out += this.seqBuf;
          this.seqBuf = "\x1b";
          this.vtState = "ESC";
          plainStart = i + 1;
          continue;
        }
        // Unterminated OSC/DCS interrupted by a new ESC sequence: flush prior bytes and restart ESC parsing
        out += this.seqBuf.slice(0, -1);
        this.seqBuf = "\x1b";
        this.vtState = "ESC";
        i -= 1;
        plainStart = i + 1;
        continue;
      }

      const belIdx = this.vtState === "OSC" ? chunk.indexOf("\x07", i) : -1;
      const escIdx = chunk.indexOf("\x1b", i);
      const nextStop =
        belIdx !== -1 && escIdx !== -1
          ? Math.min(belIdx, escIdx)
          : belIdx !== -1
            ? belIdx
            : escIdx;
      const maxRemaining = Math.max(1, MAX_VT_SEQ_CHARS - this.seqBuf.length);
      if (nextStop === -1 || nextStop - i >= maxRemaining) {
        const end = Math.min(chunk.length, i + maxRemaining);
        this.seqBuf += chunk.slice(i, end);
        if (this.seqBuf.length >= MAX_VT_SEQ_CHARS) {
          out += this.seqBuf;
          this.seqBuf = "";
          this.vtState = "GROUND";
        }
        i = end - 1;
        plainStart = end;
        continue;
      }
      this.seqBuf += chunk.slice(i, nextStop + 1);
      if (this.vtState === "OSC" && chunk.charCodeAt(nextStop) === 0x07) {
        this.handleCompleteOsc(this.seqBuf);
        out += this.seqBuf;
        this.seqBuf = "";
        this.vtState = "GROUND";
        i = nextStop;
        plainStart = nextStop + 1;
        continue;
      }
      // Hit 0x1b at nextStop: check if immediately followed by '\' or interrupted by another escape
      if (nextStop + 1 < chunk.length) {
        if (chunk[nextStop + 1] === "\\") {
          this.seqBuf += "\\";
          if (this.vtState === "OSC") this.handleCompleteOsc(this.seqBuf);
          out += this.seqBuf;
          this.seqBuf = "";
          this.vtState = "GROUND";
          i = nextStop + 1;
          plainStart = nextStop + 2;
          continue;
        }
        // Unterminated OSC/DCS followed by another ESC sequence (e.g. ESC [ ...): recover cleanly
        out += this.seqBuf.slice(0, -1);
        this.seqBuf = "\x1b";
        this.vtState = "ESC";
        i = nextStop;
        plainStart = nextStop + 1;
        continue;
      }
      this.escInString = true;
      if (this.seqBuf.length >= MAX_VT_SEQ_CHARS) {
        out += this.seqBuf;
        this.seqBuf = "";
        this.vtState = "GROUND";
        this.escInString = false;
      }
      i = nextStop;
      plainStart = nextStop + 1;
    }

    if (this.vtState === "GROUND") {
      flushPlain(chunk.length);
    }

    return out;
  }
}
