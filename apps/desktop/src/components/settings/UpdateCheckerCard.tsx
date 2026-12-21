import { useState } from "react";
import { Button } from "glisse";
import { isNewerVersion, pickPlatformReleaseAsset } from "@terminvox/core";
import type { ReleaseAssetInfo, UpdateCheckResult } from "@terminvox/transport";
import { backend, isMixedContentBlocked, useTerminvoxStore } from "../../store/useTerminvoxStore";
import { DESKTOP_APP_VERSION } from "../../utils/appVersion";

function detectClientPlatform(): string {
  if (typeof navigator === "undefined") return "";
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("android")) return "android";
  if (ua.includes("win")) return "win32";
  if (ua.includes("mac")) return "darwin";
  if (ua.includes("linux")) return "linux";
  return "";
}

function isSafeGithubUrl(raw: unknown, allowObjects: boolean): raw is string {
  if (typeof raw !== "string") return false;
  if (raw.startsWith("https://github.com/")) return true;
  if (allowObjects && raw.startsWith("https://objects.githubusercontent.com/")) return true;
  return false;
}

async function fetchDirectGithubRelease(): Promise<UpdateCheckResult> {
  const res = await fetch("https://api.github.com/repos/Genolium/terminvox/releases/latest", {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!res.ok) {
    throw new Error(`GitHub API вернул HTTP ${res.status}`);
  }
  const raw = (await res.json()) as {
    tag_name?: unknown;
    name?: unknown;
    html_url?: unknown;
    published_at?: unknown;
    body?: unknown;
    assets?: Array<{ name?: unknown; browser_download_url?: unknown; size?: unknown }>;
  };
  const tagRaw = typeof raw.tag_name === "string" ? raw.tag_name.trim() : "";
  const latestVersion = tagRaw.replace(/^v/i, "") || DESKTOP_APP_VERSION;
  const releaseUrl = isSafeGithubUrl(raw.html_url, false)
    ? raw.html_url
    : "https://github.com/Genolium/terminvox/releases/latest";
  const assets: ReleaseAssetInfo[] = [];
  if (Array.isArray(raw.assets)) {
    for (const a of raw.assets.slice(0, 32)) {
      if (typeof a?.name !== "string" || !isSafeGithubUrl(a?.browser_download_url, true)) continue;
      assets.push({
        name: a.name.slice(0, 160),
        downloadUrl: a.browser_download_url,
        size: typeof a.size === "number" && Number.isFinite(a.size) ? a.size : 0,
      });
    }
  }
  return {
    currentVersion: DESKTOP_APP_VERSION,
    latestVersion,
    updateAvailable: isNewerVersion(DESKTOP_APP_VERSION, latestVersion),
    releaseUrl,
    releaseName: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : tagRaw || latestVersion,
    publishedAt: typeof raw.published_at === "string" ? raw.published_at : "",
    notesSnippet: typeof raw.body === "string" ? raw.body.trim().slice(0, 600) : "",
    assets,
    checkedAt: Date.now(),
    source: "github-direct",
    signedAutoUpdateSupported: false,
  };
}

export function UpdateCheckerCard() {
  const gatewayOnline = useTerminvoxStore((s) => s.gatewayOnline);
  const syncServerUrl = useTerminvoxStore((s) => s.syncServerUrl);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleCheck = async () => {
    if (checking) return;
    setChecking(true);
    setErrorMsg(null);
    try {
      let res: UpdateCheckResult;
      if (gatewayOnline && !isMixedContentBlocked(syncServerUrl)) {
        try {
          res = await backend.checkUpdates();
        } catch {
          res = await fetchDirectGithubRelease();
        }
      } else {
        res = await fetchDirectGithubRelease();
      }
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Не удалось проверить обновления");
    } finally {
      setChecking(false);
    }
  };

  const matchedAsset = result ? pickPlatformReleaseAsset(result.assets, detectClientPlatform()) : null;
  const formattedDate =
    result?.publishedAt && Number.isFinite(Date.parse(result.publishedAt))
      ? new Date(result.publishedAt).toLocaleDateString("ru-RU")
      : "";

  return (
    <div
      style={{
        borderTop: "1px solid var(--tvx-border)",
        paddingTop: 12,
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 13, fontWeight: 600 }}>{`Обновления · текущая v${DESKTOP_APP_VERSION}`}</span>
          <span style={{ fontSize: 11, color: "var(--tvx-muted)" }}>
            Релизы загружаются вручную с GitHub Releases (автоустановка без подписи отключена).
          </span>
        </div>
        <Button size="sm" loading={checking} disabled={checking} onClick={() => void handleCheck()}>
          Проверить обновления
        </Button>
      </div>

      {errorMsg && (
        <div role="alert" style={{ fontSize: 12, color: "var(--tvx-danger)" }}>
          {errorMsg}
        </div>
      )}

      {result && (
        <div
          role="status"
          style={{
            padding: "10px 12px",
            borderRadius: 10,
            border: result.updateAvailable ? "1px solid var(--tvx-accent-border)" : "1px solid var(--tvx-border)",
            background: result.updateAvailable ? "var(--tvx-accent-soft)" : "var(--tvx-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 6,
            fontSize: 12,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <strong style={{ color: result.updateAvailable ? "var(--tvx-accent)" : "var(--tvx-emerald)" }}>
              {result.updateAvailable
                ? `Доступна новая версия v${result.latestVersion}`
                : `У вас актуальная версия (последний релиз v${result.latestVersion})`}
            </strong>
            <span style={{ fontFamily: "var(--tvx-mono)", fontSize: 11, color: "var(--tvx-muted)" }}>
              {`${formattedDate ? `${formattedDate} · ` : ""}${result.source === "gateway" ? "через шлюз" : "GitHub"}`}
            </span>
          </div>
          {result.updateAvailable && result.notesSnippet && (
            <div style={{ color: "var(--tvx-text-secondary)", whiteSpace: "pre-wrap", maxHeight: 96, overflowY: "auto" }}>
              {result.notesSnippet}
            </div>
          )}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            {matchedAsset && result.updateAvailable && (
              <a
                href={matchedAsset.downloadUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: "var(--tvx-accent)", fontWeight: 600, textDecoration: "underline" }}
              >
                {`Скачать ${matchedAsset.name}`}
              </a>
            )}
            <a
              href={result.releaseUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "var(--tvx-text-secondary)", textDecoration: "underline" }}
            >
              Открыть релиз на GitHub
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
