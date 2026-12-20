import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { auditLog, users } from "@/db/schema";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { getOwnContact, updateOwnContact } from "@/domain/users/contact";
import { updateSettings } from "@/domain/settings/settings";
import { updateMailingAddressFor } from "@/domain/users/staff-access";
import { makeUser } from "./helpers";

describe("own contact details", () => {
  const get = useTestDb();

  test("a deputy updates their own phone and mailing address, audited", async () => {
    const { actor } = await makeUser(get().db, "personnel", "contact1@example.test");
    await get().db.transaction((tx) => updateOwnContact(actor, tx, { phone: " 555-555-0101 ", mailingAddress: "PO Box 9, Pine Harbor, FL 32401" }));
    const [row] = await get().db.select().from(users).where(eq(users.id, actor.userId));
    expect(row.phone).toBe("555-555-0101");
    expect(row.mailingAddress).toBe("PO Box 9, Pine Harbor, FL 32401");
    const contact = await get().db.transaction((tx) => getOwnContact(actor, tx));
    expect(contact).toMatchObject({ email: "contact1@example.test", phone: "555-555-0101", mailingAddress: "PO Box 9, Pine Harbor, FL 32401" });
    const audits = await get().db.select().from(auditLog).where(eq(auditLog.action, "user.contact_update"));
    expect(audits).toHaveLength(1);
    expect(audits[0].entityId).toBe(actor.userId);
  });

  test("a mailing address typed in lowercase saves with capitals", async () => {
    const { actor } = await makeUser(get().db, "personnel", "contact-case@example.test");
    await get().db.transaction((tx) => updateOwnContact(actor, tx, { phone: null, mailingAddress: "10 maple test rd, anytown, fl 00000" }));
    const [row] = await get().db.select().from(users).where(eq(users.id, actor.userId));
    expect(row.mailingAddress).toBe("10 Maple Test Rd, Anytown, FL 00000");
  });

  test("blank values clear, long values are refused, vendors are refused", async () => {
    const { actor } = await makeUser(get().db, "personnel", "contact2@example.test");
    await get().db.transaction((tx) => updateOwnContact(actor, tx, { phone: "  ", mailingAddress: "" }));
    const [row] = await get().db.select().from(users).where(eq(users.id, actor.userId));
    expect(row.phone).toBeNull();
    expect(row.mailingAddress).toBeNull();
    await expect(get().db.transaction((tx) => updateOwnContact(actor, tx, { phone: "1".repeat(41), mailingAddress: null }))).rejects.toBeInstanceOf(ValidationError);
    const vendor = (await makeUser(get().db, "vendor", "contact3@example.test")).actor;
    await expect(get().db.transaction((tx) => updateOwnContact(vendor, tx, { phone: null, mailingAddress: null }))).rejects.toBeInstanceOf(ForbiddenError);
  });
  test("with self-service addresses off, a deputy cannot change their mailing address but can still save a new phone; staff still can", async () => {
    const admin = (await makeUser(get().db, "admin", "contact-lock-admin@example.test")).actor;
    const { actor } = await makeUser(get().db, "personnel", "contact-lock@example.test", { mailingAddress: "1 Agency Way, Pine Harbor, FL 32401" });
    await get().db.transaction((tx) => updateSettings(admin, tx, { staffAddressSelfEdit: false }));
    try {
      await expect(get().db.transaction((tx) => updateOwnContact(actor, tx, { phone: null, mailingAddress: "9 Home St, Pine Harbor, FL 32401" }))).rejects.toThrow("Your coordinator manages your mailing address.");
      await get().db.transaction((tx) => updateOwnContact(actor, tx, { phone: "555-555-0199", mailingAddress: "1 Agency Way, Pine Harbor, FL 32401" }));
      const [row] = await get().db.select().from(users).where(eq(users.id, actor.userId));
      expect(row).toMatchObject({ phone: "555-555-0199", mailingAddress: "1 Agency Way, Pine Harbor, FL 32401" });
      await get().db.transaction((tx) => updateMailingAddressFor(admin, tx, actor.userId, "9 Home St, Pine Harbor, FL 32401"));
      const [after] = await get().db.select().from(users).where(eq(users.id, actor.userId));
      expect(after.mailingAddress).toBe("9 Home St, Pine Harbor, FL 32401");
      // An address stored untidy (before tidying, or set by staff as typed): the same address sent back still saves the
      // phone, and is kept exactly as stored. A form that sends no address keeps it too, even if staff changed it meanwhile.
      await get().db.update(users).set({ mailingAddress: "10 maple rd, pine harbor, fl 32401" }).where(eq(users.id, actor.userId));
      await get().db.transaction((tx) => updateOwnContact(actor, tx, { phone: "555-555-0198", mailingAddress: "10 maple rd, pine harbor, fl 32401" }));
      await get().db.transaction((tx) => updateOwnContact(actor, tx, { phone: "555-555-0197" }));
      const [kept] = await get().db.select().from(users).where(eq(users.id, actor.userId));
      expect(kept).toMatchObject({ phone: "555-555-0197", mailingAddress: "10 maple rd, pine harbor, fl 32401" });
      await get().db.update(users).set({ mailingAddress: "9 Home St, Pine Harbor, FL 32401" }).where(eq(users.id, actor.userId));
      // A coordinator's own Profile is not locked: they set anyone's address anyway.
      await get().db.transaction((tx) => updateOwnContact(admin, tx, { phone: null, mailingAddress: "2 Office Rd, Pine Harbor, FL 32401" }));
    } finally {
      await get().db.transaction((tx) => updateSettings(admin, tx, { staffAddressSelfEdit: true }));
    }
  });
});
