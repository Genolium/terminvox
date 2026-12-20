import net from "node:net";

export type IpHostClass = "loopback" | "metadata" | "private" | "public";

/**
 * Parses any valid IPv6 address (compressed, expanded, with optional zone ID, brackets,
 * or embedded dotted-quad IPv4 suffix) into 8 16-bit big-endian segments.
 * Returns null if malformed.
 */
export function expandIpv6(rawIp: string): number[] | null {
  let ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);
  if (!ip) return null;

  // Normalize embedded trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1, 0:0:0:0:0:ffff:169.254.169.254)
  const lastColon = ip.lastIndexOf(":");
  if (lastColon !== -1) {
    const tail = ip.slice(lastColon + 1);
    if (tail.includes(".")) {
      if (net.isIP(tail) !== 4) return null;
      const octets = tail.split(".").map((n) => Number.parseInt(n, 10));
      const hi = ((octets[0] << 8) | octets[1]).toString(16);
      const lo = ((octets[2] << 8) | octets[3]).toString(16);
      ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
    }
  }

  const halves = ip.split("::");
  if (halves.length > 2) return null;

  const parsePart = (p: string): number[] | null => {
    if (!p) return [];
    const groups = p.split(":");
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
      const val = Number.parseInt(g, 16);
      if (!Number.isFinite(val) || val < 0 || val > 0xffff) return null;
      out.push(val);
    }
    return out;
  };

  const left = parsePart(halves[0]);
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function segsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function classifyIpv4(ip: string): IpHostClass {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return "metadata";
  }
  const [a, b] = parts;
  if (a === 0) return "metadata"; // 0.0.0.0/8 (unspecified / this-host)
  if (a === 127) return "loopback"; // 127.0.0.0/8
  if (a === 169 && b === 254) return "metadata"; // Link-local / AWS/GCP/Azure IMDS
  if (a === 100 && b === 100 && parts[2] === 100 && parts[3] === 200) return "metadata"; // Alibaba IMDS
  if (a === 10) return "private"; // RFC1918
  if (a === 172 && b >= 16 && b <= 31) return "private"; // RFC1918
  if (a === 192 && b === 168) return "private"; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return "private"; // CGNAT 100.64.0.0/10
  if (a >= 224) return "private"; // Multicast (224.0.0.0/4) + reserved (240.0.0.0/4)
  return "public";
}

/**
 * Canonical IP / hostname classifier defending against expanded IPv6, IPv4-mapped,
 * IPv4-translated, IPv4-compatible, NAT64, zone IDs, and well-known cloud metadata names.
 */
export function classifyIpOrHost(raw: string): IpHostClass {
  let host = raw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const zoneIdx = host.indexOf("%");
  if (zoneIdx !== -1) host = host.slice(0, zoneIdx);
  if (!host) return "metadata";

  if (host === "localhost" || host.endsWith(".localhost")) {
    return "loopback";
  }
  if (
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host === "metadata.azure.internal" ||
    host === "instance-data" ||
    host.endsWith(".metadata.google.internal")
  ) {
    return "metadata";
  }

  const ver = net.isIP(host);
  if (ver === 4) {
    return classifyIpv4(host);
  }
  if (ver === 6) {
    const segs = expandIpv6(host);
    if (!segs) return "metadata";

    const isZero = (start: number, end: number) => {
      for (let i = start; i < end; i++) {
        if (segs[i] !== 0) return false;
      }
      return true;
    };

    // :: (unspecified) and ::1 (loopback) in any representation
    if (isZero(0, 7)) {
      if (segs[7] === 0) return "metadata";
      if (segs[7] === 1) return "loopback";
      // Deprecated IPv4-compatible ::a.b.c.d
      return classifyIpv4(segsToIpv4(segs[6], segs[7]));
    }

    // IPv4-mapped ::ffff:a.b.c.d (including 0:0:0:0:0:ffff:xxxx:xxxx)
    if (isZero(0, 5) && segs[5] === 0xffff) {
      return classifyIpv4(segsToIpv4(segs[6], segs[7]));
    }

    // IPv4-translated ::ffff:0:a.b.c.d
    if (isZero(0, 4) && segs[4] === 0xffff && segs[5] === 0) {
      return classifyIpv4(segsToIpv4(segs[6], segs[7]));
    }

    // Deprecated IPv4-compatible with non-zero upper 16 bits of IPv4 (::x.y.z.w)
    if (isZero(0, 6)) {
      return classifyIpv4(segsToIpv4(segs[6], segs[7]));
    }

    // AWS EC2 IMDSv2 IPv6 endpoint fd00:ec2::254 in any representation
    if (
      segs[0] === 0xfd00 &&
      segs[1] === 0x0ec2 &&
      isZero(2, 7) &&
      segs[7] === 0x0254
    ) {
      return "metadata";
    }

    // NAT64 well-known/local prefix 64:ff9b::/96 or 64:ff9b:1::/48
    if (segs[0] === 0x0064 && segs[1] === 0xff9b) {
      const embedded = classifyIpv4(segsToIpv4(segs[6], segs[7]));
      return embedded === "metadata" || embedded === "loopback" ? embedded : "private";
    }

    if ((segs[0] & 0xffc0) === 0xfe80) return "metadata"; // fe80::/10 link-local
    if ((segs[0] & 0xffc0) === 0xfec0) return "private"; // fec0::/10 deprecated site-local
    if ((segs[0] & 0xfe00) === 0xfc00) return "private"; // fc00::/7 ULA
    if ((segs[0] & 0xff00) === 0xff00) return "private"; // ff00::/8 multicast
    if (segs[0] === 0x0100 && isZero(1, 4)) return "private"; // 100::/64 discard-only
    if (segs[0] === 0x2001 && segs[1] === 0x0db8) return "private"; // 2001:db8::/32 documentation
    if (segs[0] === 0x2001 && segs[1] === 0x0000) return "private"; // 2001::/32 Teredo
    if (segs[0] === 0x2002) return "private"; // 2002::/16 6to4
    return "public";
  }

  return "public";
}

export function isRestrictedBastionIp(rawIp: string): boolean {
  return classifyIpOrHost(rawIp) !== "public";
}

export function isLoopbackOrMetadata(rawHost: string): boolean {
  const cls = classifyIpOrHost(rawHost);
  return cls === "loopback" || cls === "metadata";
}

export function stripHostZone(rawIp: string): string {
  const clean = rawIp.trim().replace(/^\[|\]$/g, "");
  const zoneIdx = clean.indexOf("%");
  return zoneIdx !== -1 ? clean.slice(0, zoneIdx) : clean;
}
