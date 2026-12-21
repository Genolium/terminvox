import { isNewerVersion } from "@terminvox/core";
import type { ReleaseAssetInfo, UpdateCheckResult } from "@terminvox/transport";
import { APP_VERSION } from "./version.js";

const CACHE_TTL_MS = 15 * 60 * 1000;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

let cachedResult: { data: UpdateCheckResult; repo: string; expiresAt: number } | null = null;

export function resetUpdateCheckerCache(): void {
  cachedResult = null;
}

function isAllowedGithubUrl(raw: unknown, allowObjects: boolean): raw is string {
  if (typeof raw !== "string") return false;
  if (raw.startsWith("https://github.com/")) return true;
  if (allowObjects && raw.startsWith("https://objects.githubusercontent.com/")) return true;
  return false;
}

interface GithubReleaseResponse {
  tag_name?: unknown;
  name?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  body?: unknown;
  assets?: Array<{ name?: unknown; browser_download_url?: unknown; size?: unknown }>;
}

export async function checkLatestGithubRelease(opts?: {
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
  repoOverride?: string;
}): Promise<UpdateCheckResult> {
  const repo = (opts?.repoOverride || process.env.TERMINVOX_UPDATE_REPO || "Genolium/terminvox").trim();
  if (!REPO_RE.test(repo)) {
    throw new Error("Invalid TERMINVOX_UPDATE_REPO format");
  }

  const now = Date.now();
  const useCache = !opts?.forceRefresh && !opts?.fetchImpl;
  if (useCache && cachedResult && cachedResult.repo === repo && now < cachedResult.expiresAt) {
    return cachedResult.data;
  }

  const fetchFn = opts?.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6_000);
  timer.unref?.();
  let res: Response;
  try {
    res = await fetchFn(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `Terminvox/${APP_VERSION}`,
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    throw new Error(`GitHub Releases check failed with HTTP ${res.status}`);
  }

  const raw = (await res.json()) as GithubReleaseResponse;
  const tagRaw = typeof raw.tag_name === "string" ? raw.tag_name.trim() : "";
  const latestVersion = tagRaw.replace(/^v/i, "") || APP_VERSION;
  const releaseUrl = isAllowedGithubUrl(raw.html_url, false)
    ? raw.html_url
    : `https://github.com/${repo}/releases/latest`;
  const releaseName = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 160) : tagRaw || latestVersion;
  const publishedAt = typeof raw.published_at === "string" ? raw.published_at : "";
  const notesSnippet = typeof raw.body === "string" ? raw.body.replace(/\r\n/g, "\n").trim().slice(0, 600) : "";

  const assets: ReleaseAssetInfo[] = [];
  if (Array.isArray(raw.assets)) {
    for (const a of raw.assets.slice(0, 32)) {
      if (typeof a?.name !== "string" || !isAllowedGithubUrl(a?.browser_download_url, true)) continue;
      assets.push({
        name: a.name.slice(0, 160),
        downloadUrl: a.browser_download_url,
        size: typeof a.size === "number" && Number.isFinite(a.size) && a.size >= 0 ? a.size : 0,
      });
    }
  }

  const data: UpdateCheckResult = {
    currentVersion: APP_VERSION,
    latestVersion,
    updateAvailable: isNewerVersion(APP_VERSION, latestVersion),
    releaseUrl,
    releaseName,
    publishedAt,
    notesSnippet,
    assets,
    checkedAt: now,
    source: "gateway",
    signedAutoUpdateSupported: false,
  };

  if (!opts?.fetchImpl) {
    cachedResult = { data, repo, expiresAt: now + CACHE_TTL_MS };
  }
  return data;
}
