import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "./helpers";
import { invites, qualifications, shiftTeams, shiftTimes, userQualifications, users } from "@/db/schema";
import { seed } from "@/db/seed";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { listAudit } from "@/domain/audit/audit";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";
import { useEmailQueue } from "../../setup/email-queue";
import { createUser, deactivateUser, updateUser } from "@/domain/users/users";
import { byText } from "@/lib/sort";
import { routes } from "@/lib/api/registry";
import { updateSettings } from "@/domain/settings/settings";

describe("users", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let coordinator: Actor;
  let personnel: Actor;
  let admin: Actor;
  let qualId: string;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(mail);
    await seed(db);
    coordinator = (await makeUser(db, "coordinator", "coord@example.test")).actor;
    personnel = (await makeUser(db, "personnel", "pers@example.test")).actor;
    admin = (await makeUser(db, "admin", "admin@example.test")).actor;
    [{ id: qualId }] = await db.insert(qualifications).values({ name: "Taser" }).returning();
  });

  const input = { email: "New.Person@Example.test", name: "New Person", phone: "555-555-0123", role: "personnel" as const, rankId: null, badgeNumber: "12" };

  test("personnel and vendors cannot create users", async () => {
    const { db } = get();
    await expect(db.transaction((tx) => createUser(personnel, tx, input))).rejects.toBeInstanceOf(ForbiddenError);
    const vendor: Actor = { userId: personnel.userId, role: "vendor", rankId: null, vendorId: "v" };
    await expect(db.transaction((tx) => createUser(vendor, tx, input))).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("createUser inserts, grants qualifications, invites and audits", async () => {
    const { db } = get();
    mail.clear();
    const u = await db.transaction((tx) => createUser(coordinator, tx, { ...input, qualificationIds: [qualId] }));
    expect(u.email).toBe("new.person@example.test");
    expect(mail.sent).toHaveLength(0);
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(await db.select().from(invites).where(eq(invites.userId, u.id))).toHaveLength(1);
    const q = await db.select().from(userQualifications).where(eq(userQualifications.userId, u.id));
    expect(q).toMatchObject([{ qualificationId: qualId, grantedBy: coordinator.userId }]);
    const audit = await db.transaction((tx) => listAudit(coordinator, tx, { entityId: u.id }, 1));
    expect(audit.map((a) => a.action).sort(byText)).toEqual(["user.create", "user.invite", "user.qualification_grant"]);
  });

  test("Use the agency address copies the agency's address once; unchecked leaves it blank", async () => {
    const { db } = get();
    await db.transaction((tx) => updateSettings(admin, tx, { agency: { address: "133 Sample Palm Drive, Miami, FL 33100" } }));
    const copied = await db.transaction((tx) => createUser(coordinator, tx, { ...input, email: "agency-addr@example.test", useAgencyAddress: true }));
    expect(copied.mailingAddress).toBe("133 Sample Palm Drive, Miami, FL 33100");
    const blankOne = await db.transaction((tx) => createUser(coordinator, tx, { ...input, email: "no-addr@example.test" }));
    expect(blankOne.mailingAddress).toBeNull();

    // A one-time copy: a later agency address change leaves the user's address alone.
    await db.transaction((tx) => updateSettings(admin, tx, { agency: { address: "1 New Office Way, Miami, FL 33100" } }));
    const [after] = await db.select({ mailingAddress: users.mailingAddress }).from(users).where(eq(users.id, copied.id));
    expect(after.mailingAddress).toBe("133 Sample Palm Drive, Miami, FL 33100");

    await expect(db.transaction((tx) => createUser(coordinator, tx, { ...input, email: "vendor-addr@example.test", role: "vendor", useAgencyAddress: true }))).rejects.toThrow(
      "Vendor accounts do not take the agency address.",
    );
    // The copy is held to the mailing address's own limit, so the person can save their Profile unchanged later.
    await db.transaction((tx) => updateSettings(admin, tx, { agency: { address: `Office ${"x".repeat(500)}` } }));
    await expect(db.transaction((tx) => createUser(coordinator, tx, { ...input, email: "long-addr@example.test", useAgencyAddress: true }))).rejects.toThrow(
      "Mailing address must be 500 characters or fewer.",
    );
    await db.transaction((tx) => updateSettings(admin, tx, { agency: { address: "  " } }));
    await expect(db.transaction((tx) => createUser(coordinator, tx, { ...input, email: "none-set@example.test", useAgencyAddress: true }))).rejects.toThrow(
      "The agency has no address to copy. Add it under Agency settings first.",
    );
    expect(routes["POST /users"].body?.safeParse({ ...input, email: "api-addr@example.test", useAgencyAddress: true }).data).toMatchObject({ useAgencyAddress: true });
  });

  test("a shift team and shift time can be set when the user is created, both or neither", async () => {
    const { db } = get();
    const [team] = await db.insert(shiftTeams).values({ name: "Create Alpha", cycle: "1100", anchorDate: "2027-01-01" }).returning();
    const [time] = await db.insert(shiftTimes).values({ label: "Create 6 AM to 6 PM", startTime: "06:00", endTime: "18:00" }).returning();
    const shifted = await db.transaction((tx) => createUser(coordinator, tx, { ...input, email: "shifted@example.test", shiftTeamId: team.id, shiftTimeId: time.id }));
    expect(shifted).toMatchObject({ shiftTeamId: team.id, shiftTimeId: time.id });
    const plain = await db.transaction((tx) => createUser(coordinator, tx, { ...input, email: "plain@example.test" }));
    expect(plain).toMatchObject({ shiftTeamId: null, shiftTimeId: null });
    await expect(db.transaction((tx) => createUser(coordinator, tx, { ...input, email: "half@example.test", shiftTeamId: team.id }))).rejects.toThrow(
      "Choose both a team and a shift time, or None for both.",
    );
    await expect(
      db.transaction((tx) => createUser(coordinator, tx, { ...input, email: "vendorshift@example.test", role: "vendor", shiftTeamId: team.id, shiftTimeId: time.id })),
    ).rejects.toThrow("Vendor accounts have no shift.");
    expect(routes["POST /users"].body?.safeParse({ ...input, email: "api@example.test", shiftTeamId: team.id, shiftTimeId: time.id }).data).toMatchObject({ shiftTeamId: team.id, shiftTimeId: time.id });
  });

  test("duplicate email is refused", async () => {
    const { db } = get();
    await expect(db.transaction((tx) => createUser(coordinator, tx, input))).rejects.toBeInstanceOf(ValidationError);
  });

  test("a coordinator cannot create or promote an admin", async () => {
    const { db } = get();
    await expect(
      db.transaction((tx) => createUser(coordinator, tx, { ...input, email: "a2@example.test", role: "admin" })),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      db.transaction((tx) => updateUser(coordinator, tx, personnel.userId, { role: "admin" })),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(db.transaction((tx) => deactivateUser(coordinator, tx, admin.userId, { reason: "Left the agency", lastDay: "2026-01-02" }))).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("updateUser changes fields and audits before and after", async () => {
    const { db } = get();
    const u = await db.transaction((tx) => updateUser(coordinator, tx, personnel.userId, { phone: "(555) 555-0199", badgeNumber: "7" }));
    expect(u).toMatchObject({ phone: "555-555-0199", badgeNumber: "7" });
    const audit = await db.transaction((tx) => listAudit(coordinator, tx, { entityId: personnel.userId }, 1));
    expect(audit.some((a) => a.action === "user.update")).toBe(true);
  });

  test("updateUser changes a vendor login's mailing address, cleaned and audited", async () => {
    const { db } = get();
    const { actor: vendor } = await makeUser(db, "vendor", "vendor-address@example.test");
    const u = await db.transaction((tx) => updateUser(admin, tx, vendor.userId, { mailingAddress: "  9 bay rd, miami, FL 33100 " }));
    expect(u.mailingAddress).toBe("9 Bay Rd, Miami, FL 33100");
    const audit = await db.transaction((tx) => listAudit(admin, tx, { entityId: vendor.userId }, 1));
    expect(audit.some((a) => a.action === "user.update")).toBe(true);
  });

  test("a stored address longer than the limit is kept when sent back, and can be cleared or replaced", async () => {
    const { db } = get();
    const legacy = "1 Long Rd, Miami, FL 33100 ".repeat(25).trim();
    expect(legacy.length).toBeGreaterThan(500);
    for (const role of ["personnel", "vendor"] as const) {
      const { actor: who } = await makeUser(db, role, `legacy-address-${role}@example.test`);
      const store = () => db.update(users).set({ mailingAddress: legacy }).where(eq(users.id, who.userId));
      const save = (mailingAddress: string | null, name?: string) => db.transaction((tx) => updateUser(admin, tx, who.userId, { mailingAddress, ...(name ? { name } : {}) }));
      await store();
      await expect(save(legacy, "Kept Address")).resolves.toMatchObject({ name: "Kept Address", mailingAddress: legacy });
      await expect(save(null)).resolves.toMatchObject({ mailingAddress: null });
      await store();
      await expect(save("9 Bay Rd, Miami, FL 33100")).resolves.toMatchObject({ mailingAddress: "9 Bay Rd, Miami, FL 33100" });
      await expect(save(`${legacy} Apt 2`)).rejects.toThrow("Mailing address must be 500 characters or fewer.");
    }
  });

  test("an assistant coordinator changes a vendor login, as the API description says", async () => {
    const { db } = get();
    const { actor: assistant } = await makeUser(db, "assistant_coordinator", "asst-vendor-login@example.test");
    const { actor: vendor } = await makeUser(db, "vendor", "vendor-login-name@example.test");
    await expect(db.transaction((tx) => updateUser(assistant, tx, vendor.userId, { name: "Front Desk" }))).resolves.toMatchObject({ name: "Front Desk" });
    expect(routes["PATCH /users/{id}"].description).toContain("deputy, assistant coordinator and vendor login accounts");
  });

  test("deactivateUser keeps the row and history and audits", async () => {
    const { db } = get();
    const { row } = await makeUser(db, "personnel", "gone@example.test");
    await db.transaction((tx) => deactivateUser(coordinator, tx, row.id, { reason: "Left the agency", lastDay: "2026-01-02" }));
    const [after] = await db.select().from(users).where(eq(users.id, row.id));
    expect(after).toMatchObject({ active: false, email: "gone@example.test" });
    const audit = await db.transaction((tx) => listAudit(coordinator, tx, { entityId: row.id }, 1));
    expect(audit.map((a) => a.action)).toContain("user.deactivate");
  });

  test("personnel cannot deactivate; nobody can deactivate themselves", async () => {
    const { db } = get();
    await expect(db.transaction((tx) => deactivateUser(personnel, tx, coordinator.userId, { reason: "Left the agency", lastDay: "2026-01-02" }))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(db.transaction((tx) => deactivateUser(coordinator, tx, coordinator.userId, { reason: "Left the agency", lastDay: "2026-01-02" }))).rejects.toBeInstanceOf(ValidationError);
  });

  test("the last active admin cannot demote themselves; with another active admin they can", async () => {
    const { db } = get();
    const solo = (await makeUser(db, "admin", "solo-admin@example.test")).actor;
    // Every other admin is inactive: solo is the last one who can reach the admin-only settings.
    await db.update(users).set({ active: false }).where(eq(users.role, "admin"));
    await db.update(users).set({ active: true }).where(eq(users.id, solo.userId));
    const err = await db.transaction((tx) => updateUser(solo, tx, solo.userId, { role: "coordinator" })).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toBe("At least one active admin is needed. Make someone else an admin first.");
    expect((await db.select().from(users).where(eq(users.id, solo.userId)))[0].role).toBe("admin");
    // A name change is still fine.
    await db.transaction((tx) => updateUser(solo, tx, solo.userId, { name: "Solo Admin" }));

    const next = (await makeUser(db, "coordinator", "next-admin@example.test")).actor;
    await db.transaction((tx) => updateUser(solo, tx, next.userId, { role: "admin" }));
    const after = await db.transaction((tx) => updateUser(solo, tx, solo.userId, { role: "coordinator" }));
    expect(after.role).toBe("coordinator");
  });
});
