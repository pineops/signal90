import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, gt } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { makeUser } from "../users/helpers";
import { setupFixture } from "../assignments/helpers";
import { accounts, auditLog, sessions, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { checkSessionAllowed, loadActiveActor } from "@/domain/auth/sign-in-policy";
import { ForbiddenError, NotFoundError, ValidationError } from "@/domain/errors";
import { deactivateVendor } from "@/domain/vendors/deactivate";
import { createVendorLogin } from "@/domain/vendors/vendors";
import { turnOnNote } from "@/domain/vendors/vendor-login-copy";
import { changeVendorLoginEmail, renameVendorLogin, resendVendorLoginInvite, turnOffVendorLogin, turnOnVendorLogin } from "@/domain/vendors/vendor-logins";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

const INVITE = "Set up your Signal 90 account";

/**
 * Spec section 8 (owner decision 2026-12-14): each login on a vendor's Vendor logins card gets Edit name, Change email
 * (coordinators and admins only), Turn off and Turn on with a reason, and Resend invite while it was never set up. Each
 * names the vendor and the login, so the vendor's page never reaches another vendor's login or a staff account.
 */
describe("staff fix, turn off and re-invite a vendor's logins from the vendor", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let asst: Actor;
  let seq = 0;

  const login = () => f.run((tx) => createVendorLogin(f.coord, tx, f.vendorId, { email: `vlg-login-${seq++}@example.test`, name: "Pat Rivera" }));
  const row = async (id: string) => (await get().db.select().from(users).where(eq(users.id, id)))[0];
  const givePassword = (userId: string) => get().db.insert(accounts).values({ id: randomUUID(), accountId: userId, providerId: "credential", userId, password: "hashed" });
  const openSessions = async (userId: string) => get().db.select().from(sessions).where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, new Date())));
  const mailTo = (email: string) => mail.sent.filter((m) => m.to.includes(email));

  beforeAll(async () => {
    setEmailSender(mail);
    f = await setupFixture(get().db, "vlg");
    asst = (await makeUser(get().db, "assistant_coordinator", "vlg-asst@example.test")).actor;
  });

  test("a coordinator renames a vendor login; a blank name is refused", async () => {
    const l = await login();
    await f.run((tx) => renameVendorLogin(f.coord, tx, f.vendorId, l.id, "  Pat Rivera-Lane "));
    expect((await row(l.id)).name).toBe("Pat Rivera-Lane");
    const [entry] = await get().db.select().from(auditLog).where(and(eq(auditLog.entityId, l.id), eq(auditLog.action, "user.update")));
    expect(entry.actorUserId).toBe(f.coord.userId);
    await expect(f.run((tx) => renameVendorLogin(f.coord, tx, f.vendorId, l.id, "  "))).rejects.toBeInstanceOf(ValidationError);
  });

  test("a coordinator changes a login's email, and the new address gets an invite; an assistant coordinator cannot", async () => {
    const l = await login();
    await expect(f.run((tx) => changeVendorLoginEmail(asst, tx, f.vendorId, l.id, { email: "vlg-asst-try@example.test", sendInvite: true }))).rejects.toBeInstanceOf(ForbiddenError);
    expect((await row(l.id)).email).toBe(l.email);

    await f.run((tx) => changeVendorLoginEmail(f.coord, tx, f.vendorId, l.id, { email: "VLG-Moved@Example.test", sendInvite: true }));
    expect((await row(l.id)).email).toBe("vlg-moved@example.test");
    await drain();
    expect(mailTo("vlg-moved@example.test").map((m) => m.subject)).toEqual([INVITE]);
  });

  test("turning a login off needs a reason, ends its sessions and keeps it from signing in; turning it on lets it back", async () => {
    const l = await login();
    await get().db.insert(sessions).values({ token: `vlg-${randomUUID()}`, userId: l.id, expiresAt: new Date(Date.now() + 3_600_000) });
    expect(await openSessions(l.id)).toHaveLength(1);

    await expect(f.run((tx) => turnOffVendorLogin(f.coord, tx, f.vendorId, l.id, " "))).rejects.toBeInstanceOf(ValidationError);
    await f.run((tx) => turnOffVendorLogin(f.coord, tx, f.vendorId, l.id, "Left the company"));
    expect(await openSessions(l.id)).toEqual([]);
    expect(await f.run((tx) => loadActiveActor(tx, l.id))).toBeNull();
    expect(await checkSessionAllowed(get().db, l.id)).toBe("ACCOUNT_DISABLED");
    const [off] = await get().db.select().from(auditLog).where(and(eq(auditLog.entityId, l.id), eq(auditLog.action, "user.deactivate")));
    expect(off.reason).toBe("Left the company");
    // The vendor itself stays active: only the login is off.
    const sibling = await login();
    expect(await f.run((tx) => loadActiveActor(tx, sibling.id))).not.toBeNull();

    await expect(f.run((tx) => turnOnVendorLogin(f.coord, tx, f.vendorId, l.id, ""))).rejects.toBeInstanceOf(ValidationError);
    await f.run((tx) => turnOnVendorLogin(f.coord, tx, f.vendorId, l.id, "Back with the company"));
    expect(await f.run((tx) => loadActiveActor(tx, l.id))).not.toBeNull();
    expect(await checkSessionAllowed(get().db, l.id)).toBeNull();
    const [on] = await get().db.select().from(auditLog).where(and(eq(auditLog.entityId, l.id), eq(auditLog.action, "user.reactivate")));
    expect(on.reason).toBe("Back with the company");
  });

  test("Resend invite sends a new invite to a login that never set a password, and is refused once it has one", async () => {
    const l = await login();
    await drain();
    const before = mailTo(l.email).length;
    await f.run((tx) => resendVendorLoginInvite(f.coord, tx, f.vendorId, l.id));
    await drain();
    expect(mailTo(l.email).map((m) => m.subject).slice(before)).toEqual([INVITE]);

    await givePassword(l.id);
    await expect(f.run((tx) => resendVendorLoginInvite(f.coord, tx, f.vendorId, l.id))).rejects.toBeInstanceOf(ValidationError);
  });

  test("an assistant coordinator renames, turns off and on, and resends an invite, but cannot change the email", async () => {
    const l = await login();
    await f.run((tx) => renameVendorLogin(asst, tx, f.vendorId, l.id, "Pat Rivera Jr."));
    expect((await row(l.id)).name).toBe("Pat Rivera Jr.");
    await f.run((tx) => resendVendorLoginInvite(asst, tx, f.vendorId, l.id));
    await f.run((tx) => turnOffVendorLogin(asst, tx, f.vendorId, l.id, "Not with them now"));
    expect((await row(l.id)).active).toBe(false);
    await f.run((tx) => turnOnVendorLogin(asst, tx, f.vendorId, l.id, "Back again"));
    expect((await row(l.id)).active).toBe(true);
    await expect(f.run((tx) => changeVendorLoginEmail(asst, tx, f.vendorId, l.id, { email: "vlg-asst-email@example.test", sendInvite: false }))).rejects.toBeInstanceOf(ForbiddenError);
    expect((await row(l.id)).email).toBe(l.email);
  });

  test("a deputy or a vendor login can do none of it", async () => {
    const l = await login();
    const other = await login();
    const deputy = await f.person();
    const vendorActor: Actor = { userId: other.id, role: "vendor", rankId: null, vendorId: f.vendorId };
    for (const actor of [deputy, vendorActor]) {
      await expect(f.run((tx) => renameVendorLogin(actor, tx, f.vendorId, l.id, "Changed"))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(f.run((tx) => changeVendorLoginEmail(actor, tx, f.vendorId, l.id, { email: `vlg-no-${seq++}@example.test`, sendInvite: false }))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(f.run((tx) => turnOffVendorLogin(actor, tx, f.vendorId, l.id, "No"))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(f.run((tx) => resendVendorLoginInvite(actor, tx, f.vendorId, l.id))).rejects.toBeInstanceOf(ForbiddenError);
    }
    await get().db.update(users).set({ active: false }).where(eq(users.id, l.id));
    for (const actor of [deputy, vendorActor]) await expect(f.run((tx) => turnOnVendorLogin(actor, tx, f.vendorId, l.id, "No"))).rejects.toBeInstanceOf(ForbiddenError);
    expect(await row(l.id)).toMatchObject({ name: "Pat Rivera", email: l.email, active: false });
  });

  test("the vendor's page reaches only its own logins: another vendor's login or a staff account is not found and stays as it was", async () => {
    const theirs = await f.run((tx) => createVendorLogin(f.coord, tx, f.otherVendorId, { email: `vlg-theirs-${seq++}@example.test`, name: "Sam Okafor" }));
    const deputy = await f.person();
    for (const id of [theirs.id, deputy.userId]) {
      const was = await row(id);
      await expect(f.run((tx) => renameVendorLogin(f.coord, tx, f.vendorId, id, "Changed"))).rejects.toBeInstanceOf(NotFoundError);
      await expect(f.run((tx) => changeVendorLoginEmail(f.coord, tx, f.vendorId, id, { email: `vlg-stray-${seq++}@example.test`, sendInvite: false }))).rejects.toBeInstanceOf(NotFoundError);
      await expect(f.run((tx) => turnOffVendorLogin(f.coord, tx, f.vendorId, id, "No"))).rejects.toBeInstanceOf(NotFoundError);
      await expect(f.run((tx) => resendVendorLoginInvite(f.coord, tx, f.vendorId, id))).rejects.toBeInstanceOf(NotFoundError);
      await get().db.update(users).set({ active: false }).where(eq(users.id, id));
      await expect(f.run((tx) => turnOnVendorLogin(f.coord, tx, f.vendorId, id, "No"))).rejects.toBeInstanceOf(NotFoundError);
      await get().db.update(users).set({ active: true }).where(eq(users.id, id));
      expect(await row(id)).toMatchObject({ name: was.name, email: was.email, active: true });
    }
    // Through its own vendor, the same login can be changed.
    await f.run((tx) => renameVendorLogin(f.coord, tx, f.otherVendorId, theirs.id, "Sam Okafor-Reyes"));
    expect((await row(theirs.id)).name).toBe("Sam Okafor-Reyes");
  });

  test("turning a login on tells which case it is in: set up, never set up, or its vendor turned off", async () => {
    const g = await setupFixture(get().db, "vlo");
    const make = (n: string) => g.run((tx) => createVendorLogin(g.coord, tx, g.vendorId, { email: `vlo-${n}@example.test`, name: `Robin Hale ${n}` }));
    const never = await make("never");
    const setUp = await make("setup");
    await givePassword(setUp.id);
    for (const l of [never, setUp]) await g.run((tx) => turnOffVendorLogin(g.coord, tx, g.vendorId, l.id, "Away"));

    const neverOn = await g.run((tx) => turnOnVendorLogin(g.coord, tx, g.vendorId, never.id, "Back"));
    expect(neverOn).toEqual({ vendorActive: true, hasPassword: false });
    expect(turnOnNote(neverOn)).toContain("Resend invite");
    const setUpOn = await g.run((tx) => turnOnVendorLogin(g.coord, tx, g.vendorId, setUp.id, "Back"));
    expect(setUpOn).toEqual({ vendorActive: true, hasPassword: true });
    expect(turnOnNote(setUpOn)).toBe("They sign in with their password, or reset it.");

    await g.run((tx) => turnOffVendorLogin(g.coord, tx, g.vendorId, setUp.id, "Away again"));
    await g.run((tx) => deactivateVendor(g.coord, tx, g.vendorId, { reason: "Closed for the season", cancelJobIds: [], forVendor: false }));
    const closedOn = await g.run((tx) => turnOnVendorLogin(g.coord, tx, g.vendorId, setUp.id, "Back"));
    expect(closedOn).toEqual({ vendorActive: false, hasPassword: true });
    expect(turnOnNote(closedOn)).toBe("They cannot sign in until the vendor is reactivated.");
    expect(await checkSessionAllowed(get().db, setUp.id)).toBe("ACCOUNT_DISABLED");
  });

  test("a login of a deactivated vendor gets no invite: it could not sign in", async () => {
    const g = await setupFixture(get().db, "vlh");
    const l = await g.run((tx) => createVendorLogin(g.coord, tx, g.vendorId, { email: "vlh-login@example.test", name: "Lee Moreno" }));
    await g.run((tx) => deactivateVendor(g.coord, tx, g.vendorId, { reason: "Closed for the season", cancelJobIds: [], forVendor: false }));
    await expect(g.run((tx) => resendVendorLoginInvite(g.coord, tx, g.vendorId, l.id))).rejects.toThrow("This vendor is deactivated.");
  });
});
