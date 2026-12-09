import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { uuidv7 } from "uuidv7";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import { accounts, auditLog, ipBlocks } from "@/db/schema";
import { liftIpBlocks } from "@/db/lift-ip-blocks";
import { countIpFailure } from "@/domain/auth/sign-in-policy";
import { activeIpBlock, IP_FAILURE_LIMIT } from "@/domain/auth/ip-block";
import { DEFAULT_SETTINGS } from "@/domain/settings/defaults";
import { createAuth, type Auth } from "@/lib/auth";
import { createMemorySender } from "@/lib/email/types";

const BASE = process.env.BETTER_AUTH_URL!;
const PASSWORD = randomBytes(18).toString("base64url");

describe("lifting blocks from the server (ROLE=lift-ip-blocks)", () => {
  const get = useTestDb();
  let auth: Auth;
  const owner = "lift-owner@example.test";

  beforeAll(async () => {
    const { db } = get();
    auth = createAuth({ db, emailSender: createMemorySender(), security: DEFAULT_SETTINGS.security });
    const { row } = await makeUser(db, "personnel", owner);
    await db.insert(accounts).values({ id: uuidv7(), accountId: row.id, providerId: "credential", userId: row.id, password: await hashPassword(PASSWORD) });
  });

  const signIn = (ip: string) =>
    auth.handler(
      new Request(`${BASE}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "x-forwarded-for": ip },
        body: JSON.stringify({ email: owner, password: PASSWORD }),
      }),
    );

  async function block(ip: string, at = new Date()): Promise<void> {
    for (let i = 0; i < IP_FAILURE_LIMIT; i++) await countIpFailure(get().db, ip, at); // NOSONAR: each failure is counted after the one before, as in a real run
  }
  const blocksOf = (...keys: string[]) => get().db.select().from(ipBlocks).where(inArray(ipBlocks.address, keys));

  test("with nothing in force it lifts nothing", async () => {
    await block("198.51.100.9", new Date(Date.now() - 2 * 3_600_000));
    expect(await liftIpBlocks(get().db)).toEqual([]);
    expect((await blocksOf("198.51.100.9"))[0].liftedAt).toBeNull();
  });

  test("with no address it lifts every block in force, by no one, audited as the system", async () => {
    await block("198.51.100.1");
    await block("2001:db8:60:1::1");
    const lifted = await liftIpBlocks(get().db);
    expect(lifted.map((b) => b.address).sort((a, b) => a.localeCompare(b))).toEqual(["198.51.100.1", "2001:db8:60:1::/64"]);
    const rows = await blocksOf("198.51.100.1", "2001:db8:60:1::/64", "198.51.100.9");
    expect(rows.filter((r) => r.address !== "198.51.100.9").every((r) => r.liftedAt !== null && r.liftedBy === null)).toBe(true);
    // A block that had already ended is left as it was.
    expect(rows.find((r) => r.address === "198.51.100.9")!.liftedAt).toBeNull();
    const audit = await get().db.select().from(auditLog).where(and(eq(auditLog.action, "auth.ip_block_lift"), inArray(auditLog.entityId, lifted.map((b) => b.id))));
    expect(audit).toHaveLength(2);
    for (const b of lifted) {
      const entry = audit.find((a) => a.entityId === b.id)!;
      expect(entry).toMatchObject({
        actorUserId: null,
        entityType: "ip_block",
        before: { address: b.address, level: 1, blockedUntil: b.blockedUntil.toISOString(), liftedAt: null },
        after: { address: b.address, level: 1, blockedUntil: b.blockedUntil.toISOString(), liftedAt: b.liftedAt!.toISOString() },
      });
      expect(entry.reason).toMatch(/server/);
    }
    expect(await liftIpBlocks(get().db)).toEqual([]);
  });

  test("with an address it lifts only that address's block; an IPv6 address lifts its /64", async () => {
    await block("198.51.100.11");
    await block("198.51.100.12");
    await block("2001:db8:60:2::1");
    expect((await liftIpBlocks(get().db, "198.51.100.11")).map((b) => b.address)).toEqual(["198.51.100.11"]);
    expect(await activeIpBlock(get().db, "198.51.100.11")).toBeNull();
    expect(await activeIpBlock(get().db, "198.51.100.12")).not.toBeNull();
    expect((await liftIpBlocks(get().db, "2001:db8:60:2:abcd::5")).map((b) => b.address)).toEqual(["2001:db8:60:2::/64"]);
    expect(await liftIpBlocks(get().db, "198.51.100.11")).toEqual([]);
    expect(await activeIpBlock(get().db, "198.51.100.12")).not.toBeNull();
  });

  test("a lifted address can sign in again", async () => {
    await block("198.51.100.21");
    expect((await signIn("198.51.100.21")).status).toBe(429);
    await liftIpBlocks(get().db, "198.51.100.21");
    expect((await signIn("198.51.100.21")).status).toBe(200);
  });
});
