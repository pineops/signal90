import { asc, eq } from "drizzle-orm";
import { BlockList, isIP } from "node:net";
import type { Db, Tx } from "@/db/client";
import { trustedAddresses } from "@/db/schema";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { ValidationError } from "../errors";
import { ipBanApplies, ipBanKey } from "./ip-key";
import { assertCan } from "./policy";

export type TrustedAddress = typeof trustedAddresses.$inferSelect;

const NOT_AN_ADDRESS = "Enter an address such as 203.0.113.7, or a range such as 203.0.113.0/24.";
const TOO_WIDE = "That range is too wide. Use /16 or narrower for IPv4, /32 or narrower for IPv6.";
/** The widest ranges an admin can trust; IPv6 stops at /64 because the ban counts a whole /64 as one address. */
const LIMITS = { 4: { min: 16, max: 32, bits: 32 }, 6: { min: 32, max: 64, bits: 128 } } as const;

/** The address's bits as a bigint, and back. */
function toBits(address: string, family: 4 | 6): bigint {
  if (family === 4) return address.split(".").reduce((n, part) => (n << 8n) | BigInt(Number(part)), 0n);
  const [head, tail = ""] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = [...left, ...new Array<string>(8 - left.length - right.length).fill("0"), ...right];
  return groups.reduce((n, g) => (n << 16n) | BigInt(Number.parseInt(g, 16)), 0n);
}
function fromBits(n: bigint, family: 4 | 6): string {
  if (family === 4) return [24n, 16n, 8n, 0n].map((s) => Number((n >> s) & 255n)).join(".");
  const groups = [112n, 96n, 80n, 64n, 48n, 32n, 16n, 0n].map((s) => ((n >> s) & 0xffffn).toString(16));
  return new URL(`http://[${groups.join(":")}]`).hostname.slice(1, -1);
}

/**
 * The canonical network for what an admin typed: an IPv4 address as /32, an IPv6 address as its /64, a range with
 * its host bits cleared. Refuses anything else, ranges wider than /16 (IPv4) or /32 (IPv6), and private or local
 * networks, which the ban never counts anyway.
 */
export function trustedNetwork(input: string): string {
  const parts = input.trim().toLowerCase().split("/");
  const rawAddress = parts[0];
  const prefixText = parts.length === 2 ? parts[1] : null;
  // An IPv4 address written as IPv6 (::ffff:203.0.113.7 or ::ffff:cb00:7107) is the IPv4 address, as the ban keys it.
  const mapped = ipBanKey(rawAddress);
  const address = isIP(mapped) === 4 ? mapped : rawAddress;
  const family = isIP(address);
  if ((family !== 4 && family !== 6) || parts.length > 2 || (prefixText !== null && !/^\d{1,3}$/.test(prefixText))) {
    throw new ValidationError(NOT_AN_ADDRESS);
  }
  const limit = LIMITS[family];
  const asked = prefixText === null ? limit.max : Number(prefixText);
  if (asked > limit.bits) throw new ValidationError(NOT_AN_ADDRESS);
  if (asked < limit.min) throw new ValidationError(TOO_WIDE);
  const prefix = Math.min(asked, limit.max);
  const hostBits = BigInt(limit.bits - prefix);
  const network = fromBits((toBits(address, family) >> hostBits) << hostBits, family);
  if (!ipBanApplies(network)) throw new ValidationError("Private and local addresses are never blocked, so they need no entry.");
  return `${network}/${prefix}`;
}

/** Whether the client address (or a ban key from ipBanKey) falls in a trusted network. */
export async function isTrustedAddress(db: Db | Tx, address: string): Promise<boolean> {
  const rows = await db.select({ network: trustedAddresses.network }).from(trustedAddresses);
  if (rows.length === 0) return false;
  const list = new BlockList();
  for (const { network } of rows) {
    const [base, prefix] = network.split("/");
    list.addSubnet(base, Number(prefix), isIP(base) === 6 ? "ipv6" : "ipv4");
  }
  const key = ipBanKey(address);
  if (isIP(key) === 4) return list.check(key, "ipv4");
  const base = key.replace(/\/64$/, "");
  return isIP(base) === 6 && list.check(base, "ipv6");
}

/** Admins only. Every trusted network, by name. */
export async function listTrustedAddresses(actor: Actor, tx: Tx): Promise<TrustedAddress[]> {
  assertCan(actor, "ipBlock.manage");
  return tx.select().from(trustedAddresses).orderBy(asc(trustedAddresses.label), asc(trustedAddresses.network));
}

/** Admins only. Trusts an office address or range under a name, audited. A block in force on it stops applying at once. */
export async function addTrustedAddress(actor: Actor, tx: Tx, input: { address: string; label: string }): Promise<TrustedAddress> {
  assertCan(actor, "ipBlock.manage");
  const network = trustedNetwork(String(input.address ?? ""));
  const label = String(input.label ?? "").trim();
  if (!label) throw new ValidationError("Give the address a name, such as Main office.");
  if (label.length > 80) throw new ValidationError("Keep the name to 80 characters or fewer.");
  const [row] = await tx.insert(trustedAddresses).values({ network, label, createdBy: actor.userId }).onConflictDoNothing().returning();
  if (!row) throw new ValidationError("That address is already trusted.");
  await recordAudit(tx, { actor, action: "auth.trusted_address_add", entityType: "trusted_address", entityId: row.id, after: { network, label } });
  return row;
}

/** Admins only. Stops trusting a network, audited; the sign-in block applies to it again. */
export async function removeTrustedAddress(actor: Actor, tx: Tx, id: string): Promise<TrustedAddress> {
  assertCan(actor, "ipBlock.manage");
  const [row] = await tx.delete(trustedAddresses).where(eq(trustedAddresses.id, String(id))).returning();
  if (!row) throw new ValidationError("That address is no longer trusted.");
  await recordAudit(tx, { actor, action: "auth.trusted_address_remove", entityType: "trusted_address", entityId: row.id, before: { network: row.network, label: row.label } });
  return row;
}
