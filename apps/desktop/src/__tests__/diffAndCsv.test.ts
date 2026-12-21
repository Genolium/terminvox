import { describe, expect, it } from "vitest";
import type { HostConfig, HostGroup, IdentityRecord } from "@terminvox/core";
import {
  buildDiffSummary,
  csvSafeCell,
  escapeMarkdownFence,
  exportHostsToCsv,
  formatCsvWithBom,
  formatEnvVarsText,
  formatUptimeCompact,
  parseCloudInventoryJson,
  parseEnvVarsText,
} from "../utils/textHelpers";

describe("LCS unified diff and CSV sanitization helpers", () => {
  it("detects identical content cleanly", () => {
    expect(buildDiffSummary("a\nb\nc", "a\nb\nc")).toBe("Изменений нет.");
  });

  it("handles top-line insertion cleanly without false diffs on shifted trailing lines", () => {
    const orig = ["line1", "line2", "line3", "line4", "line5"].join("\n");
    const updated = ["inserted", "line1", "line2", "line3", "line4", "line5"].join("\n");
    const diff = buildDiffSummary(orig, updated);
    const lines = diff.split("\n");
    expect(lines[0]).toBe("+ inserted");
    expect(lines.some((l) => l.startsWith("- "))).toBe(false);
    expect(lines).toContain("  line1");
  });

  it("shows modification with surrounding context and elides distant unchanged lines", () => {
    const orig = Array.from({ length: 10 }, (_, i) => `row-${i}`).join("\n");
    const next = Array.from({ length: 10 }, (_, i) => (i === 5 ? "row-5-edited" : `row-${i}`)).join("\n");
    const diff = buildDiffSummary(orig, next);
    expect(diff).toContain("- row-5");
    expect(diff).toContain("+ row-5-edited");
    expect(diff).toContain("  row-4");
    expect(diff).toContain("  row-6");
    expect(diff).toContain("...");
  });

  it("falls back gracefully above 800 lines per side", () => {
    const orig = Array.from({ length: 850 }, (_, i) => `l-${i}`).join("\n");
    const updated = Array.from({ length: 850 }, (_, i) => (i === 400 ? "l-400-mod" : `l-${i}`)).join("\n");
    const diff = buildDiffSummary(orig, updated);
    expect(diff).toContain("- l-400");
    expect(diff).toContain("+ l-400-mod");
  });

  it("guards CSV cells against formula injection and escapes quotes", () => {
    expect(csvSafeCell('=cmd|"calc"!A0')).toBe('"\'=cmd|""calc""!A0"');
    expect(csvSafeCell("+SUM(A1:A2)")).toBe('"\'+SUM(A1:A2)"');
    expect(csvSafeCell("-1+1")).toBe('"\'-1+1"');
    expect(csvSafeCell("@evil")).toBe('"\'@evil"');
    expect(csvSafeCell(" =1+1")).toBe('"\' =1+1"');
    expect(csvSafeCell("\n+cmd")).toBe('"\'\n+cmd"');
    expect(csvSafeCell("\t@evil")).toBe('"\'\t@evil"');
    expect(csvSafeCell('plain "text"')).toBe('"plain ""text"""');
  });

  it("formats CSV with UTF-8 BOM and escapes Markdown code fences safely", () => {
    const csv = formatCsvWithBom(["A", "B"], [["=1+1", 'say "hi"']]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("\r\n");
    expect(csv).toContain('"\'=1+1"');

    expect(escapeMarkdownFence("plain text")).toBe("```");
    expect(escapeMarkdownFence("contains ``` fence")).toBe("````");
    expect(escapeMarkdownFence("``````")).toBe("```````");
  });

  it("parses Tailscale, Hetzner, DigitalOcean, AWS EC2, and rejects invalid addresses", () => {
    const tsHosts = parseCloudInventoryJson(
      JSON.stringify({
        Peer: {
          p1: { HostName: "edge-01", DNSName: "edge-01.tail.ts.net.", TailscaleIPs: ["100.64.0.10"], OS: "linux" },
          bad: { HostName: "bad", TailscaleIPs: ["-flag-host"] },
        },
      }),
      "v1",
      100
    );
    expect(tsHosts).toHaveLength(1);
    expect(tsHosts[0].label).toBe("edge-01");
    expect(tsHosts[0].address).toBe("100.64.0.10");
    expect(tsHosts[0].tags).toContain("tailscale");

    const hzHosts = parseCloudInventoryJson(
      JSON.stringify({
        servers: [
          {
            name: "hz-api",
            public_net: { ipv4: { ip: "198.51.100.20" } },
            labels: { role: "api" },
            server_type: { name: "cx22" },
            datacenter: { name: "fsn1-dc14" },
          },
        ],
      }),
      "v1",
      100
    );
    expect(hzHosts).toHaveLength(1);
    expect(hzHosts[0].address).toBe("198.51.100.20");
    expect(hzHosts[0].tags).toContain("hetzner");
    expect(hzHosts[0].notes).toContain("cx22");

    const doHosts = parseCloudInventoryJson(
      JSON.stringify({
        droplets: [
          {
            name: "do-web",
            networks: {
              v4: [
                { type: "private", ip_address: "10.10.0.2" },
                { type: "public", ip_address: "203.0.113.5" },
              ],
            },
            tags: ["web"],
            region: { slug: "fra1" },
            size_slug: "s-1vcpu-1gb",
          },
        ],
      }),
      "v1",
      100
    );
    expect(doHosts).toHaveLength(1);
    expect(doHosts[0].address).toBe("203.0.113.5");
    expect(doHosts[0].tags).toEqual(["digitalocean", "web"]);

    const awsHosts = parseCloudInventoryJson(
      JSON.stringify({
        Reservations: [
          {
            Instances: [
              {
                InstanceId: "i-abc123",
                PublicIpAddress: "198.51.100.77",
                InstanceType: "t3.small",
                Placement: { AvailabilityZone: "eu-central-1a" },
                Tags: [
                  { Key: "Name", Value: "prod-gateway" },
                  { Key: "Team", Value: "infra" },
                ],
              },
              { InstanceId: "i-bad", PublicIpAddress: "bad host with spaces" },
            ],
          },
        ],
      }),
      "v1",
      100
    );
    expect(awsHosts).toHaveLength(1);
    expect(awsHosts[0].label).toBe("prod-gateway");
    expect(awsHosts[0].address).toBe("198.51.100.77");
    expect(awsHosts[0].tags).toEqual(["aws-ec2", "infra"]);
  });

  it("exports hosts to formula-safe UTF-8 BOM CSV without leaking secrets", () => {
    const groups = new Map<string, HostGroup>([
      ["g1", { id: "g1", vaultId: "v1", parentId: null, name: "Production", username: "deploy", updatedAt: 1, hlc: "1:0:d" }],
    ]);
    const ids = new Map<string, IdentityRecord>([
      [
        "id1",
        {
          id: "id1",
          vaultId: "v1",
          label: "Ops",
          username: "ubuntu",
          password: "SUPER_SECRET_PASSWORD",
          updatedAt: 1,
          hlc: "1:0:d",
        },
      ],
    ]);
    const hosts: HostConfig[] = [
      {
        id: "h1",
        vaultId: "v1",
        groupId: "g1",
        identityId: "id1",
        label: "=HYPERLINK(\"https://evil\")",
        address: "198.51.100.10",
        port: 2222,
        protocol: "ssh",
        environment: "prod",
        tags: ["web", "edge"],
        notes: "+cmd|calc",
        password: "INLINE_SECRET_PASSWORD",
        legacyKex: false,
        agentForwarding: false,
        keepAliveSec: 15,
        updatedAt: 1,
        hlc: "1:0:d",
      },
    ];

    const csv = exportHostsToCsv(hosts, groups, ids, new Map(), "terminvox-aether");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("ubuntu");
    expect(csv).toContain("Production");
    expect(csv).toContain("\"'=HYPERLINK");
    expect(csv).toContain("\"'+cmd|calc\"");
    expect(csv).not.toContain("SUPER_SECRET_PASSWORD");
    expect(csv).not.toContain("INLINE_SECRET_PASSWORD");
  });

  it("formats gateway uptime compactly in Russian", () => {
    expect(formatUptimeCompact(-5)).toBe("0с");
    expect(formatUptimeCompact(45)).toBe("45с");
    expect(formatUptimeCompact(125)).toBe("2м 5с");
    expect(formatUptimeCompact(7320)).toBe("2ч 2м");
    expect(formatUptimeCompact(93600)).toBe("1д 2ч");
  });

  it("round-trips SetEnv envVars text and rejects invalid keys, controls, and >128 entries", () => {
    expect(formatEnvVarsText(undefined)).toBe("");
    expect(formatEnvVarsText({ Z_VAR: "last", A_VAR: "a=1=b" })).toBe("A_VAR=a=1=b\nZ_VAR=last");

    const parsed = parseEnvVarsText("# comment\n\nOPTS=a=1\nAPP_ENV=prod\r\n");
    expect(parsed.error).toBeUndefined();
    expect(parsed.envVars).toEqual({ OPTS: "a=1", APP_ENV: "prod" });

    expect(parseEnvVarsText("   \n# only comment").envVars).toBeUndefined();
    expect(parseEnvVarsText("BROKEN_LINE").error).toContain("KEY=VALUE");
    expect(parseEnvVarsText("1INVALID=foo").error).toContain("Недопустимое имя");
    expect(parseEnvVarsText("BAD_CTRL=abc\x07def").error).toContain("управляющие символы");

    const tooMany = Array.from({ length: 129 }, (_, i) => `VAR_${i}=ok`).join("\n");
    expect(parseEnvVarsText(tooMany).error).toContain("128");
  });
});
