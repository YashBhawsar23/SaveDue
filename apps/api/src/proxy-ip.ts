import { isIP } from "node:net";

export interface ParsedCidr {
  raw: string;
  family: 4 | 6;
  network: bigint;
  mask: bigint;
}

/**
 * Normalises a raw IP string:
 * - Trims whitespace and removes optional brackets around IPv6 literals.
 * - Converts IPv4-mapped IPv6 addresses (`::ffff:127.0.0.1`) to canonical IPv4 (`127.0.0.1`).
 * - Returns `null` if invalid.
 */
export function normalizeIpAddress(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== "string") {
    return null;
  }
  let candidate = raw.trim();
  if (candidate.startsWith("[") && candidate.endsWith("]")) {
    candidate = candidate.slice(1, -1);
  }
  // Strip IPv6 zone ID if present? Reject unusual zone suffixes to avoid ambiguity.
  if (candidate.includes("%")) {
    return null;
  }
  const version = isIP(candidate);
  if (version === 4) {
    return candidate;
  }
  if (version === 6) {
    const lower = candidate.toLowerCase();
    // Convert IPv4-mapped IPv6 (`::ffff:a.b.c.d`) to canonical IPv4.
    const v4MappedPrefix = "::ffff:";
    if (lower.startsWith(v4MappedPrefix)) {
      const rest = lower.slice(v4MappedPrefix.length);
      if (isIP(rest) === 4) {
        return rest;
      }
    }
    // Expand canonical IPv6 representation via BigInt for consistent equality.
    const big = ipv6ToBigInt(lower);
    if (big !== null) {
      // Handle hex IPv4-mapped form `::ffff:7f00:1`.
      if (big >> 32n === 0xffffn) {
        const ipv4Num = Number(big & 0xffffffffn);
        return [
          (ipv4Num >>> 24) & 255,
          (ipv4Num >>> 16) & 255,
          (ipv4Num >>> 8) & 255,
          ipv4Num & 255,
        ].join(".");
      }
      return bigIntToCanonicalIpv6(big);
    }
    return lower;
  }
  return null;
}

function ipv4ToBigInt(ip: string): bigint | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function ipv6ToBigInt(ip: string): bigint | null {
  if (isIP(ip) !== 6) return null;
  // Normalize embedded IPv4 tail if present (e.g. ::ffff:192.0.2.1).
  let expanded = ip;
  const lastColon = expanded.lastIndexOf(":");
  if (expanded.includes(".") && lastColon >= 0) {
    const v4Part = expanded.slice(lastColon + 1);
    const v4Val = ipv4ToBigInt(v4Part);
    if (v4Val === null) return null;
    const hi = ((v4Val >> 16n) & 0xffffn).toString(16);
    const lo = (v4Val & 0xffffn).toString(16);
    expanded = `${expanded.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = expanded.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;

  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  let value = 0n;
  for (const group of groups) {
    const n = Number.parseInt(group, 16);
    if (!Number.isFinite(n) || n < 0 || n > 0xffff) return null;
    value = (value << 16n) | BigInt(n);
  }
  return value;
}

function bigIntToCanonicalIpv6(value: bigint): string {
  const groups: string[] = [];
  for (let shift = 112n; shift >= 0n; shift -= 16n) {
    groups.push(((value >> shift) & 0xffffn).toString(16));
  }
  return groups.join(":");
}

/**
 * Parses and validates an IP address or CIDR entry.
 * Rejects wildcard all-address ranges (`0.0.0.0/0`, `::/0`) and malformed syntax.
 */
export function parseTrustedProxyCidr(raw: string): ParsedCidr | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const slashIdx = trimmed.indexOf("/");
  const ipRaw = slashIdx >= 0 ? trimmed.slice(0, slashIdx) : trimmed;
  const prefixRaw = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : undefined;

  const normalized = normalizeIpAddress(ipRaw);
  if (!normalized) return null;

  const family = isIP(normalized);
  if (family !== 4 && family !== 6) return null;

  const bits = family === 4 ? 32 : 128;
  const prefix = prefixRaw === undefined ? bits : Number(prefixRaw);
  if (
    !Number.isInteger(prefix) ||
    prefix < 1 ||
    prefix > bits ||
    !/^\d+$/.test(prefixRaw ?? String(bits))
  ) {
    // Prefix 0 (`0.0.0.0/0`, `::/0`) is deliberately forbidden because it trusts every peer.
    return null;
  }

  const ipVal = family === 4 ? ipv4ToBigInt(normalized) : ipv6ToBigInt(normalized);
  if (ipVal === null) return null;

  const shift = BigInt(bits - prefix);
  const fullMask = (1n << BigInt(bits)) - 1n;
  const mask = (fullMask >> shift) << shift;
  return {
    raw: trimmed,
    family,
    network: ipVal & mask,
    mask,
  };
}

export function isIpInCidrs(ip: string, cidrs: readonly ParsedCidr[]): boolean {
  const normalized = normalizeIpAddress(ip);
  if (!normalized || cidrs.length === 0) return false;
  const family = isIP(normalized);
  const ipVal = family === 4 ? ipv4ToBigInt(normalized) : ipv6ToBigInt(normalized);
  if (ipVal === null) return false;

  for (const cidr of cidrs) {
    if (cidr.family === family && (ipVal & cidr.mask) === cidr.network) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves the effective client IP safely:
 * - Always uses the normalized socket peer address when no trusted proxy CIDRs
 *   are configured OR when the immediate socket peer is NOT in `trustedProxyCidrs`.
 * - Only when the immediate socket peer IS trusted, walks `X-Forwarded-For`
 *   right-to-left, stripping known trusted proxy hops and returning the first
 *   untrusted valid IP address. Never blindly trusts the leftmost spoofed entry!
 */
export function resolveTrustedClientIp(
  socketRemoteAddress: string | undefined,
  xForwardedForHeader: string | string[] | undefined,
  trustedProxyCidrs: readonly ParsedCidr[],
): string {
  const peer = normalizeIpAddress(socketRemoteAddress) ?? "unknown";
  if (trustedProxyCidrs.length === 0 || peer === "unknown") {
    return peer;
  }
  if (!isIpInCidrs(peer, trustedProxyCidrs)) {
    return peer;
  }

  const rawXff = Array.isArray(xForwardedForHeader)
    ? xForwardedForHeader.join(",")
    : xForwardedForHeader;
  if (!rawXff || rawXff.trim() === "") {
    return peer;
  }

  const hops = rawXff
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  // Walk from right (closest to our proxy) to left (furthest client).
  for (let i = hops.length - 1; i >= 0; i--) {
    const normalized = normalizeIpAddress(hops[i]);
    if (!normalized) {
      // Stop on malformed forwarding entry so spoofed values earlier in the chain cannot be used.
      return peer;
    }
    if (!isIpInCidrs(normalized, trustedProxyCidrs)) {
      return normalized;
    }
  }

  return peer;
}
