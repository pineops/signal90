import { describe, expect, test } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { addressReviews, auditLog, users } from "@/db/schema";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { updateSettings } from "@/domain/settings/settings";
import { updateOwnContact } from "@/domain/users/contact";
import { agencyAddressTargets, setAllToAgencyAddress } from "@/domain/users/staff-access";
import { makeUser } from "./helpers";

const AGENCY = "1 Agency Way\nPine Harbor, FL 32401";

/** Owner decision 2026-12-07: admins and coordinators can set every staff mailing address to the agency's, any time. */
describe("set every deputy to the agency address", () => {
  const get = useTestDb();
  const addressOf = async (id: string) => (await get().db.select({ a: users.mailingAddress }).from(users).where(eq(users.id, id)))[0].a;

  test("changes every active or suspended staff account that differs, audited; skips vendors, deactivated and unchanged accounts", async () => {
    const admin = (await makeUser(get().db, "admin", "aa-admin@example.test")).actor;
    await get().db.transaction((tx) => updateSettings(admin, tx, { agency: { address: AGENCY } }));
    const home = await makeUser(get().db, "personnel", "aa-home@example.test", { mailingAddress: "9 Home St, Pine Harbor, FL 32401" });
    const same = await makeUser(get().db, "personnel", "aa-same@example.test", { mailingAddress: AGENCY });
    const suspended = await makeUser(get().db, "personnel", "aa-susp@example.test", { suspendedUntil: new Date(Date.now() + 86_400_000) });
    const gone = await makeUser(get().db, "personnel", "aa-gone@example.test", { active: false, deactivatedAt: new Date(), mailingAddress: "5 Old Rd, Pine Harbor, FL 32401" });
    const vendor = await makeUser(get().db, "vendor", "aa-vendor@example.test", { mailingAddress: "7 Vendor Ln, Pine Harbor, FL 32401" });
    // A deputy's kept-as-entered address waiting for review closes as corrected.
    await get().db.transaction((tx) => updateOwnContact(home.actor, tx, { phone: null, mailingAddress: "9 Home Street, Pine Harbor, FL 32401", mailingCheck: "kept" }));

    const preview = await get().db.transaction((tx) => agencyAddressTargets(admin, tx));
    expect(preview.address).toBe(AGENCY);
    const result = await get().db.transaction((tx) => setAllToAgencyAddress(admin, tx, preview));
    expect(result.changed).toBe(preview.toChange);

    expect(await addressOf(home.row.id)).toBe(AGENCY);
    expect(await addressOf(suspended.row.id)).toBe(AGENCY);
    expect(await addressOf(same.row.id)).toBe(AGENCY);
    expect(await addressOf(gone.row.id)).toBe("5 Old Rd, Pine Harbor, FL 32401");
    expect(await addressOf(vendor.row.id)).toBe("7 Vendor Ln, Pine Harbor, FL 32401");
    const audited = await get().db
      .select({ id: auditLog.entityId })
      .from(auditLog)
      .where(and(eq(auditLog.action, "user.contact_update"), eq(auditLog.actorUserId, admin.userId), inArray(auditLog.entityId, [home.row.id, same.row.id, suspended.row.id])));
    expect(new Set(audited.map((a) => a.id))).toEqual(new Set([home.row.id, suspended.row.id]));
    expect(audited).toHaveLength(2);
    const [review] = await get().db.select().from(addressReviews).where(eq(addressReviews.userId, home.row.id));
    expect(review).toMatchObject({ outcome: "corrected" });
    // Pressed again, nothing is left to change.
    const again = await get().db.transaction((tx) => agencyAddressTargets(admin, tx));
    expect(again.toChange).toBe(0);
    expect((await get().db.transaction((tx) => setAllToAgencyAddress(admin, tx, again))).changed).toBe(0);
  });

  test("pressed by a coordinator, admin accounts keep their own address", async () => {
    const admin = (await makeUser(get().db, "admin", "aa-admin3@example.test")).actor;
    await get().db.transaction((tx) => updateSettings(admin, tx, { agency: { address: AGENCY } }));
    const other = await makeUser(get().db, "admin", "aa-admin4@example.test", { mailingAddress: "3 Admin Ct, Pine Harbor, FL 32401" });
    const coord = (await makeUser(get().db, "coordinator", "aa-coord@example.test")).actor;
    const deputy = await makeUser(get().db, "personnel", "aa-dep3@example.test", { mailingAddress: "8 Bay Rd, Pine Harbor, FL 32401" });
    // The confirmation names who changes: coordinators are included, and admins only when an admin presses it.
    const byAdmin = await get().db.transaction((tx) => agencyAddressTargets(admin, tx));
    expect(byAdmin.roles.admin).toBeGreaterThan(0);
    const byCoord = await get().db.transaction((tx) => agencyAddressTargets(coord, tx));
    expect(byCoord.roles.coordinator).toBeGreaterThan(0);
    expect(byCoord.roles.personnel).toBeGreaterThan(0);
    expect(byCoord.roles.admin).toBe(0);
    expect(byCoord.roles.personnel + byCoord.roles.coordinator).toBe(byCoord.toChange);
    await get().db.transaction(async (tx) => setAllToAgencyAddress(coord, tx, await agencyAddressTargets(coord, tx)));
    expect(await addressOf(other.row.id)).toBe("3 Admin Ct, Pine Harbor, FL 32401");
    expect(await addressOf(deputy.row.id)).toBe(AGENCY);
  });

  test("refused, changing nothing, when the address or the accounts differ from the confirmed preview", async () => {
    const admin = (await makeUser(get().db, "admin", "aa-admin5@example.test")).actor;
    await get().db.transaction((tx) => updateSettings(admin, tx, { agency: { address: AGENCY } }));
    const deputy = await makeUser(get().db, "personnel", "aa-dep5@example.test", { mailingAddress: "4 Gulf Dr, Pine Harbor, FL 32401" });
    const preview = await get().db.transaction((tx) => agencyAddressTargets(admin, tx));
    // Another deputy joins after the preview: the count no longer matches.
    await makeUser(get().db, "personnel", "aa-dep6@example.test", { mailingAddress: "6 Gulf Dr, Pine Harbor, FL 32401" });
    await expect(get().db.transaction((tx) => setAllToAgencyAddress(admin, tx, preview))).rejects.toThrow("The addresses changed since you looked. Check again.");
    // The agency address was edited after the preview.
    const fresh = await get().db.transaction((tx) => agencyAddressTargets(admin, tx));
    await get().db.transaction((tx) => updateSettings(admin, tx, { agency: { address: "2 Agency Way\nPine Harbor, FL 32401" } }));
    await expect(get().db.transaction((tx) => setAllToAgencyAddress(admin, tx, fresh))).rejects.toBeInstanceOf(ValidationError);
    expect(await addressOf(deputy.row.id)).toBe("4 Gulf Dr, Pine Harbor, FL 32401");
    // Same count, different account: one target is set to the agency address by hand, another account moves away.
    await get().db.transaction((tx) => updateSettings(admin, tx, { agency: { address: AGENCY } }));
    const atAgency = await makeUser(get().db, "personnel", "aa-dep7@example.test", { mailingAddress: AGENCY });
    const swap = await get().db.transaction((tx) => agencyAddressTargets(admin, tx));
    await get().db.update(users).set({ mailingAddress: AGENCY }).where(eq(users.id, deputy.row.id));
    await get().db.update(users).set({ mailingAddress: "7 Gulf Dr, Pine Harbor, FL 32401" }).where(eq(users.id, atAgency.row.id));
    expect((await get().db.transaction((tx) => agencyAddressTargets(admin, tx))).toChange).toBe(swap.toChange);
    await expect(get().db.transaction((tx) => setAllToAgencyAddress(admin, tx, swap))).rejects.toThrow("The addresses changed since you looked. Check again.");
    expect(await addressOf(atAgency.row.id)).toBe("7 Gulf Dr, Pine Harbor, FL 32401");
  });

  test("refused when the agency has no address, and for personnel", async () => {
    const admin = (await makeUser(get().db, "admin", "aa-admin2@example.test")).actor;
    await get().db.transaction((tx) => updateSettings(admin, tx, { agency: { address: "  " } }));
    await expect(get().db.transaction((tx) => setAllToAgencyAddress(admin, tx, { key: "" }))).rejects.toBeInstanceOf(ValidationError);
    const deputy = (await makeUser(get().db, "personnel", "aa-dep@example.test")).actor;
    await expect(get().db.transaction((tx) => agencyAddressTargets(deputy, tx))).rejects.toBeInstanceOf(ForbiddenError);
  });
});
