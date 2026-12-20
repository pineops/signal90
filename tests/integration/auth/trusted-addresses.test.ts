import { beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import { auditLog, ipBlocks, trustedAddresses } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { countIpFailure } from "@/domain/auth/sign-in-policy";
import { activeIpBlock, IP_FAILURE_LIMIT } from "@/domain/auth/ip-block";
import { addTrustedAddress, listTrustedAddresses, removeTrustedAddress } from "@/domain/auth/trusted-address";
import type { RequestContext } from "@/domain/training/mode";
import { runInRequest } from "@/ui/shell/request";
import { byText } from "@/lib/sort";
import { addTrustedAddressAction, removeTrustedAddressAction } from "@/app/(app)/admin/system/_system/actions";

describe("trusted addresses the sign-in block skips", () => {
  const get = useTestDb();
  let admin: Actor;
  let coordinator: Actor;

  beforeAll(async () => {
    const { db } = get();
    admin = (await makeUser(db, "admin", "trust-admin@example.test")).actor;
    coordinator = (await makeUser(db, "coordinator", "trust-coord@example.test")).actor;
  });

  const tx = <T>(fn: Parameters<ReturnType<typeof get>["db"]["transaction"]>[0] extends (t: infer X) => Promise<unknown> ? (t: X) => Promise<T> : never) =>
    get().db.transaction(fn);
  async function failAll(ip: string, at = new Date()): Promise<void> {
    for (let i = 0; i < IP_FAILURE_LIMIT; i++) await countIpFailure(get().db, ip, at); // NOSONAR: each failure is counted after the one before
  }
  const blocked = async (ip: string) => (await activeIpBlock(get().db, ip)) !== null;

  test("an office address, a range and an IPv6 network are never blocked; other addresses still are", async () => {
    await tx((t) => addTrustedAddress(admin, t, { address: "203.0.113.7", label: "Main office" }));
    await tx((t) => addTrustedAddress(admin, t, { address: "198.51.100.0/24", label: "District office" }));
    await tx((t) => addTrustedAddress(admin, t, { address: "2001:db8:1:2::5", label: "Annex" }));
    const listed = await tx((t) => listTrustedAddresses(admin, t));
    expect(listed.map((r) => [r.network, r.label])).toEqual([
      ["2001:db8:1:2::/64", "Annex"],
      ["198.51.100.0/24", "District office"],
      ["203.0.113.7/32", "Main office"],
    ]);
    for (const ip of ["203.0.113.7", "198.51.100.42", "2001:db8:1:2::99"]) {
      await failAll(ip);
      expect(await blocked(ip), ip).toBe(false);
    }
    expect(await get().db.select().from(ipBlocks).where(eq(ipBlocks.address, "203.0.113.7"))).toHaveLength(0);
    await failAll("203.0.113.8");
    expect(await blocked("203.0.113.8")).toBe(true);
  });

  test("trusting an address that is blocked now lets it sign in at once; removing the trust lets the block apply again", async () => {
    const ip = "192.0.2.150";
    await failAll(ip);
    expect(await blocked(ip)).toBe(true);
    const row = await tx((t) => addTrustedAddress(admin, t, { address: ip, label: "Training room" }));
    expect(await blocked(ip)).toBe(false);
    await tx((t) => removeTrustedAddress(admin, t, row.id));
    expect(await blocked(ip)).toBe(true);
    const audit = await get().db.select().from(auditLog).where(and(eq(auditLog.entityType, "trusted_address"), eq(auditLog.entityId, row.id)));
    expect(audit.map((a) => a.action).sort(byText)).toEqual(["auth.trusted_address_add", "auth.trusted_address_remove"]);
    expect(audit.find((a) => a.action === "auth.trusted_address_add")?.after).toMatchObject({ network: "192.0.2.150/32", label: "Training room" });
  });

  test("an IPv4 address written as IPv6 is trusted as the IPv4 address it is", async () => {
    const row = await tx((t) => addTrustedAddress(admin, t, { address: "::ffff:c000:02b4", label: "Mapped office" }));
    expect(row.network).toBe("192.0.2.180/32");
    await failAll("192.0.2.180");
    expect(await blocked("192.0.2.180")).toBe(false);
  });

  test("only admins can see, add or remove trusted addresses", async () => {
    await expect(tx((t) => listTrustedAddresses(coordinator, t))).rejects.toThrow(ForbiddenError);
    await expect(tx((t) => addTrustedAddress(coordinator, t, { address: "192.0.2.160", label: "Office" }))).rejects.toThrow(ForbiddenError);
    const row = await tx((t) => addTrustedAddress(admin, t, { address: "192.0.2.161", label: "Office" }));
    await expect(tx((t) => removeTrustedAddress(coordinator, t, row.id))).rejects.toThrow(ForbiddenError);
  });

  test("an address that is not one, too wide, private, already listed or without a name is refused", async () => {
    const refused = async (address: string, label: string, message: string) =>
      expect(tx((t) => addTrustedAddress(admin, t, { address, label })), address).rejects.toThrow(new ValidationError(message));
    await refused("office", "Office", "Enter an address such as 203.0.113.7, or a range such as 203.0.113.0/24.");
    await refused("203.0.113.0/33", "Office", "Enter an address such as 203.0.113.7, or a range such as 203.0.113.0/24.");
    await refused("8.0.0.0/8", "Office", "That range is too wide. Use /16 or narrower for IPv4, /32 or narrower for IPv6.");
    await refused("2001:db8::/16", "Office", "That range is too wide. Use /16 or narrower for IPv4, /32 or narrower for IPv6.");
    await refused("192.168.1.5", "Office", "Private and local addresses are never blocked, so they need no entry.");
    await refused("203.0.113.7", "Office", "That address is already trusted.");
    await refused("203.0.113.9", "  ", "Give the address a name, such as Main office.");
  });

  test("the actions are refused in training: trusted addresses apply to live sign-ins", async () => {
    const as = (actor: Actor, mode: "live" | "training"): RequestContext => ({
      sessionId: "test",
      user: actor,
      actor,
      mode,
      practiceRole: mode === "training" ? "admin" : null,
      run: (fn) => get().db.transaction(fn),
    });
    const message = "Trusted addresses apply to live sign-ins. Leave training to change them.";
    expect(await runInRequest(as(admin, "training"), () => addTrustedAddressAction({ address: "192.0.2.170", label: "Office" }))).toEqual({ ok: false, error: message });
    expect(await get().db.select().from(trustedAddresses).where(eq(trustedAddresses.network, "192.0.2.170/32"))).toHaveLength(0);
    const added = await runInRequest(as(admin, "live"), () => addTrustedAddressAction({ address: "192.0.2.170", label: "Office" }));
    expect(added).toMatchObject({ ok: true, message: "192.0.2.170/32 (Office) is trusted. The sign-in block skips it." });
    const [row] = await get().db.select().from(trustedAddresses).where(eq(trustedAddresses.network, "192.0.2.170/32"));
    expect(await runInRequest(as(admin, "training"), () => removeTrustedAddressAction(row.id))).toEqual({ ok: false, error: message });
    expect(await runInRequest(as(admin, "live"), () => removeTrustedAddressAction(row.id))).toMatchObject({ ok: true });
  });
});
