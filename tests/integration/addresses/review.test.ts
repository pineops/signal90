import { beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import type { Tx } from "@/db/client";
import { addressReviews, auditLog, notifications, vendorUsers } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { approveAddressReview, openAddressReviews } from "@/domain/addresses/review";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { updateOwnContact } from "@/domain/users/contact";
import { updateMailingAddressFor } from "@/domain/users/staff-access";
import { addLocation, updateLocation } from "@/domain/vendors/vendors";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";

/** Address review (owner decision 2026-11-29): kept-as-entered addresses from deputies and vendors wait for staff. */
describe("address review", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let vendor: Actor;
  const run = <T>(fn: (tx: Tx) => Promise<T>) => get().db.transaction(fn);
  const PIN = { lat: 25.7, lng: -80.2, source: "auto" as const };
  const open = () => run((tx) => openAddressReviews(fx.coord, tx));
  const alerts = (userId: string) => get().db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, "address.corrected")));
  const audits = async (entityId: string) => (await get().db.select().from(auditLog).where(eq(auditLog.entityId, entityId))).map((a) => a.action);

  beforeAll(async () => {
    fx = await setupFixture(get().db, "ar");
    const made = await makeUser(get().db, "vendor", "ar-vendor@example.test");
    vendor = { ...made.actor, vendorId: fx.vendorId };
    await get().db.insert(vendorUsers).values({ userId: made.row.id, vendorId: fx.vendorId });
  });

  test("a deputy's mailing address kept as entered is saved and goes to review; a later verified one withdraws it", async () => {
    const me = await fx.person();
    await run((tx) => updateOwnContact(me, tx, { phone: null, mailingAddress: "133 Sample Palm Dr, Miami, Fl", mailingCheck: "kept" }));
    const mine = (await open()).filter((r) => r.href === `/admin/users/${me.userId}`);
    expect(mine.map((r) => [r.kind, r.address])).toEqual([["mailing", "133 Sample Palm Dr, Miami, Fl"]]);
    // A second kept save updates the same review rather than adding one.
    await run((tx) => updateOwnContact(me, tx, { phone: null, mailingAddress: "133 Sample Palm Drive, Miami, Fl", mailingCheck: "kept" }));
    expect((await open()).filter((r) => r.href === `/admin/users/${me.userId}`).map((r) => r.address)).toEqual(["133 Sample Palm Drive, Miami, Fl"]);
    await run((tx) => updateOwnContact(me, tx, { phone: null, mailingAddress: "133 Sample Palm Drive, Miami, FL 33100", mailingCheck: "verified" }));
    expect((await open()).filter((r) => r.href === `/admin/users/${me.userId}`)).toEqual([]);
  });

  test("a verified address, an unchanged one, or a coordinator's own keep opens no review", async () => {
    const me = await fx.person();
    await run((tx) => updateOwnContact(me, tx, { phone: null, mailingAddress: "1 Verified Way", mailingCheck: "verified" }));
    await run((tx) => updateOwnContact(me, tx, { phone: "305-555-0100", mailingAddress: "1 Verified Way", mailingCheck: "kept" }));
    await run((tx) => updateOwnContact(fx.coord, tx, { phone: null, mailingAddress: "9 Staff St", mailingCheck: "kept" }));
    await run((tx) => updateMailingAddressFor(fx.coord, tx, me.userId, "2 Staff Typed Rd"));
    const hrefs = (await open()).map((r) => r.href);
    expect(hrefs).not.toContain(`/admin/users/${me.userId}`);
    expect(hrefs).not.toContain(`/admin/users/${fx.coord.userId}`);
  });

  test("a coordinator approves it: closed, audited, and the deputy is not alerted", async () => {
    const me = await fx.person();
    await run((tx) => updateOwnContact(me, tx, { phone: null, mailingAddress: "5 Approve Ln", mailingCheck: "kept" }));
    const [review] = (await open()).filter((r) => r.href === `/admin/users/${me.userId}`);
    await expect(run((tx) => approveAddressReview(me, tx, review.id, review.address))).rejects.toBeInstanceOf(ForbiddenError);
    await run((tx) => approveAddressReview(fx.coord, tx, review.id, review.address));
    const [row] = await get().db.select().from(addressReviews).where(eq(addressReviews.id, review.id));
    expect(row.outcome).toBe("approved");
    expect(row.decidedBy).toBe(fx.coord.userId);
    expect(await audits(me.userId)).toContain("user.address_approve");
    expect(await alerts(me.userId)).toHaveLength(0);
    await expect(run((tx) => approveAddressReview(fx.coord, tx, review.id, review.address))).rejects.toBeInstanceOf(ValidationError);
  });

  test("an approval of an address that changed since the coordinator saw it is refused, and nothing is decided", async () => {
    const me = await fx.person();
    await run((tx) => updateOwnContact(me, tx, { phone: null, mailingAddress: "8 First Try Ave", mailingCheck: "kept" }));
    const [shown] = (await open()).filter((r) => r.href === `/admin/users/${me.userId}`);
    await run((tx) => updateOwnContact(me, tx, { phone: null, mailingAddress: "8 Second Try Ave", mailingCheck: "kept" }));
    await expect(run((tx) => approveAddressReview(fx.coord, tx, shown.id, shown.address))).rejects.toThrow(/changed since the page loaded/);
    const [row] = await get().db.select().from(addressReviews).where(eq(addressReviews.id, shown.id));
    expect(row.decidedAt).toBeNull();
    expect(row.address).toBe("8 Second Try Ave");
  });

  test("a coordinator correcting the address on the person's page closes it as corrected and alerts the deputy", async () => {
    const me = await fx.person();
    await run((tx) => updateOwnContact(me, tx, { phone: null, mailingAddress: "7 Wrong St", mailingCheck: "kept" }));
    await run((tx) => updateMailingAddressFor(fx.coord, tx, me.userId, "7 Right Sample St, Miami, FL 33100"));
    expect((await open()).filter((r) => r.href === `/admin/users/${me.userId}`)).toEqual([]);
    const [row] = await get().db.select().from(addressReviews).where(eq(addressReviews.userId, me.userId));
    expect(row.outcome).toBe("corrected");
    expect(await audits(me.userId)).toContain("user.address_correct");
    const [alert] = await alerts(me.userId);
    expect(alert.body).toContain("7 Right Sample St, Miami, FL 33100");
  });

  test("a vendor location saved with no pin goes to review, one with a pin does not, and a coordinator's fix alerts the vendor", async () => {
    const kept = await run((tx) => addLocation(vendor, tx, fx.vendorId, { name: "Back lot", address: "Behind the barn", pin: null }));
    const found = await run((tx) => addLocation(vendor, tx, fx.vendorId, { name: "Front gate", address: "1 Gate Rd", pin: PIN }));
    const staffKept = await run((tx) => addLocation(fx.coord, tx, fx.vendorId, { name: "Staff lot", address: "Near the pond", pin: null }));
    const reviews = await open();
    expect(reviews.filter((r) => r.kind === "location").map((r) => r.name)).toEqual([`ar Vendor: Back lot`]);
    expect(reviews.map((r) => r.name)).not.toContain("ar Vendor: Front gate");
    expect(found.lat).toBe(PIN.lat);
    expect(staffKept.lat).toBeNull();
    await run((tx) => updateLocation(fx.coord, tx, kept.id, { address: "12 Barn Rd, Gulf Haven, FL 32400", pin: PIN }));
    expect((await open()).filter((r) => r.kind === "location")).toEqual([]);
    expect(await audits(kept.id)).toContain("vendor_location.address_correct");
    const [alert] = await alerts(vendor.userId);
    expect(alert.title).toBe("Address corrected: Back lot");
  });
});
