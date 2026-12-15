import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, gt, like } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { makeUser } from "./helpers";
import type { Tx } from "@/db/client";
import { accounts, auditLog, invites, pushSubscriptions, sessions, users, verifications } from "@/db/schema";
import type { Actor, Role } from "@/domain/actor";
import { acceptInvite, createInvite } from "@/domain/auth/invites";
import { completePasswordReset, RESET_TOKEN_PREFIX } from "@/domain/auth/sign-in-policy";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { changeUserEmail, mayChangeEmail } from "@/domain/users/email-change";
import { signOutOtherDevices } from "@/domain/users/own-sessions";
import { lockUser } from "@/domain/assignments/person-lock";
import { signOutEverywhere } from "@/domain/users/staff-access";
import { deactivateUser } from "@/domain/users/users";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

const ROLES: Role[] = ["admin", "coordinator", "assistant_coordinator", "personnel", "vendor"];
const CHANGED = "Your Signal 90 sign-in email changed";
const INVITE = "Set up your Signal 90 account";

describe("staff change an account's sign-in email", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let seq = 0;
  let coord: Actor;
  let admin: Actor;

  const run = <T,>(fn: (tx: Tx) => Promise<T>) => get().db.transaction(fn);
  const person = async (role: Role, extra: Partial<typeof users.$inferInsert> = {}) => (await makeUser(get().db, role, `ec-${role}-${seq++}@example.test`, extra)).row;
  const fresh = () => `ec-new-${seq++}@example.test`;
  const emailOf = async (id: string) => (await get().db.select({ email: users.email }).from(users).where(eq(users.id, id)))[0].email;
  const mailTo = (email: string) => mail.sent.filter((m) => m.to.includes(email));
  const keys = { p256dh: "k", auth: "a" };
  const pushOf = async (userId: string) => (await get().db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId))).length;
  const givePassword = (userId: string) => get().db.insert(accounts).values({ id: randomUUID(), accountId: userId, providerId: "credential", userId, password: "hashed" });

  beforeAll(async () => {
    setEmailSender(mail);
    coord = (await makeUser(get().db, "coordinator", "ec-coord@example.test")).actor;
    admin = (await makeUser(get().db, "admin", "ec-admin@example.test")).actor;
  });

  test("admins change any account but their own; coordinators any but an admin's and their own; nobody else any", () => {
    const allowed: Record<Role, Role[]> = {
      admin: ["admin", "coordinator", "assistant_coordinator", "personnel", "vendor"],
      coordinator: ["coordinator", "assistant_coordinator", "personnel", "vendor"],
      assistant_coordinator: [],
      personnel: [],
      vendor: [],
    };
    for (const actor of ROLES) {
      for (const target of ROLES) {
        expect(mayChangeEmail({ role: actor, userId: "actor" }, { id: "target", role: target }), `${actor} on ${target}`).toBe(allowed[actor].includes(target));
      }
      expect(mayChangeEmail({ role: actor, userId: "same" }, { id: "same", role: actor }), `${actor} on own`).toBe(false);
    }
  });

  test("the permission table holds on the change itself: each refusal is a ForbiddenError and nothing changes", async () => {
    const actors: Record<Role, Actor> = {
      admin,
      coordinator: coord,
      assistant_coordinator: (await makeUser(get().db, "assistant_coordinator", `ec-asst-${seq++}@example.test`)).actor,
      personnel: (await makeUser(get().db, "personnel", `ec-dep-${seq++}@example.test`)).actor,
      vendor: (await makeUser(get().db, "vendor", `ec-ven-${seq++}@example.test`)).actor,
    };
    for (const actorRole of ROLES) {
      for (const targetRole of ROLES) {
        const target = await person(targetRole);
        const to = fresh();
        const change = run((tx) => changeUserEmail(actors[actorRole], tx, target.id, { email: to, sendInvite: false }));
        if (mayChangeEmail(actors[actorRole], target)) {
          await expect(change, `${actorRole} on ${targetRole}`).resolves.toMatchObject({ email: to });
        } else {
          await expect(change, `${actorRole} on ${targetRole}`).rejects.toBeInstanceOf(ForbiddenError);
          expect(await emailOf(target.id)).toBe(target.email);
        }
      }
    }
    for (const own of [admin, coord]) {
      const before = await emailOf(own.userId);
      await expect(run((tx) => changeUserEmail(own, tx, own.userId, { email: fresh(), sendInvite: false }))).rejects.toBeInstanceOf(ForbiddenError);
      expect(await emailOf(own.userId)).toBe(before);
    }
  });

  test("normalizes and saves the address, and audits the old and the new", async () => {
    const deputy = await person("personnel");
    const row = await run((tx) => changeUserEmail(coord, tx, deputy.id, { email: `  New${seq}@Example.TEST `, sendInvite: false }));
    const saved = `new${seq}@example.test`;
    expect(row.email).toBe(saved);
    expect(await emailOf(deputy.id)).toBe(saved);
    const [entry] = await get().db.select().from(auditLog).where(and(eq(auditLog.action, "user.email_change"), eq(auditLog.entityId, deputy.id)));
    expect(entry.actorUserId).toBe(coord.userId);
    expect(entry.before).toEqual({ email: deputy.email });
    expect(entry.after).toEqual({ email: saved });
  });

  test("refuses an address another account has, in any case, and a blank or malformed one", async () => {
    const deputy = await person("personnel");
    const other = await person("personnel");
    await expect(run((tx) => changeUserEmail(coord, tx, deputy.id, { email: other.email.toUpperCase(), sendInvite: false }))).rejects.toBeInstanceOf(ValidationError);
    await expect(run((tx) => changeUserEmail(coord, tx, deputy.id, { email: "   ", sendInvite: false }))).rejects.toBeInstanceOf(ValidationError);
    await expect(run((tx) => changeUserEmail(coord, tx, deputy.id, { email: "not-an-address", sendInvite: false }))).rejects.toBeInstanceOf(ValidationError);
    expect(await emailOf(deputy.id)).toBe(deputy.email);
  });

  test("refuses another account's address given with surrounding spaces and in another case", async () => {
    const deputy = await person("personnel");
    const other = await person("personnel");
    await expect(run((tx) => changeUserEmail(coord, tx, deputy.id, { email: `  ${other.email.toUpperCase()}  `, sendInvite: false }))).rejects.toThrow("An account with this email already exists.");
    expect(await emailOf(deputy.id)).toBe(deputy.email);
    expect(await emailOf(other.id)).toBe(other.email);
  });

  test("refuses a turned-off account, a vendor login included, with or without an invite, and changes nothing", async () => {
    const { db } = get();
    for (const role of ["personnel", "vendor"] as const) {
      const off = await person(role, { active: false });
      await db.insert(pushSubscriptions).values({ userId: off.id, endpoint: `https://push.example.test/ec-off-${seq++}`, keys });
      for (const sendInvite of [false, true]) {
        await expect(run((tx) => changeUserEmail(coord, tx, off.id, { email: fresh(), sendInvite })), `${role}, invite ${sendInvite}`).rejects.toThrow(
          "This account is turned off. Turn it on before changing its sign-in email.",
        );
      }
      expect(await emailOf(off.id)).toBe(off.email);
      expect(await get().db.select().from(invites).where(eq(invites.userId, off.id))).toEqual([]);
      expect(await pushOf(off.id)).toBe(1);
      expect(await get().db.select().from(auditLog).where(and(eq(auditLog.action, "user.email_change"), eq(auditLog.entityId, off.id)))).toEqual([]);
    }
  });

  test("expires the open invites: an invite sent before the change no longer works", async () => {
    const deputy = await person("personnel");
    await run((tx) => createInvite(coord, tx, deputy.id));
    await drain();
    const token = mailTo(deputy.email).at(-1)?.text.match(/accept-invite\?token=([A-Za-z0-9_-]+)/)?.[1];
    expect(token).toBeDefined();
    const before = Date.now();
    await run((tx) => changeUserEmail(coord, tx, deputy.id, { email: fresh(), sendInvite: false }));
    const rows = await get().db.select().from(invites).where(eq(invites.userId, deputy.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(rows[0].expiresAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    await expect(acceptInvite(token!, "a long enough password 1")).rejects.toBeInstanceOf(ValidationError);
  });

  test("a person who never set a password gets a new invite at the new address when asked, and nothing otherwise", async () => {
    const deputy = await person("personnel");
    const to = fresh();
    await run((tx) => changeUserEmail(coord, tx, deputy.id, { email: to, sendInvite: true }));
    await drain();
    expect(mailTo(to).map((m) => m.subject)).toEqual([INVITE]);
    expect(mailTo(deputy.email)).toEqual([]);
    const open = await get().db.select().from(invites).where(eq(invites.userId, deputy.id));
    expect(open).toHaveLength(1);
    expect(open[0].expiresAt.getTime()).toBeGreaterThan(Date.now());

    const quiet = await person("personnel");
    const quietTo = fresh();
    await run((tx) => changeUserEmail(coord, tx, quiet.id, { email: quietTo, sendInvite: false }));
    await drain();
    expect(mailTo(quietTo)).toEqual([]);
    expect(await get().db.select().from(invites).where(eq(invites.userId, quiet.id))).toEqual([]);
  });

  test("a person with a password gets no invite; the old and the new address are each told, and old reset links stop working", async () => {
    const deputy = await person("personnel");
    await givePassword(deputy.id);
    await get().db.insert(verifications).values({ identifier: `${RESET_TOKEN_PREFIX}ec-old-link-${seq}`, value: deputy.id, expiresAt: new Date(Date.now() + 3_600_000) });
    const to = fresh();
    await run((tx) => changeUserEmail(coord, tx, deputy.id, { email: to, sendInvite: true }));
    await drain();
    expect(await get().db.select().from(invites).where(eq(invites.userId, deputy.id))).toEqual([]);
    for (const address of [deputy.email, to]) {
      const sent = mailTo(address);
      expect(sent.map((m) => m.subject), address).toEqual([CHANGED]);
      expect(sent[0].to).toEqual([address]);
      expect(sent[0].text).toContain(deputy.email);
      expect(sent[0].text).toContain(to);
    }
    expect(await get().db.select().from(verifications).where(eq(verifications.value, deputy.id))).toEqual([]);
  });

  test("ends the person's sign-in sessions, and no one else's", async () => {
    const { db } = get();
    const deputy = await person("personnel");
    const bystander = await person("personnel");
    const later = () => new Date(Date.now() + 3_600_000);
    await db.insert(sessions).values([
      { token: `ec-s-${seq++}`, userId: deputy.id, expiresAt: later() },
      { token: `ec-s-${seq++}`, userId: deputy.id, expiresAt: later() },
      { token: `ec-s-${seq++}`, userId: bystander.id, expiresAt: later() },
      { token: `ec-s-${seq++}`, userId: coord.userId, expiresAt: later() },
    ]);
    await run((tx) => changeUserEmail(coord, tx, deputy.id, { email: fresh(), sendInvite: false }));
    const open = async (userId: string) => (await db.select().from(sessions).where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, new Date())))).length;
    expect(await open(deputy.id)).toBe(0);
    expect(await open(bystander.id)).toBe(1);
    expect(await open(coord.userId)).toBeGreaterThanOrEqual(1);
  });

  test("the person signing out their other devices at the same moment never deadlocks with the change", async () => {
    const { db } = get();
    const { row: deputy, actor: self } = await makeUser(db, "personnel", `ec-self-${seq++}@example.test`);
    const later = new Date(Date.now() + 3_600_000);
    const [here] = await db.insert(sessions).values({ token: `ec-s-${seq++}`, userId: deputy.id, expiresAt: later }).returning();
    await db.insert(sessions).values({ token: `ec-s-${seq++}`, userId: deputy.id, expiresAt: later });
    let change: Promise<unknown> | undefined;
    // Signing out other devices ends the sessions first and audits (a reference to the person's row) last.
    await db.transaction(async (tx) => {
      await tx.select().from(sessions).where(eq(sessions.userId, deputy.id)).for("update");
      change = run((tx2) => changeUserEmail(coord, tx2, deputy.id, { email: fresh(), sendInvite: false })).then(
        () => "done",
        (e: unknown) => e,
      );
      await waitForLockWaits(db, 1);
      await signOutOtherDevices(self, tx, here.id, null);
    });
    expect(await change).toBe("done");
    expect(await db.select().from(sessions).where(and(eq(sessions.userId, deputy.id), gt(sessions.expiresAt, new Date())))).toHaveLength(0);
  });

  test("removes every push subscription of the person, and no one else's", async () => {
    const { db } = get();
    const deputy = await person("personnel");
    const bystander = await person("personnel");
    await db.insert(pushSubscriptions).values([
      { userId: deputy.id, endpoint: `https://push.example.test/ec-${seq++}`, keys },
      { userId: deputy.id, endpoint: `https://push.example.test/ec-${seq++}`, keys },
      { userId: bystander.id, endpoint: `https://push.example.test/ec-${seq++}`, keys },
    ]);
    await run((tx) => changeUserEmail(coord, tx, deputy.id, { email: fresh(), sendInvite: false }));
    expect(await pushOf(deputy.id)).toBe(0);
    expect(await pushOf(bystander.id)).toBe(1);
  });

  test("a change that is refused leaves the person's push subscriptions", async () => {
    const { db } = get();
    const deputy = await person("personnel");
    const other = await person("personnel");
    await db.insert(pushSubscriptions).values({ userId: deputy.id, endpoint: `https://push.example.test/ec-${seq++}`, keys });
    await expect(run((tx) => changeUserEmail(coord, tx, deputy.id, { email: other.email, sendInvite: false }))).rejects.toBeInstanceOf(ValidationError);
    expect(await pushOf(deputy.id)).toBe(1);
  });

  test("the person signing out their other devices from their only session at the same moment never deadlocks with the change", async () => {
    const { db } = get();
    const { row: deputy, actor: self } = await makeUser(db, "personnel", `ec-self-${seq++}@example.test`);
    const [here] = await db.insert(sessions).values({ token: `ec-s-${seq++}`, userId: deputy.id, expiresAt: new Date(Date.now() + 3_600_000) }).returning();
    await db.insert(pushSubscriptions).values({ userId: deputy.id, endpoint: `https://push.example.test/ec-${seq++}`, keys });
    let change: Promise<unknown> | undefined;
    // With no other session to end, signing out other devices takes the push subscriptions first and audits (a
    // reference to the person's row) last.
    await db.transaction(async (tx) => {
      await tx.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, deputy.id)).for("update");
      change = run((tx2) => changeUserEmail(coord, tx2, deputy.id, { email: fresh(), sendInvite: false })).then(
        () => "done",
        (e: unknown) => e,
      );
      await waitForLockWaits(db, 1);
      await signOutOtherDevices(self, tx, here.id, null);
    });
    expect(await change).toBe("done");
    expect(await pushOf(deputy.id)).toBe(0);
  });

  test("forgets the person's trusted devices, and no one else's", async () => {
    const { db } = get();
    const deputy = await person("personnel");
    const bystander = await person("personnel");
    const expiresAt = new Date(Date.now() + 30 * 86_400_000);
    await db.insert(verifications).values([
      { identifier: `trust-device-ec-${seq++}`, value: deputy.id, expiresAt },
      { identifier: `trust-device-ec-${seq++}`, value: bystander.id, expiresAt },
    ]);
    await run((tx) => changeUserEmail(coord, tx, deputy.id, { email: fresh(), sendInvite: false }));
    const trusted = async (userId: string) => (await db.select().from(verifications).where(and(eq(verifications.value, userId), like(verifications.identifier, "trust-device-%")))).length;
    expect(await trusted(deputy.id)).toBe(0);
    expect(await trusted(bystander.id)).toBe(1);
  });

  test("ends the person's pending sign-in code challenges, and no one else's", async () => {
    const { db } = get();
    const deputy = await person("personnel");
    const bystander = await person("personnel");
    const expiresAt = new Date(Date.now() + 600_000);
    // The two-factor plugin's pending challenge: identifier `2fa-<random>`, value the user id.
    await db.insert(verifications).values([
      { identifier: `2fa-ec-${seq++}`, value: deputy.id, expiresAt },
      { identifier: `2fa-ec-${seq++}`, value: bystander.id, expiresAt },
    ]);
    await run((tx) => changeUserEmail(coord, tx, deputy.id, { email: fresh(), sendInvite: false }));
    const pending = async (userId: string) => (await db.select().from(verifications).where(and(eq(verifications.value, userId), like(verifications.identifier, "2fa-%")))).length;
    expect(await pending(deputy.id)).toBe(0);
    expect(await pending(bystander.id)).toBe(1);
  });

  /**
   * While the test holds `hold`, starts `other` (its own transaction) and, once it waits, the change of the person's
   * email; then lets both run. Both must finish: neither is aborted as a deadlock.
   */
  async function race(userId: string, hold: (tx: Tx) => Promise<unknown>, other: () => Promise<unknown>): Promise<unknown[]> {
    const { db } = get();
    const settle = (p: Promise<unknown>) => p.then(() => "done", (e: unknown) => e);
    let results: Promise<unknown[]> | undefined;
    await db.transaction(async (tx) => {
      await hold(tx);
      const first = settle(other());
      await waitForLockWaits(db, 1);
      const second = settle(run((tx2) => changeUserEmail(coord, tx2, userId, { email: fresh(), sendInvite: false })));
      await waitForLockWaits(db, 2);
      results = Promise.all([first, second]);
    });
    return results!;
  }

  const holdRow = (userId: string) => (tx: Tx) => tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("no key update");
  const openSession = (userId: string) => get().db.insert(sessions).values({ token: `ec-s-${seq++}`, userId, expiresAt: new Date(Date.now() + 3_600_000) });

  test("a deactivation of the same person at the same moment never deadlocks with the change", async () => {
    const deputy = await person("personnel");
    await openSession(deputy.id);
    const results = await race(deputy.id, holdRow(deputy.id), () => run((tx) => deactivateUser(admin, tx, deputy.id, { reason: "Left the agency", lastDay: "2026-01-02" })));
    // The deactivation goes first; the change then finds the account turned off and is refused, not deadlocked.
    expect(results[0]).toBe("done");
    expect(results[1]).toBeInstanceOf(ValidationError);
    expect((results[1] as Error).message).toBe("This account is turned off. Turn it on before changing its sign-in email.");
  });

  test("staff signing the person out everywhere at the same moment never deadlocks with the change", async () => {
    const deputy = await person("personnel");
    await openSession(deputy.id);
    const results = await race(deputy.id, holdRow(deputy.id), () => run((tx) => signOutEverywhere(admin, tx, deputy.id)));
    expect(results).toEqual(["done", "done"]);
  });

  test("the person accepting the newer of two invites at the same moment never deadlocks with the change", async () => {
    const deputy = await person("personnel");
    for (let i = 0; i < 2; i++) await run((tx) => createInvite(coord, tx, deputy.id));
    await drain();
    const token = mailTo(deputy.email).at(-1)?.text.match(/accept-invite\?token=([A-Za-z0-9_-]+)/)?.[1];
    expect(token).toBeDefined();
    const results = await race(deputy.id, holdRow(deputy.id), () => acceptInvite(token!, "a long enough password 1"));
    expect(results).toEqual(["done", "done"]);
  });

  test("an invite accepted while the change holds the person's lock is refused once the change ends it", async () => {
    const deputy = await person("personnel");
    await run((tx) => createInvite(coord, tx, deputy.id));
    await drain();
    const token = mailTo(deputy.email).at(-1)?.text.match(/accept-invite\?token=([A-Za-z0-9_-]+)/)?.[1];
    expect(token).toBeDefined();
    let accept!: Promise<unknown>;
    // The acceptance starts first and waits on the person's lock; the change, holding it, ends the invite at its own
    // later clock and commits; only then does the acceptance read the invite.
    await run(async (tx) => {
      await lockUser(tx, deputy.id);
      accept = acceptInvite(token!, "a long enough password 1").then(
        () => "accepted",
        (e: unknown) => e,
      );
      await waitForLockWaits(get().db, 1);
      await changeUserEmail(coord, tx, deputy.id, { email: fresh(), sendInvite: false });
    });
    const outcome = await accept;
    expect(outcome).toBeInstanceOf(ValidationError);
    expect(await get().db.select().from(accounts).where(eq(accounts.userId, deputy.id))).toEqual([]);
  });

  test("the person finishing a password reset with two links out at the same moment never deadlocks with the change", async () => {
    const deputy = await person("personnel");
    await run((tx) => createInvite(coord, tx, deputy.id));
    const expiresAt = new Date(Date.now() + 3_600_000);
    const links = [`${RESET_TOKEN_PREFIX}ec-r1-${seq++}`, `${RESET_TOKEN_PREFIX}ec-r2-${seq++}`];
    await get().db.insert(verifications).values(links.map((identifier) => ({ identifier, value: deputy.id, expiresAt })));
    const holdLink = (tx: Tx) => tx.select({ id: verifications.id }).from(verifications).where(eq(verifications.identifier, links[1])).for("update");
    const results = await race(deputy.id, holdLink, () => completePasswordReset(get().db, deputy.id));
    expect(results).toEqual(["done", "done"]);
  });

  test("two coordinators changing each other's email at once never deadlock", async () => {
    const { db } = get();
    const [a, b] = [(await makeUser(db, "coordinator", `ec-pair-a-${seq++}@example.test`)).actor, (await makeUser(db, "coordinator", `ec-pair-b-${seq++}@example.test`)).actor];
    // An open invite each, so both changes queue behind the test's lock on it until both have started.
    for (const who of [a, b]) await run((tx) => createInvite(admin, tx, who.userId));
    const settle = (p: Promise<unknown>) => p.then(() => "done", (e: unknown) => e);
    const change = (actor: Actor, target: Actor) => settle(run((tx) => changeUserEmail(actor, tx, target.userId, { email: fresh(), sendInvite: false })));
    let results: Promise<unknown[]> | undefined;
    await db.transaction(async (tx) => {
      await tx.select().from(invites).where(eq(invites.userId, a.userId)).for("update");
      await tx.select().from(invites).where(eq(invites.userId, b.userId)).for("update");
      const one = change(a, b);
      await waitForLockWaits(db, 1);
      const two = change(b, a);
      await waitForLockWaits(db, 2);
      results = Promise.all([one, two]);
    });
    expect(await results).toEqual(["done", "done"]);
  });
});
