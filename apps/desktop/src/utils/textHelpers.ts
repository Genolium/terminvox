export function csvSafeCell(val: unknown): string {
  const s = String(val ?? "");
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildDiffSummary(original: string, updated: string): string {
  if (original === updated) return "Изменений нет.";
  const a = original.split("\n");
  const b = updated.split("\n");
  const m = a.length;
  const n = b.length;

  // Compute exact LCS DP for files up to 800 lines per side; fall back to bounded scan above
  if (m <= 800 && n <= 800) {
    const dp = new Int32Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (a[i] === b[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }
    const ops: Array<{ kind: " " | "-" | "+"; line: string }> = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        ops.push({ kind: " ", line: a[i] });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        ops.push({ kind: "-", line: a[i] });
        i += 1;
      } else {
        ops.push({ kind: "+", line: b[j] });
        j += 1;
      }
    }
    while (i < m) ops.push({ kind: "-", line: a[i++] });
    while (j < n) ops.push({ kind: "+", line: b[j++] });

    const out: string[] = [];
    for (let k = 0; k < ops.length; k++) {
      const nearChange =
        ops[k].kind !== " " ||
        (k > 0 && ops[k - 1].kind !== " ") ||
        (k + 1 < ops.length && ops[k + 1].kind !== " ");
      if (nearChange) {
        out.push(`${ops[k].kind} ${ops[k].line}`);
      } else if (out.length > 0 && out[out.length - 1] !== "...") {
        out.push("...");
      }
    }
    return out.length > 0 ? out.join("\n") : "Изменений нет.";
  }

  let prefix = 0;
  while (prefix < m && prefix < n && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (m - 1 - suffix > prefix && n - 1 - suffix > prefix && a[m - 1 - suffix] === b[n - 1 - suffix]) {
    suffix += 1;
  }
  const out: string[] = [];
  for (let i = prefix; i < m - suffix; i++) out.push(`- ${a[i]}`);
  for (let j = prefix; j < n - suffix; j++) out.push(`+ ${b[j]}`);
  return out.length > 0 ? out.join("\n") : "Изменений нет.";
}
