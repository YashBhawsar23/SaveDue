import { isIP } from "node:net";

interface CidrV4 {
  base: number;
  mask: number;
  label: string;
}

interface CidrV6 {
  base: bigint;
  mask: bigint;
  label: string;
}

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = (value << 8) | n;
  }
  return value >>> 0;
}

function makeV4Cidr(cidr: string, label: string): CidrV4 {
  const [ipStr, bitsStr] = cidr.split("/");
  const base = parseIpv4ToUint32(ipStr!);
  const bits = Number(bitsStr);
  if (base === null || !Number.isInteger(bits) || bits < 0 || bits > 32) {
    throw new Error(`Invalid IPv4 CIDR: ${cidr}`);
  }
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { base: (base & mask) >>> 0, mask, label };
}

/**
 * Complete IANA special-purpose / non-global IPv4 blocklist.
 * Default-allow only applies after EVERY blocked range fails to match.
 */
const BLOCKED_IPV4_CIDRS: readonly CidrV4[] = [
  makeV4Cidr("0.0.0.0/8", "ipv4_unspecified"),
  makeV4Cidr("10.0.0.0/8", "ipv4_private_10"),
  makeV4Cidr("100.64.0.0/10", "ipv4_cgnat"),
  makeV4Cidr("127.0.0.0/8", "ipv4_loopback"),
  makeV4Cidr("169.254.0.0/16", "ipv4_link_local_metadata"),
  makeV4Cidr("172.16.0.0/12", "ipv4_private_172"),
  makeV4Cidr("192.0.0.0/24", "ipv4_ietf_protocol"),
  makeV4Cidr("192.0.2.0/24", "ipv4_test_net_1"),
  makeV4Cidr("192.88.99.0/24", "ipv4_6to4_relay"),
  makeV4Cidr("192.168.0.0/16", "ipv4_private_192"),
  makeV4Cidr("198.18.0.0/15", "ipv4_benchmarking"),
  makeV4Cidr("198.51.100.0/24", "ipv4_test_net_2"),
  makeV4Cidr("203.0.113.0/24", "ipv4_test_net_3"),
  makeV4Cidr("224.0.0.0/4", "ipv4_multicast"),
  makeV4Cidr("240.0.0.0/4", "ipv4_reserved"),
  makeV4Cidr("255.255.255.255/32", "ipv4_broadcast"),
];

