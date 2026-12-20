import { BlockList, isIP } from "node:net";

/** An IPv6 address in its shortest standard form ("2001:db8::1"), as the URL parser writes it. */
const shortest = (ipv6: string) => new URL(`http://[${ipv6}]`).hostname.slice(1, -1);

/**
 * The key the sign-in IP ban counts and blocks by. IPv6 is its /64 network ("2001:db8:1:2::/64"), since one
 * connection gets a whole /64 and could change address inside it at will; IPv4 (also written as IPv4-mapped IPv6,
 * "::ffff:192.0.2.1") is the full address. Any form of the same /64 gives the same key, and a key is its own key.
 * Anything that is not an address ("unknown") is returned as it is.
 */
export function ipBanKey(address: string): string {
  const a = address.trim().toLowerCase();
  const bare = (a.endsWith("/64") ? a.slice(0, -3) : a).split("%")[0];
  if (isIP(bare) !== 6) return a;
  const [head, tail = ""] = shortest(bare).split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = [...left, ...new Array<string>(8 - left.length - right.length).fill("0"), ...right].map((g) => Number.parseInt(g, 16));
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join(".");
  }
  return `${shortest([...groups.slice(0, 4), 0, 0, 0, 0].map((g) => g.toString(16)).join(":"))}/64`;
}

/**
 * Private and local networks. "::" is listed because IPv6 loopback (::1) reaches the sign-in limits as its /64
 * network, written in full as all zeros. The 192.168 range is written with its last address; with /16 it covers
 * the same addresses as its first.
 */
const LOCAL_RANGES = ["10.0.0.0/8", "172.16.0.0/12", "192.168.255.255/16", "127.0.0.0/8", "169.254.0.0/16", "::1/128", "::/128", "fc00::/7", "fe80::/10"]; // NOSONAR: well-known network ranges to compare against, not hosts to connect to
const LOCAL = new BlockList();
for (const range of LOCAL_RANGES) {
  const [network, prefix] = range.split("/");
  LOCAL.addSubnet(network, Number(prefix), network.includes(":") ? "ipv6" : "ipv4");
}

/**
 * Whether the sign-in IP ban counts and blocks this client address. Never a private or local one: as the client, it
 * means the real address is unknown (a proxy in front is not trusted, so every visitor would share it) or the install
 * is reachable only on the local network. Never anything that is not an address ("unknown") either. The per-account
 * limits still apply to both.
 */
export function ipBanApplies(address: string): boolean {
  const key = ipBanKey(address);
  if (isIP(key) === 4) return !LOCAL.check(key, "ipv4");
  const bare = address.trim().toLowerCase().replace(/\/64$/, "").split("%")[0];
  return isIP(bare) === 6 && !LOCAL.check(bare, "ipv6");
}
