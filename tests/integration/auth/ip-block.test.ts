import { beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { uuidv7 } from "uuidv7";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import { accounts, auditLog, authThrottle, ipBlocks } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { countIpFailure, pruneThrottle, THROTTLE_WINDOW_MS } from "@/domain/auth/sign-in-policy";
import { activeIpBlock, IP_FAILURE_LIMIT, liftIpBlock, listIpBlocks, pruneIpBlocks } from "@/domain/auth/ip-block";
import { DEFAULT_SETTINGS } from "@/domain/settings/defaults";
import type { RequestContext } from "@/domain/training/mode";
import { ipBanKey } from "@/domain/auth/ip-key";
import { createAuth, signInClientAddress, type Auth } from "@/lib/auth";
import { clientAddress, parseTrustedProxies } from "@/lib/client-ip";
import { createMemorySender } from "@/lib/email/types";
import { runInRequest } from "@/ui/shell/request";
import { liftIpBlockAction } from "@/app/(app)/admin/system/_system/actions";

const BASE = process.env.BETTER_AUTH_URL!;
const PASSWORD = randomBytes(18).toString("base64url");
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("blocking a client address after failed sign-ins", () => {
  const get = useTestDb();
  let auth: Auth;
  let admin: Actor;
  let coordinator: Actor;
  const owner = "owner@example.test";

  beforeAll(async () => {
    const { db } = get();
    auth = createAuth({ db, emailSender: createMemorySender(), security: DEFAULT_SETTINGS.security });
    admin = (await makeUser(db, "admin", "ip-admin@example.test")).actor;
    coordinator = (await makeUser(db, "coordinator", "ip-coord@example.test")).actor;
    const { row } = await makeUser(db, "personnel", owner);
    await db.insert(accounts).values({ id: uuidv7(), accountId: row.id, providerId: "credential", userId: row.id, password: await hashPassword(PASSWORD) });
  });

  async function http(path: string, body: unknown, ip: string): Promise<Response> {
    return auth.handler(
      new Request(`${BASE}/api/auth${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "x-forwarded-for": ip },
        body: JSON.stringify(body),
      }),
    );
  }

  /** A wrong password for an address no one has, a new one each time, so no per-account limit is reached first. */
  let n = 0;
  const fail = (ip: string) => http("/sign-in/email", { email: `stranger${++n}@example.test`, password: "wrong password 123" }, ip);
  const signIn = (ip: string) => http("/sign-in/email", { email: owner, password: PASSWORD }, ip);

  /** Counts `times` failures from `ip` directly, at `at`. */
  async function failAt(ip: string, at: Date, times = IP_FAILURE_LIMIT): Promise<void> {
    for (let i = 0; i < times; i++) await countIpFailure(get().db, ip, at); // NOSONAR: each failure is counted after the one before, as in a real run
  }
  const blocksOf = (ip: string) => get().db.select().from(ipBlocks).where(eq(ipBlocks.address, ip)).orderBy(ipBlocks.startedAt);
  const lengthOf = (b: { startedAt: Date; blockedUntil: Date }) => b.blockedUntil.getTime() - b.startedAt.getTime();

  test("fourteen failures leave the address open; the fifteenth is answered as usual and blocks the next request", async () => {
    const ip = "192.0.2.1";
    for (let i = 1; i <= 14; i++) expect((await fail(ip)).status, `failure ${i}`).toBe(401);
    expect(await blocksOf(ip)).toHaveLength(0);
    expect((await signIn(ip)).status).toBe(200);
    expect((await fail(ip)).status).toBe(401);
    expect(await blocksOf(ip)).toHaveLength(1);
    const refused = await signIn(ip);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({
      code: "TOO_MANY_FAILED_SIGN_INS_FROM_NETWORK",
      message: "Too many failed sign-ins from this network. Wait 15 minutes and try again.",
    });
    expect(refused.headers.getSetCookie().join("")).not.toMatch(/session_token|two_factor/);
  });

  test("a blocked address is refused sign-in with the right password, codes and reset emails; other addresses are not", async () => {
    const ip = "192.0.2.2";
    for (let i = 0; i < IP_FAILURE_LIMIT; i++) await fail(ip);
    expect((await signIn(ip)).status).toBe(429);
    const codeRefused = await http("/two-factor/send-otp", {}, ip);
    expect(codeRefused.status).toBe(429);
    // The code challenge may end before the block does, so the code screen says to start over.
    expect(((await codeRefused.json()) as { message: string }).message).toBe("Too many failed sign-ins from this network. Wait 15 minutes and sign in again.");
    expect((await http("/two-factor/verify-otp", { code: "123456" }, ip)).status).toBe(429);
    expect((await http("/request-password-reset", { email: owner, redirectTo: "/reset-password" }, ip)).status).toBe(429);
    const elsewhere = await signIn("192.0.2.3");
    expect(elsewhere.status).toBe(200);
    expect(((await elsewhere.json()) as { twoFactorRedirect?: boolean }).twoFactorRedirect).toBe(true);
  });

  test("the block is audited as the system, with the address, how many times in a row and when it ends", async () => {
    const ip = "192.0.2.4";
    await failAt(ip, new Date());
    const [block] = await blocksOf(ip);
    const rows = await get().db.select().from(auditLog).where(and(eq(auditLog.action, "auth.ip_block"), eq(auditLog.entityId, block.id)));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorUserId: null, entityType: "ip_block", after: { address: ip, level: 1, blockedUntil: block.blockedUntil.toISOString() } });
  });

  test("blocks in a row last 15 minutes, 1 hour, then 24 hours each time", async () => {
    const ip = "192.0.2.11";
    let at = new Date("2026-12-01T08:00:00Z");
    for (let i = 0; i < 4; i++) {
      await failAt(ip, at); // NOSONAR: each block follows the one before
      const last = (await blocksOf(ip)).at(-1)!;
      at = new Date(last.blockedUntil.getTime() + MIN);
    }
    expect((await blocksOf(ip)).map((b) => [b.level, lengthOf(b)])).toEqual([
      [1, 15 * MIN],
      [2, HOUR],
      [3, DAY],
      [4, DAY],
    ]);
  });

  test("a block that starts 24 hours or more after the last one ended is 15 minutes again; sooner, it is longer", async () => {
    const soon = "192.0.2.21";
    const late = "192.0.2.22";
    const start = new Date("2026-12-02T08:00:00Z");
    const firstEnd = start.getTime() + 15 * MIN;
    await failAt(soon, start);
    await failAt(late, start);
    await failAt(soon, new Date(firstEnd + DAY - MIN));
    await failAt(late, new Date(firstEnd + DAY));
    expect((await blocksOf(soon)).map(lengthOf)).toEqual([15 * MIN, HOUR]);
    expect((await blocksOf(late)).map(lengthOf)).toEqual([15 * MIN, 15 * MIN]);
  });

  test("failures older than 15 minutes leave the count", async () => {
    const ip = "192.0.2.31";
    const start = new Date("2026-12-03T08:00:00Z");
    await failAt(ip, start, 14);
    await failAt(ip, new Date(start.getTime() + THROTTLE_WINDOW_MS + 1000), 1);
    expect(await blocksOf(ip)).toHaveLength(0);
  });

  test("parallel failures from one address start one block", async () => {
    const ip = "192.0.2.41";
    const results = await Promise.all(Array.from({ length: 30 }, () => fail(ip)));
    expect(results.every((r) => r.status === 401 || r.status === 429)).toBe(true);
    expect(results.filter((r) => r.status === 401).length).toBeGreaterThanOrEqual(IP_FAILURE_LIMIT);
    expect(await blocksOf(ip)).toHaveLength(1);
    expect((await signIn(ip)).status).toBe(429);
  });

  test("the address blocked is the client's, read through the trusted proxy, not an address the client wrote", async () => {
    // The web server settles X-Forwarded-For before the app sees it (src/server.ts): from the trusted proxy, the
    // rightmost address that is not a proxy. A forged entry to its left is never the address blocked.
    const trusted = parseTrustedProxies("172.16.0.0/12");
    const settled = clientAddress("172.18.0.5", "198.51.100.77, 203.0.113.77", trusted);
    expect(settled).toBe("203.0.113.77");
    for (let i = 0; i < IP_FAILURE_LIMIT; i++) await fail(settled);
    expect((await blocksOf("203.0.113.77")).map((b) => b.address)).toEqual(["203.0.113.77"]);
    expect(await blocksOf("198.51.100.77")).toHaveLength(0);
    expect((await signIn(settled)).status).toBe(429);
    expect((await signIn(clientAddress("172.18.0.5", "203.0.113.77, 198.51.100.77", trusted))).status).toBe(200);
  });

  test("an admin sees active blocks and lifts one early: the address signs in again and the lift is audited", async () => {
    const ip = "192.0.2.51";
    for (let i = 0; i < IP_FAILURE_LIMIT; i++) await fail(ip);
    const listed = await get().db.transaction((tx) => listIpBlocks(admin, tx));
    const block = listed.find((b) => b.address === ip)!;
    expect(block).toMatchObject({ address: ip, level: 1 });
    await get().db.transaction((tx) => liftIpBlock(admin, tx, block.id));
    expect((await get().db.transaction((tx) => listIpBlocks(admin, tx))).map((b) => b.address)).not.toContain(ip);
    expect((await signIn(ip)).status).toBe(200);
    const [row] = await blocksOf(ip);
    expect(row).toMatchObject({ liftedBy: admin.userId });
    const audit = await get().db.select().from(auditLog).where(and(eq(auditLog.action, "auth.ip_block_lift"), eq(auditLog.entityId, block.id)));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: admin.userId, entityType: "ip_block", after: { address: ip } });
    // A block already lifted (or ended) cannot be lifted again.
    await expect(get().db.transaction((tx) => liftIpBlock(admin, tx, block.id))).rejects.toBeInstanceOf(ValidationError);
  });

  test("only admins list or lift blocks, through the service and the screen's action", async () => {
    const ip = "192.0.2.61";
    await failAt(ip, new Date());
    const [block] = await blocksOf(ip);
    await expect(get().db.transaction((tx) => listIpBlocks(coordinator, tx))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(get().db.transaction((tx) => liftIpBlock(coordinator, tx, block.id))).rejects.toBeInstanceOf(ForbiddenError);
    const as = (actor: Actor): RequestContext => ({ sessionId: "test", user: actor, actor, mode: "live", practiceRole: null, run: (fn) => get().db.transaction(fn) });
    await expect(runInRequest(as(coordinator), () => liftIpBlockAction(block.id))).rejects.toThrow();
    expect((await blocksOf(ip))[0].liftedAt).toBeNull();
    expect(await runInRequest(as(admin), () => liftIpBlockAction(block.id))).toMatchObject({ ok: true });
    expect((await blocksOf(ip))[0].liftedAt).not.toBeNull();
  });

  test("an admin in training mode cannot lift a block: blocks apply to live sign-ins", async () => {
    const ip = "192.0.2.62";
    await failAt(ip, new Date());
    const [block] = await blocksOf(ip);
    const training: RequestContext = { sessionId: "test", user: admin, actor: admin, mode: "training", practiceRole: "admin", run: (fn) => get().db.transaction(fn) };
    expect(await runInRequest(training, () => liftIpBlockAction(block.id))).toEqual({ ok: false, error: "Blocked addresses apply to live sign-ins. Leave training to lift a block." });
    expect((await blocksOf(ip))[0].liftedAt).toBeNull();
  });

  test("the daily prune drops counted failures past the window and blocks that ended over 24 hours ago", async () => {
    const { db } = get();
    const now = new Date("2026-12-10T08:00:00Z");
    await failAt("192.0.2.71", new Date(now.getTime() - THROTTLE_WINDOW_MS - MIN), 3);
    await failAt("192.0.2.72", new Date(now.getTime() - DAY - HOUR));
    await failAt("192.0.2.73", new Date(now.getTime() - HOUR));
    await pruneThrottle(db, now);
    await pruneIpBlocks(db, now);
    expect(await db.select().from(authThrottle).where(and(eq(authThrottle.kind, "ip"), eq(authThrottle.key, "192.0.2.71")))).toHaveLength(0);
    expect(await blocksOf("192.0.2.72")).toHaveLength(0);
    expect(await blocksOf("192.0.2.73")).toHaveLength(1);
  });

  test("failures with no client address are not counted, so they never block everyone at once", async () => {
    await failAt("unknown", new Date());
    expect(await blocksOf("unknown")).toHaveLength(0);
  });

  test("a private or local client address is never counted or blocked: every visitor behind an untrusted proxy shares it", async () => {
    for (const ip of ["10.50.9.1", "172.18.0.9", "192.168.9.1", "127.0.0.1", "fd00:9::1", "::1"]) {
      for (let i = 0; i <= IP_FAILURE_LIMIT; i++) expect((await fail(ip)).status, `${ip} failure ${i}`).toBe(401); // NOSONAR: each failure after the one before
      expect((await signIn(ip)).status, ip).toBe(200);
      expect(await blocksOf(ipBanKey(ip)), ip).toHaveLength(0);
    }
    // A block stored for one (before this rule) is not enforced.
    const now = Date.now();
    await get().db.insert(ipBlocks).values({ address: "10.50.9.2", level: 1, startedAt: new Date(now), blockedUntil: new Date(now + HOUR) });
    expect((await signIn("10.50.9.2")).status).toBe(200);
  });

  test("from a private address the account's own limit still applies", async () => {
    const email = "private-net@example.test";
    const { row } = await makeUser(get().db, "personnel", email);
    await get().db.insert(accounts).values({ id: uuidv7(), accountId: row.id, providerId: "credential", userId: row.id, password: await hashPassword(PASSWORD) });
    const attempt = (password: string) => http("/sign-in/email", { email, password }, "10.50.9.3");
    for (let i = 1; i <= 5; i++) expect((await attempt("wrong password 123")).status, `attempt ${i}`).toBe(401); // NOSONAR: each attempt after the one before
    const sixth = await attempt(PASSWORD);
    expect(sixth.status).toBe(429);
    expect(await sixth.json()).toMatchObject({ code: "TOO_MANY_SIGN_IN_ATTEMPTS" });
  });

  test("the address the sign-in limits see is the X-Forwarded-For the web server settled", async () => {
    expect(await signInClientAddress(new Headers({ "x-forwarded-for": "203.0.113.9" }), auth)).toBe("203.0.113.9");
    expect(await signInClientAddress(new Headers({ "x-forwarded-for": "2001:db8:50:9::1" }), auth)).toBe("2001:0db8:0050:0009:0000:0000:0000:0000");
  });

  test("IPv6 addresses in one /64 share the count and the block; another /64 does not", async () => {
    for (let i = 1; i < IP_FAILURE_LIMIT; i++) expect((await fail(`2001:db8:50:1::${i.toString(16)}`)).status).toBe(401);
    expect(await blocksOf("2001:db8:50:1::/64")).toHaveLength(0);
    expect((await fail("2001:db8:50:1:aaaa:bbbb:cccc:dddd")).status).toBe(401);
    expect((await blocksOf("2001:db8:50:1::/64")).map((b) => b.address)).toEqual(["2001:db8:50:1::/64"]);
    expect((await signIn("2001:db8:50:1:ffff::9")).status).toBe(429);
    expect((await signIn("2001:db8:50:2::1")).status).toBe(200);
    const [block] = await blocksOf("2001:db8:50:1::/64");
    const audit = await get().db.select().from(auditLog).where(and(eq(auditLog.action, "auth.ip_block"), eq(auditLog.entityId, block.id)));
    expect(audit[0]).toMatchObject({ after: { address: "2001:db8:50:1::/64" } });
    expect((await get().db.transaction((tx) => listIpBlocks(admin, tx))).map((b) => b.address)).toContain("2001:db8:50:1::/64");
  });

  test("expanded and compressed forms of one /64 count together; IPv4-mapped IPv6 counts as the IPv4 address", async () => {
    const at = new Date();
    await failAt("2001:0db8:0050:0003:0000:0000:0000:0001", at, 7);
    await failAt("2001:DB8:50:3::2", at, IP_FAILURE_LIMIT - 7);
    expect((await blocksOf("2001:db8:50:3::/64")).map((b) => b.address)).toEqual(["2001:db8:50:3::/64"]);
    expect(await activeIpBlock(get().db, "2001:db8:50:3:1:2:3:4")).not.toBeNull();
    expect(await activeIpBlock(get().db, "2001:db8:50:4::1")).toBeNull();

    await failAt("::ffff:192.0.2.81", at, 7);
    await failAt("192.0.2.81", at, IP_FAILURE_LIMIT - 7);
    expect((await blocksOf("192.0.2.81")).map((b) => b.address)).toEqual(["192.0.2.81"]);
    expect(await activeIpBlock(get().db, "::ffff:192.0.2.81")).not.toBeNull();
    expect(await activeIpBlock(get().db, "192.0.2.82")).toBeNull();
  });
});
