import { describe, expect, it } from "vitest";
import { normalizeIpForComparison, validatePublicRoutableIp } from "./ip-policy.js";

describe("Stage 09 — validatePublicRoutableIp", () => {
  it("allows globally routable IPv4 and IPv6 unicast addresses", () => {
    const allowed = [
      "93.184.216.34",
      "1.1.1.1",
      "8.8.8.8",
      "151.101.1.69",
      "2606:2800:220:1:248:1893:25c8:1946",
      "2001:4860:4860::8888",
      "2001:200::1",
      "2606:4700:4700::1111",
    ];
    for (const ip of allowed) {
      const res = validatePublicRoutableIp(ip);
      expect(res.allowed, `Expected allowed: ${ip}`).toBe(true);
    }
  });

  it("blocks all private, loopback, link-local, metadata, CGNAT, reserved, multicast, and broadcast IPv4 ranges", () => {
    const blocked = [
      "0.0.0.0",
      "0.1.2.3",
      "10.0.0.1",
      "10.255.255.255",
      "100.64.0.1",
      "100.127.255.254",
      "127.0.0.1",
      "127.255.255.254",
      "169.254.169.254",
      "169.254.170.2",
      "172.16.0.1",
      "172.31.255.255",
      "192.0.0.1",
      "192.0.2.1",
      "192.88.99.1",
      "192.168.0.1",
      "192.168.255.255",
      "198.18.0.1",
      "198.19.255.255",
      "198.51.100.10",
      "203.0.113.5",
      "224.0.0.1",
      "239.255.255.255",
      "240.0.0.1",
      "255.255.255.255",
    ];
    for (const ip of blocked) {
      expect(validatePublicRoutableIp(ip).allowed, `Expected blocked: ${ip}`).toBe(false);
    }
  });

  it("blocks IPv6 loopback, unspecified, mapped, compatible, translated, NAT64, Teredo, 6to4, ULA, link-local, site-local, docs, multicast, and zone IDs", () => {
    const blocked = [
      "::",
      "::1",
      "::127.0.0.1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:7f00:1",
      "::ffff:93.184.216.34", // Mapped IPv4-in-IPv6 always blocked
      "::ffff:0:93.184.216.34", // IPv4-translated
      "64:ff9b::127.0.0.1",
      "64:ff9b:1::1",
      "100::1",
      "2001::1",
      "2001:100::1",
      "2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff",
      "2001:2::1",
      "2001:db8::1",
      "2002:7f00:0001::",
      "5f00::1",
      "fc00::1",
      "fd00:ec2::254", // AWS IPv6 IMDS
      "fe80::1",
      "fe80::1%eth0",
      "fec0::1",
      "ff02::1",
      "3fff::1",
      "",
      "not-an-ip",
    ];
    for (const ip of blocked) {
      expect(validatePublicRoutableIp(ip).allowed, `Expected blocked: ${ip}`).toBe(false);
    }
  });

  it("normalizes IPv4 and IPv6 addresses consistently for peer equality verification", () => {
    expect(normalizeIpForComparison("93.184.216.34")).toBe("93.184.216.34");
    expect(normalizeIpForComparison("2606:2800:0220:0001:0248:1893:25c8:1946")).toBe(
      normalizeIpForComparison("2606:2800:220:1:248:1893:25c8:1946"),
    );
    expect(normalizeIpForComparison("fe80::1%lo0")).toBeNull();
  });
});
