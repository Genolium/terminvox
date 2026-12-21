import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HttpError } from "../httpUtils.js";
import { assertAllowedSshTarget, probeSingleHost, stripClientConnectAddress } from "../hostProbe.js";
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
