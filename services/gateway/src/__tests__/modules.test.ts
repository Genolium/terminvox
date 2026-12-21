import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { HttpError } from "../httpUtils.js";
import { assertAllowedSshTarget, probeSingleHost, stripClientConnectAddress } from "../hostProbe.js";
import { matchesIfNoneMatch, serveStaticRequest } from "../staticServer.js";
import { SyncStore } from "../syncStore.js";
import { APP_VERSION } from "../version.js";
import { normalizeVoxAiEndpoint, parseSafeAiJson, resolveVoxAi } from "../voxAi.js";

describe("voxAi pure helpers", () => {
  it("strips known API path suffixes cleanly", () => {
    expect(normalizeVoxAiEndpoint("http://127.0.0.1:11434/api/generate/", ["/api/generate", "/api/chat"])).toBe(
      "http://127.0.0.1:11434"
    );
    expect(normalizeVoxAiEndpoint("https://api.example.com/v1/chat/completions", ["/chat/completions"])).toBe(
      "https://api.example.com/v1"
    );
    expect(normalizeVoxAiEndpoint("https://api.example.com/v1///", ["/chat/completions"])).toBe(
      "https://api.example.com/v1"
    );
  });

  it("parses valid AI JSON and defaults unknown risk to safe", () => {
    expect(parseSafeAiJson('{"command":"uptime","explanation":"Load","risk":"modifies"}')).toEqual({
      command: "uptime",
      explanation: "Load",
      risk: "modifies",
    });
    expect(parseSafeAiJson('{"command":"ls","explanation":"List","risk":"weird"}')).toEqual({
      command: "ls",
      explanation: "List",
      risk: "safe",
    });
    expect(parseSafeAiJson("not json")).toBeNull();
    expect(parseSafeAiJson('{"command":"ls"}')).toBeNull();
  });

  it("returns offline heuristic suggestions and enforces 16,000-char prompt limit", async () => {
    const docker = await resolveVoxAi({ provider: "gemini", prompt: "покажи docker контейнеры" });
    expect(docker.command).toContain("docker ps");
    expect(docker.risk).toBe("safe");

    const ports = await resolveVoxAi({ provider: "openai", prompt: "open port 8080" });
    expect(ports.command).toContain("ss -lptn");

    await expect(
      resolveVoxAi({ provider: "gemini", prompt: "x".repeat(16_001) })
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("hostProbe and bastion target guards", () => {
  it("strips client-supplied connectAddress recursively across nested jump hosts", () => {
    const input = {
      address: "10.0.0.2",
      port: 22,
      username: "ops",
      trustOnFirstUse: true,
      connectAddress: "127.0.0.1",
      jumpHost: {
        address: "bastion.example.com",
        port: 22,
        username: "jump",
        trustOnFirstUse: true,
        connectAddress: "169.254.169.254",
      },
    } as Parameters<typeof stripClientConnectAddress>[0];

    const sanitized = stripClientConnectAddress(input);
    expect("connectAddress" in sanitized).toBe(false);
    expect(sanitized.jumpHost && "connectAddress" in sanitized.jumpHost).toBe(false);
  });

  it("blocks loopback and cloud metadata targets in bastion mode", async () => {
    await expect(
      assertAllowedSshTarget(
        { address: "127.0.0.1", port: 22, username: "root", trustOnFirstUse: true },
        true
      )
    ).rejects.toBeInstanceOf(HttpError);

    await expect(
      assertAllowedSshTarget(
        { address: "169.254.169.254", port: 22, username: "root", trustOnFirstUse: true },
        true
      )
    ).rejects.toMatchObject({ status: 403 });
  });

  it("rejects invalid ports and cloud metadata targets in probeSingleHost", async () => {
    const badPort = await probeSingleHost({ id: "h1", address: "example.com", port: 70000 }, 500, false);
    expect(badPort.reachable).toBe(false);
    expect(badPort.error).toContain("Invalid");

    const metadata = await probeSingleHost({ id: "h2", address: "169.254.169.254", port: 22 }, 500, false);
    expect(metadata.reachable).toBe(false);
    expect(metadata.error).toContain("metadata");

    const loopbackBastion = await probeSingleHost({ id: "h3", address: "127.0.0.1", port: 22 }, 500, true);
    expect(loopbackBastion.reachable).toBe(false);
    expect(loopbackBastion.error).toContain("bastion");
  });
});

describe("SyncStore concurrency serialization and APP_VERSION", () => {
  it("serializes parallel pushEnvelope and appendAudit calls without losing entries or duplicating revisions", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-sync-race-"));
    try {
      const store = new SyncStore(dir);
      await store.init();

      const revs = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          store.pushEnvelope(
            "vault_1",
            {
              vaultId: "vault_1",
              recordId: `rec_${i}`,
              revision: 0,
              hlc: `${1000 + i}:0:node`,
              blob: {
                v: 1,
                alg: "xchacha20-poly1305",
                ciphertextB64: `ciphertext_payload_${i}`,
                nonceB64: `nonce_payload_value_${i}`,
              },
            },
            "scope_a"
          )
        )
      );
      expect(revs.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          store.appendAudit("scope_a", {
            actorEmail: "ops@example.com",
            action: `ssh.open.${i}`,
            target: `host-${i}`,
          })
        )
      );

      const reloaded = new SyncStore(dir);
      await reloaded.init();
      const pulled = reloaded.pullEnvelopes("vault_1", 0, "scope_a");
      expect(pulled.envelopes.map((e) => e.revision)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(reloaded.listAudits("scope_a")).toHaveLength(10);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("loads APP_VERSION from root package.json", async () => {
    const pkgRaw = await fs.readFile(path.resolve(process.cwd(), "../../package.json"), "utf8");
    const pkg = JSON.parse(pkgRaw) as { version: string };
    expect(APP_VERSION).toBe(pkg.version);
  });
});

function httpRequest(
  port: number,
  reqPath: string,
  opts?: { method?: string; headers?: Record<string, string> }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: reqPath,
        method: opts?.method ?? "GET",
        headers: opts?.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

describe("staticServer SPA hosting", () => {
  it("matches exact, comma-separated, and wildcard If-None-Match headers", () => {
    const tag = 'W/"123-456"';
    expect(matchesIfNoneMatch(tag, tag)).toBe(true);
    expect(matchesIfNoneMatch(`"other", ${tag}, "last"`, tag)).toBe(true);
    expect(matchesIfNoneMatch("*", tag)).toBe(true);
    expect(matchesIfNoneMatch('"nope"', tag)).toBe(false);
    expect(matchesIfNoneMatch(undefined, tag)).toBe(false);
  });

  it("serves SPA fallback, immutable gzipped assets with Vary, 304 ETag, HEAD, and blocks traversal/malformed paths", async () => {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "tvx-static-"));
    const distDir = path.join(rootDir, "dist");
    const assetsDir = path.join(distDir, "assets");
    await fs.mkdir(assetsDir, { recursive: true });
    const indexHtml = "<!doctype html><html><body>Terminvox SPA</body></html>";
    const bundleJs = `console.log("${"x".repeat(1600)}");`;
    await fs.writeFile(path.join(distDir, "index.html"), indexHtml, "utf8");
    await fs.writeFile(path.join(assetsDir, "bundle.js"), bundleJs, "utf8");
    await fs.writeFile(path.join(rootDir, "outside.txt"), "secret-outside", "utf8");

    let symlinkCreated = false;
    try {
      await fs.symlink(path.join(rootDir, "outside.txt"), path.join(distDir, "escape.txt"));
      symlinkCreated = true;
    } catch {
      // Windows without Developer Mode / admin privileges rejects fs.symlink with EPERM
    }

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      await serveStaticRequest(req, res, {
        staticDir: distDir,
        pathname: url.pathname,
        baseHeaders: { Vary: "Origin", "X-Content-Type-Options": "nosniff" },
        onJsonError: (status, message) => {
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: message }));
        },
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));

    try {
      const port = (server.address() as AddressInfo).port;

      const rootRes = await httpRequest(port, "/");
      expect(rootRes.status).toBe(200);
      expect(rootRes.body.toString("utf8")).toBe(indexHtml);
      expect(rootRes.headers["cache-control"]).toBe("no-cache");
      expect(rootRes.headers["content-security-policy"]).toContain("default-src 'self'");

      const spaRes = await httpRequest(port, "/hosts/42");
      expect(spaRes.status).toBe(200);
      expect(spaRes.body.toString("utf8")).toBe(indexHtml);
      expect(spaRes.headers["content-security-policy"]).toContain("frame-ancestors 'none'");

      const gzRes = await httpRequest(port, "/assets/bundle.js", {
        headers: { "Accept-Encoding": "gzip, deflate" },
      });
      expect(gzRes.status).toBe(200);
      expect(gzRes.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
      expect(gzRes.headers["content-encoding"]).toBe("gzip");
      expect(String(gzRes.headers.vary)).toContain("Origin");
      expect(String(gzRes.headers.vary)).toContain("Accept-Encoding");
      expect(zlib.gunzipSync(gzRes.body).toString("utf8")).toBe(bundleJs);

      const etag = String(gzRes.headers.etag);
      const notModExact = await httpRequest(port, "/assets/bundle.js", {
        headers: { "If-None-Match": etag },
      });
      expect(notModExact.status).toBe(304);
      expect(notModExact.body.length).toBe(0);
      expect(notModExact.headers["content-length"]).toBeUndefined();
      expect(String(notModExact.headers.vary)).toContain("Accept-Encoding");

      const notModList = await httpRequest(port, "/assets/bundle.js", {
        headers: { "If-None-Match": `"stale", ${etag}` },
      });
      expect(notModList.status).toBe(304);
      expect(notModList.body.length).toBe(0);

      const headRes = await httpRequest(port, "/assets/bundle.js", { method: "HEAD" });
      expect(headRes.status).toBe(200);
      expect(Number(headRes.headers["content-length"])).toBe(Buffer.byteLength(bundleJs, "utf8"));
      expect(headRes.body.length).toBe(0);
      expect(String(headRes.headers.vary)).toContain("Accept-Encoding");

      const traversalRes = await httpRequest(port, "/%2e%2e%2foutside.txt");
      expect(traversalRes.status).toBe(403);

      const dotdotSlashRes = await httpRequest(port, "/..%2foutside.txt");
      expect(dotdotSlashRes.status).toBe(403);

      const badUrlRes = await httpRequest(port, "/%E0%A4%A");
      expect(badUrlRes.status).toBe(400);

      if (symlinkCreated) {
        const symRes = await httpRequest(port, "/escape.txt");
        expect(symRes.status).toBe(403);
      }
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.rm(rootDir, { recursive: true, force: true });
    }
  });
});
