import { describe, expect, test } from "vitest";
import { ipBanApplies, ipBanKey } from "@/domain/auth/ip-key";

describe("ipBanKey", () => {
  test("an IPv6 address counts as its /64 network", () => {
    expect(ipBanKey("2001:db8:1:2::5")).toBe("2001:db8:1:2::/64");
    expect(ipBanKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(ipBanKey("2001:db8:1:3::5")).toBe("2001:db8:1:3::/64");
  });

  test("expanded, compressed and upper-case forms of one /64 give the same key", () => {
    expect(ipBanKey("2001:0DB8:0001:0002:0000:0000:0000:0001")).toBe("2001:db8:1:2::/64");
    expect(ipBanKey("2001:0db8:0001:0002:0000:0000:0000:0000")).toBe("2001:db8:1:2::/64");
    expect(ipBanKey("2001:db8:0:0:1::1")).toBe("2001:db8::/64");
    expect(ipBanKey("2001:0:0:5::1")).toBe("2001:0:0:5::/64");
    expect(ipBanKey("::1")).toBe("::/64");
    expect(ipBanKey("fe80::1%eth0")).toBe("fe80::/64");
  });

  test("a key is its own key", () => {
    expect(ipBanKey("2001:db8:1:2::/64")).toBe("2001:db8:1:2::/64");
    expect(ipBanKey("2001:0db8:0001:0002::/64")).toBe("2001:db8:1:2::/64");
  });

  test("IPv4 stays the full address, also when written as IPv4-mapped IPv6", () => {
    expect(ipBanKey("192.0.2.1")).toBe("192.0.2.1");
    expect(ipBanKey("::ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(ipBanKey("::FFFF:c000:201")).toBe("192.0.2.1");
    expect(ipBanKey("0:0:0:0:0:ffff:192.0.2.1")).toBe("192.0.2.1");
  });

  test("anything that is not an address is left as it is", () => {
    expect(ipBanKey("unknown")).toBe("unknown");
  });
});

describe("ipBanApplies", () => {
  test("a public address is counted and blocked, in any form", () => {
    for (const a of ["203.0.113.5", "8.8.8.8", "172.32.0.1", "11.0.0.1", "::ffff:203.0.113.5", "2001:db8:1:2::5", "2001:0db8:0001:0002:0000:0000:0000:0000", "2001:db8:1:2::/64"]) {
      expect(ipBanApplies(a), a).toBe(true);
    }
  });

  test("a private or local address is never counted or blocked: the real address is unknown, or the install is LAN-only", () => {
    for (const a of [
      "10.0.0.1",
      "10.255.255.255",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.20",
      "127.0.0.1",
      "169.254.10.1",
      "::ffff:10.1.2.3",
      "::ffff:c0a8:0114",
      "::1",
      "::",
      "0000:0000:0000:0000:0000:0000:0000:0000",
      "fd12:3456:789a:1::1",
      "fc00::1",
      "fe80::1",
      "fe80::1%eth0",
      "febf:ffff::1",
      "fd12:3456:789a:1::/64",
    ]) {
      expect(ipBanApplies(a), a).toBe(false);
    }
  });

  test("anything that is not an address is never counted or blocked", () => {
    expect(ipBanApplies("unknown")).toBe(false);
    expect(ipBanApplies("")).toBe(false);
  });
});
