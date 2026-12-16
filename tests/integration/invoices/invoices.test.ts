import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { coordinatorCloseInvoice } from "@/domain/billing/payments";
import { assignments, auditLog, invoices, jobs, paymentMethods, users, vendorLocations, vendors } from "@/db/schema";
import { buildInvoicePdfData, createInvoice, formatInvoiceNumber, W9_ADDRESS_NOTE } from "@/domain/invoices/invoices";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { renderInvoicePdf } from "@/lib/pdf/invoice-pdf";
import { storeFile } from "@/domain/files/files";
import { createLocalStorage } from "@/lib/storage/local";
import type { Storage } from "@/lib/storage";
import { agencyInstant } from "@/domain/time/agency-time";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

describe("invoices", () => {
  const get = useTestDb();
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let storage: Storage;

  beforeAll(async () => {
    fx = await setupFixture(get().db, "inv");
    storage = createLocalStorage(await mkdtemp(join(tmpdir(), "extra-duty-inv-")));
  });

  async function mkAssignment(over: Partial<typeof assignments.$inferInsert> = {}) {
    const { db } = get();
    const person = await fx.person();
    const { job, positionId } = await fx.mkJob();
    const [a] = await db
      .insert(assignments)
      .values({ jobId: job.id, jobPositionId: positionId, userId: person.userId, status: "billed", ...over })
      .returning();
    return { a, job, person };
  }

  test("formatInvoiceNumber pads to six digits", () => {
    expect(formatInvoiceNumber("ED-", 1)).toBe("ED-000001");
    expect(formatInvoiceNumber("X", 1234567)).toBe("X1234567");
  });

  test("createInvoice derives vendor and payee, computes the total and audits", async () => {
    const { db } = get();
    const { a, job, person } = await mkAssignment();
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 360, rateCents: 7500, status: "sent" }));
    expect(inv.vendorId).toBe(job.vendorId);
    expect(inv.payeeUserId).toBe(person.userId);
    expect(inv.totalCents).toBe(45000);
    expect(inv.status).toBe("sent");
    expect(inv.revision).toBe(0);
    const rows = await db.select().from(auditLog).where(eq(auditLog.entityId, inv.id));
    expect(rows.map((r) => r.action)).toEqual(["invoice.create"]);
  });

  test("numbers are sequential and unique under concurrent creation", async () => {
    const { db } = get();
    const made = await Promise.all(Array.from({ length: 8 }, () => mkAssignment()));
    const created = await Promise.all(
      made.map(({ a }) => db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "pending_review" }))),
    );
    const nums = created.map((i) => i.number).sort((x, y) => x - y);
    expect(new Set(nums).size).toBe(8);
    expect(nums).toEqual(Array.from({ length: 8 }, (_, i) => nums[0] + i));
    for (const n of nums) expect(formatInvoiceNumber("ED-", n)).toMatch(/^ED-\d{6}$/);
  });

  test("buildInvoicePdfData loads the invoice, job, vendor, payee, settings and logo", async () => {
    const { db } = get();
    const logo = await db.transaction((tx) =>
      storeFile(fx.coord, tx, { kind: "attachment", filename: "logo.png", contentType: "image/png", body: PNG }, {}, storage),
    );
    await db.transaction((tx) =>
      updateSettings(fx.coord, tx, {
        invoiceNumberPrefix: "ED-",
        billingReplyToEmail: "billing@sheriff.example",
        agency: { name: "Test Sheriff's Office", sheriffName: "Jane Doe", address: "1 Courthouse Sq", phone: "555-555-0100", email: "a@b.test", website: "https://s.test", logoFileId: logo.id },
      }),
    );
    const { a, person } = await mkAssignment({
      actualStartAt: agencyInstant(2035, 3, 1, 17, 0),
      actualEndAt: agencyInstant(2035, 3, 1, 19, 0),
    });
    await db.update(users).set({ mailingAddress: "12 Oak Lane" }).where(eq(users.id, person.userId));
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "sent" }));
    const d = await db.transaction((tx) => buildInvoicePdfData(tx, inv.id, storage));
    expect(d.number).toBe(`ED-${String(inv.number).padStart(6, "0")}`);
    expect(d.revision).toBe(0);
    expect(d.workedMinutes).toBe(120);
    expect(d.minutes).toBe(240);
    expect(d.minimumMinutes).toBe(240);
    expect(d.rateCents).toBe(7000);
    expect(d.totalCents).toBe(28000);
    expect(d.vendor.name).toBe("inv Vendor");
    expect(d.job.title).toBe("Stadium security");
    expect(d.payee.mailingAddress).toBe("12 Oak Lane");
    expect(d.payee.email).toBe(`${(await db.select().from(users).where(eq(users.id, person.userId)))[0].email}`);
    expect(d.agency.name).toBe("Test Sheriff's Office");
    expect(d.agency.logo?.mimeType).toBe("image/png");
    expect(d.agency.logo?.bytes.equals(PNG)).toBe(true);
    expect(d.replyTo).toBe("billing@sheriff.example");
    expect(d.paid).toBeNull();
  });

  test("an issued invoice keeps its minimum applied line after the agency or vendor minimum changes", async () => {
    const { db } = get();
    // Two worked hours billed at the 4-hour agency minimum.
    const { a } = await mkAssignment({ actualStartAt: agencyInstant(2035, 3, 2, 17, 0), actualEndAt: agencyInstant(2035, 3, 2, 19, 0) });
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "sent" }));
    // A 3-hour detail billed as worked: no minimum applied.
    const { a: b } = await mkAssignment({ actualStartAt: agencyInstant(2035, 3, 3, 17, 0), actualEndAt: agencyInstant(2035, 3, 3, 20, 0) });
    const plain = await db.transaction((tx) => createInvoice(tx, { assignmentId: b.id, minutes: 300, rateCents: 7000, status: "sent" }));
    await db.update(invoices).set({ minutes: 180, totalCents: 21000 }).where(eq(invoices.id, plain.id));
    const minimum = (id: string) => db.transaction(async (tx) => (await buildInvoicePdfData(tx, id, storage)).minimumMinutes);
    expect(await minimum(inv.id)).toBe(240);
    await db.transaction((tx) => updateSettings(fx.coord, tx, { minimumBillableMinutes: 120 }));
    try {
      expect(await minimum(inv.id)).toBe(240);
      await db.update(vendors).set({ minimumBillableMinutes: 360 }).where(eq(vendors.id, fx.vendorId));
      expect(await minimum(inv.id)).toBe(240);
      // Billed above the minimum: the line stays off (the minimum is not the billed time).
      expect(await minimum(plain.id)).not.toBe(180);
    } finally {
      await db.update(vendors).set({ minimumBillableMinutes: null }).where(eq(vendors.id, fx.vendorId));
      await db.transaction((tx) => updateSettings(fx.coord, tx, { minimumBillableMinutes: 240 }));
    }
  });

  test("an invoice billed before the minimum was kept shows the note only when rounding alone cannot explain its time", async () => {
    const { db } = get();
    const note = (id: string) => db.transaction(async (tx) => (await buildInvoicePdfData(tx, id, storage)).minimumApplied);
    // 61 minutes billed as 2 hours, which 60-minute rounding gives with no minimum; the agency now rounds to 15.
    const { a } = await mkAssignment({ actualStartAt: agencyInstant(2035, 3, 4, 17, 0), actualEndAt: agencyInstant(2035, 3, 4, 18, 1) });
    const rounded = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 300, rateCents: 7000, status: "sent" }));
    await db.update(invoices).set({ minutes: 120, totalCents: 14000 }).where(eq(invoices.id, rounded.id));
    // One hour billed as 4: more than any rounding step adds, so a minimum raised it.
    const { a: b } = await mkAssignment({ actualStartAt: agencyInstant(2035, 3, 5, 17, 0), actualEndAt: agencyInstant(2035, 3, 5, 18, 0) });
    const raised = await db.transaction((tx) => createInvoice(tx, { assignmentId: b.id, minutes: 240, rateCents: 7000, status: "sent" }));
    const before = await db.transaction((tx) => getSettings(tx));
    await db.transaction((tx) => updateSettings(fx.coord, tx, { hourRoundingMinutes: 15, minimumBillableMinutes: 120 }));
    try {
      expect((await db.select().from(invoices).where(eq(invoices.id, rounded.id)))[0].minimumAppliedMinutes).toBeNull();
      expect(await note(rounded.id)).toBe(false);
      expect(await note(raised.id)).toBe(true);
    } finally {
      await db.transaction((tx) => updateSettings(fx.coord, tx, { hourRoundingMinutes: before.hourRoundingMinutes, minimumBillableMinutes: before.minimumBillableMinutes }));
    }
  });

  test("buildInvoicePdfData reports payment details once paid", async () => {
    const { db } = get();
    const { a } = await mkAssignment();
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "paid" }));
    const [m] = await db.insert(paymentMethods).values({ name: "Check" }).returning();
    const at = new Date("2035-03-10T15:00:00Z");
    await db.update(invoices).set({ vendorPaidAt: at, vendorPaidMethodId: m.id, vendorPaidReference: "CHK-1" }).where(eq(invoices.id, inv.id));
    const d = await db.transaction((tx) => buildInvoicePdfData(tx, inv.id, storage));
    expect(d.paid).toEqual({ method: "Check", reference: "CHK-1", paidAt: at });
  });

  test("an invoice a coordinator closes as paid builds a paid block dated at the close", async () => {
    const { db } = get();
    const { a } = await mkAssignment();
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "sent" }));
    const closedAt = new Date("2035-04-02T16:30:00Z");
    await db.transaction((tx) => coordinatorCloseInvoice(fx.coord, tx, inv.id, { outcome: "paid", reason: "Paid at the office" }, closedAt));
    const d = await db.transaction((tx) => buildInvoicePdfData(tx, inv.id, storage));
    expect(d.paid).toEqual({ method: "", reference: "", paidAt: closedAt });
  });

  test("a written-off invoice builds no paid block", async () => {
    const { db } = get();
    const { a } = await mkAssignment();
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "sent" }));
    await db.transaction((tx) => coordinatorCloseInvoice(fx.coord, tx, inv.id, { outcome: "written_off", reason: "Vendor closed" }, new Date("2035-04-02T16:30:00Z")));
    const d = await db.transaction((tx) => buildInvoicePdfData(tx, inv.id, storage));
    expect(d.paid).toBeNull();
  });

  test("a deputy-paid invoice keeps its method and reference", async () => {
    const { db } = get();
    const { a } = await mkAssignment();
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "paid" }));
    const [m] = await db.insert(paymentMethods).values({ name: "Money order" }).returning();
    const at = new Date("2035-03-11T15:00:00Z");
    await db.update(invoices).set({ deputyPaidAt: at, deputyMethodId: m.id, deputyReference: "cash 7" }).where(eq(invoices.id, inv.id));
    const d = await db.transaction((tx) => buildInvoicePdfData(tx, inv.id, storage));
    expect(d.paid).toEqual({ method: "Money order", reference: "cash 7", paidAt: at });
  });

  test("the W-9 address note shows only when the agency turns it on and W-9s are in use (owner, 2026-12-07)", async () => {
    const { db } = get();
    const { a } = await mkAssignment();
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "pending_review" }));
    const note = () => db.transaction(async (tx) => (await buildInvoicePdfData(tx, inv.id, storage)).w9AddressNote);
    expect(await note()).toBe(false);
    await db.transaction((tx) => updateSettings(fx.coord, tx, { invoiceW9AddressNote: true }));
    try {
      expect(await note()).toBe(true);
      await db.transaction((tx) => updateSettings(fx.coord, tx, { w9Enabled: false }));
      expect(await note()).toBe(false);
    } finally {
      await db.transaction((tx) => updateSettings(fx.coord, tx, { invoiceW9AddressNote: false, w9Enabled: true }));
    }
    expect(W9_ADDRESS_NOTE).toBe("The mailing address shown may differ from the address on the payee's Form W-9. Please refer to the W-9 on file for the payee's address of record.");
  });

  // Owner decisions 2026-11-27 and 2026-12-03: the invoice is unchanged for a confidential detail; the vendor paying
  // for it is never told it is marked confidential.
  test("a confidential detail's invoice names it and its location like any other", async () => {
    const { db } = get();
    const { a, job } = await mkAssignment();
    const [loc] = await db.insert(vendorLocations).values({ vendorId: job.vendorId, name: "Grand Hotel", address: "5 Main St" }).returning();
    await db.update(jobs).set({ confidential: true, locationId: loc.id }).where(eq(jobs.id, job.id));
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "sent" }));
    const d = await db.transaction((tx) => buildInvoicePdfData(tx, inv.id, storage));
    expect(d.job).toMatchObject({ title: "Stadium security", location: "Grand Hotel, 5 Main St" });
    expect(JSON.stringify(d)).not.toContain("onfidential");
  });

  test("a logo file that is not a PNG or JPEG is ignored and the invoice still renders", async () => {
    const { db } = get();
    const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("not a logo ".repeat(10))]);
    const file = await db.transaction((tx) =>
      storeFile(fx.coord, tx, { kind: "attachment", filename: "logo.pdf", contentType: "application/pdf", body: pdf }, {}, storage),
    );
    await db.transaction((tx) =>
      updateSettings(fx.coord, tx, {
        agency: { name: "Test Sheriff's Office", sheriffName: "", address: "", phone: "", email: "a@b.test", website: "", logoFileId: file.id },
        billingReplyToEmail: "",
      }),
    );
    const { a } = await mkAssignment();
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "sent" }));
    const d = await db.transaction((tx) => buildInvoicePdfData(tx, inv.id, storage));
    expect(d.agency.logo).toBeNull();
    expect(d.replyTo).toBe("a@b.test");
    const out = await renderInvoicePdf(d);
    expect(out.includes(Buffer.from("/Subtype /Image"))).toBe(false);
  });
});