function parseIpv6ToBigInt(rawIp: string): bigint | null {
  // Reject zone IDs (`fe80::1%eth0`) outright.
  if (rawIp.includes("%")) return null;
  const ip = rawIp.toLowerCase().trim();
  if (isIP(ip) !== 6) return null;

  // Handle trailing dotted IPv4-embedded notation (e.g. `::ffff:127.0.0.1`).
  let working = ip;
  const lastColon = ip.lastIndexOf(":");
  const tail = lastColon >= 0 ? ip.slice(lastColon + 1) : "";
  if (tail.includes(".")) {
    const v4 = parseIpv4ToUint32(tail);
    if (v4 === null) return null;
    const high = ((v4 >>> 16) & 0xffff).toString(16);
    const low = (v4 & 0xffff).toString(16);
    working = `${ip.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = working.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter((s) => s.length > 0) : [];
  const right =
    halves.length === 2 && halves[1] ? halves[1].split(":").filter((s) => s.length > 0) : [];
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length >= 8) return null;

  const missingZeros = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  const groups = [...left, ...Array<string>(missingZeros).fill("0"), ...right];
  if (groups.length !== 8) return null;

  let result = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    result = (result << 16n) | BigInt(parseInt(g, 16));
  }
  return result;
}

const IPV6_FULL_MASK = (1n << 128n) - 1n;

function makeV6Cidr(cidr: string, label: string): CidrV6 {
  const [ipStr, bitsStr] = cidr.split("/");
  const base = parseIpv6ToBigInt(ipStr!);
  const bits = Number(bitsStr);
  if (base === null || !Number.isInteger(bits) || bits < 0 || bits > 128) {
    throw new Error(`Invalid IPv6 CIDR: ${cidr}`);
  }
  const mask = bits === 0 ? 0n : (IPV6_FULL_MASK << BigInt(128 - bits)) & IPV6_FULL_MASK;
  return { base: base & mask, mask, label };
}

/**
 * IPv6 global-unicast allow prefix (`2000::/3`) plus explicit denial of all
 * special-purpose, loopback, transition/tunnelling, IPv4-mapped/translated,
 * NAT64, documentation, benchmarking, ULA, link-local, site-local, and multicast.
 */
const IPV6_GLOBAL_UNICAST = makeV6Cidr("2000::/3", "ipv6_global_unicast");

const BLOCKED_IPV6_CIDRS: readonly CidrV6[] = [
  makeV6Cidr("::/128", "ipv6_unspecified"),
  makeV6Cidr("::1/128", "ipv6_loopback"),
  makeV6Cidr("::/96", "ipv6_ipv4_compatible"),
  makeV6Cidr("::ffff:0:0/96", "ipv6_ipv4_mapped"),
  makeV6Cidr("::ffff:0:0:0/96", "ipv6_ipv4_translated"),
  makeV6Cidr("64:ff9b::/96", "ipv6_nat64_well_known"),
  makeV6Cidr("64:ff9b:1::/48", "ipv6_nat64_local"),
  makeV6Cidr("100::/64", "ipv6_discard"),
  // FIX-S9R-05: Conservatively deny the entire IANA special-purpose 2001::/23 parent range
  // (covers Teredo, benchmarking, ORCHID/ORCHIDv2, PCP/TURN anycast, AS112, etc.).
  makeV6Cidr("2001::/23", "ipv6_ietf_protocol_assignments_2001_23"),
  makeV6Cidr("2001:db8::/32", "ipv6_documentation"),
  makeV6Cidr("2002::/16", "ipv6_6to4"),
  makeV6Cidr("3fff::/20", "ipv6_documentation_rfc9637"),
  makeV6Cidr("5f00::/16", "ipv6_srv6_sids_rfc9602"),
  makeV6Cidr("fc00::/7", "ipv6_ula"),
  makeV6Cidr("fe80::/10", "ipv6_link_local"),
  makeV6Cidr("fec0::/10", "ipv6_site_local"),
  makeV6Cidr("ff00::/8", "ipv6_multicast"),
];

export type IpValidationResult =
  { allowed: true; family: 4 | 6; normalizedIp: string } | { allowed: false; reason: string };

/**
 * Normalizes an IP address for equality checks (e.g. peer address verification).
 */
export function normalizeIpForComparison(rawIp: string | undefined): string | null {
  if (!rawIp || typeof rawIp !== "string") return null;
  const trimmed = rawIp.trim();
  const family = isIP(trimmed);
  if (family === 4) {
    const v4 = parseIpv4ToUint32(trimmed);
    if (v4 === null) return null;
    return [(v4 >>> 24) & 0xff, (v4 >>> 16) & 0xff, (v4 >>> 8) & 0xff, v4 & 0xff].join(".");
  }
  if (family === 6) {
    const v6 = parseIpv6ToBigInt(trimmed);
    if (v6 === null) return null;
    return `v6:${v6.toString(16).padStart(32, "0")}`;
  }
  return null;
}

/**
 * Validates that a resolved IPv4 or IPv6 address is strictly globally routable
 * and not part of any private, loopback, link-local, metadata, CGNAT, reserved,
 * multicast, broadcast, transition, tunnelling, or IPv4-mapped/translated range.
 */
export function validatePublicRoutableIp(rawIp: string): IpValidationResult {
  if (typeof rawIp !== "string" || rawIp.trim().length === 0) {
    return { allowed: false, reason: "empty_ip" };
  }
  const ip = rawIp.trim();
  if (ip.includes("%")) {
    return { allowed: false, reason: "zone_id_forbidden" };
  }
  const family = isIP(ip);
  if (family === 4) {
    const value = parseIpv4ToUint32(ip);
    if (value === null) {
      return { allowed: false, reason: "invalid_ipv4" };
    }
    for (const cidr of BLOCKED_IPV4_CIDRS) {
      if ((value & cidr.mask) >>> 0 === cidr.base) {
        return { allowed: false, reason: cidr.label };
      }
    }
    const normalizedIp = [
      (value >>> 24) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff,
    ].join(".");
    return { allowed: true, family: 4, normalizedIp };
  }

  if (family === 6) {
    const value = parseIpv6ToBigInt(ip);
    if (value === null) {
      return { allowed: false, reason: "invalid_ipv6" };
    }
    for (const cidr of BLOCKED_IPV6_CIDRS) {
      if ((value & cidr.mask) === cidr.base) {
        return { allowed: false, reason: cidr.label };
      }
    }
    // Fail-closed: ONLY globally unicast 2000::/3 addresses are permitted.
    if ((value & IPV6_GLOBAL_UNICAST.mask) !== IPV6_GLOBAL_UNICAST.base) {
      return { allowed: false, reason: "ipv6_non_global" };
    }
    return { allowed: true, family: 6, normalizedIp: ip.toLowerCase() };
  }

  return { allowed: false, reason: "invalid_ip" };
}
