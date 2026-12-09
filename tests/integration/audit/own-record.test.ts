import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, auditLog, files, users, vendors, w9s } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { searchAudit } from "@/domain/audit/search";
import { billAssignment } from "@/domain/billing/bill";
import { overrideBillingLock } from "@/domain/billing/lock";
import { approveInvoice, editInvoice, sendBackInvoice } from "@/domain/invoices/review";
import { updateSettings } from "@/domain/settings/settings";
import { liftSuspension } from "@/domain/users/suspension";
import { reviewW9 } from "@/domain/w9/w9";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

const GOOD_EMAIL = { provider: "smtp" as const, from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } };
const AFTER = new Date("2036-01-01T00:00:00Z");

/** Owner decision 2026-11-29: a coordinator may act on their own record, and the audit entry says so. */
describe("staff acting on their own record", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-own-"));
    setEmailSender(createMemorySender());
    fx = await setupFixture(db, "own");
    admin = (await makeUser(db, "admin", "own-admin@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, fx.vendorId));
    await db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, fx.coord.userId));
    await db.transaction((tx) =>
      updateSettings(admin, tx, { email: GOOD_EMAIL, billingReplyToEmail: "billing@sheriff.example", invoiceReviewMode: "all", minimumBillableMinutes: 240, hourRoundingMinutes: 15 }),
    );
  });

  /** A held invoice whose payee is `payee`. */
  async function heldFor(payee: Actor) {
    const { db } = get();
    const { job, positionId } = await fx.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: payee.userId, status: "signed_up" }).returning();
    const r = await db.transaction((tx) => billAssignment(payee, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, AFTER));
    return r.invoice;
  }
  const after = async (entityId: string, action: string) =>
    (await get().db.select().from(auditLog).where(and(eq(auditLog.entityId, entityId), eq(auditLog.action, action))))[0]?.after as Record<string, unknown>;

  test("approving, editing and sending back one's own invoice is marked; another person's is not", async () => {
    const { db } = get();
    const own = await heldFor(fx.coord);
    await db.transaction((tx) => editInvoice(fx.coord, tx, own.id, { rateCents: 7100, reason: "Rate fix" }));
    await db.transaction((tx) => sendBackInvoice(fx.coord, tx, own.id, "Check the hours"));
    expect((await after(own.id, "invoice.edit")).ownRecord).toBe(true);
    expect((await after(own.id, "invoice.send_back")).ownRecord).toBe(true);
    const own2 = await heldFor(fx.coord);
    await db.transaction((tx) => approveInvoice(fx.coord, tx, own2.id, AFTER));
    expect((await after(own2.id, "invoice.approve")).ownRecord).toBe(true);

    const deputy = await fx.person();
    await db.update(users).set({ mailingAddress: "2 Main St, Town, TX 75001" }).where(eq(users.id, deputy.userId));
    const theirs = await heldFor(deputy);
    await db.transaction((tx) => approveInvoice(fx.coord, tx, theirs.id, AFTER));
    expect((await after(theirs.id, "invoice.approve")).ownRecord).toBeUndefined();
  });

  test("reviewing one's own W-9, overriding one's own billing lock and lifting one's own suspension are marked", async () => {
    const { db } = get();
    const [file] = await db
      .insert(files)
      .values({ storageKey: `w9/${uuidv7()}`, filename: "W-9.pdf", contentType: "application/pdf", size: 10, encrypted: true, ownerUserId: fx.coord.userId, kind: "w9" })
      .returning();
    await db.update(w9s).set({ current: false }).where(eq(w9s.userId, fx.coord.userId));
    const [w9] = await db.insert(w9s).values({ userId: fx.coord.userId, fileId: file.id, current: true, status: "pending", uploadedAt: new Date() }).returning();
    await db.transaction((tx) => reviewW9(fx.coord, tx, w9.id, { decision: "approve", signedOn: "2026-01-15" }));
    expect((await after(w9.id, "w9.approve")).ownRecord).toBe(true);

    const lock = await db.transaction((tx) => overrideBillingLock(fx.coord, tx, fx.coord.userId, { reason: "Billing in progress", until: new Date(Date.now() + 86_400_000) }));
    expect((await after(lock.id, "billing.lock_override")).ownRecord).toBe(true);

    await db.update(users).set({ suspensionReason: "Paperwork", suspendedUntil: null }).where(eq(users.id, fx.coord.userId));
    await db.transaction((tx) => liftSuspension(fx.coord, tx, fx.coord.userId));
    expect((await after(fx.coord.userId, "user.suspension_lift")).ownRecord).toBe(true);
  });

  test("the audit log filters and labels entries on one's own record", async () => {
    const { db } = get();
    const res = await db.transaction((tx) => searchAudit(admin, tx, { ownRecord: true }, 1));
    expect(res.total).toBeGreaterThanOrEqual(6);
    expect(res.rows.every((r) => r.label.endsWith(", on their own record"))).toBe(true);
    expect(new Set(res.rows.map((r) => r.action))).toEqual(
      new Set(["invoice.edit", "invoice.send_back", "invoice.approve", "w9.approve", "billing.lock_override", "user.suspension_lift"]),
    );
  });
});
