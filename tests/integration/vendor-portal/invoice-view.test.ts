import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import type { Tx } from "@/db/client";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, invoices, users, vendorUsers } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, NotFoundError } from "@/domain/errors";
import { formatInvoiceNumber } from "@/domain/links";
import { updateSettings } from "@/domain/settings/settings";
import { vendorInvoiceView } from "@/domain/vendor-portal/views";

const HOUR = 3_600_000;

/** A vendor's own sent invoice opens as a web page; anyone else's, or one not yet sent, is not found. */
describe("vendor invoice page", () => {
  const get = useTestDb();
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;
  let vendorUser: Actor;
  let person: Actor;

  const run = <T>(fn: (tx: Tx) => Promise<T>) => get().db.transaction(fn);
  const at = (h: number) => new Date(Date.now() + h * HOUR);

  beforeAll(async () => {
    const { db } = get();
    fx = await setupFixture(db, "viv");
    admin = (await makeUser(db, "admin", "viv-admin@example.test")).actor;
    const made = await makeUser(db, "vendor", "viv-vendor@example.test");
    vendorUser = { ...made.actor, vendorId: fx.vendorId };
    await db.insert(vendorUsers).values({ userId: made.row.id, vendorId: fx.vendorId });
    person = await fx.person();
    await db.update(users).set({ name: "Avery Harmon", mailingAddress: "PO Box 12\nGulf Haven, FL 32400" }).where(eq(users.id, person.userId));
    await run((tx) => updateSettings(admin, tx, { invoiceNumberPrefix: "ED-" }));
  });

  async function mk(vendorId: string, o: { sent: boolean; w9SentAt?: Date }) {
    const { db } = get();
    const { job, positionId } = await fx.mkJob({ vendor: vendorId });
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: person.userId, status: "billed" }).returning();
    const [inv] = await db
      .insert(invoices)
      .values({
        assignmentId: a.id,
        vendorId,
        payeeUserId: person.userId,
        minutes: 240,
        rateCents: 6500,
        totalCents: 26000,
        status: o.sent ? "sent" : "pending_review",
        sentAt: o.sent ? at(-40) : null,
        w9SentAt: o.w9SentAt ?? null,
      })
      .returning();
    return { inv, number: formatInvoiceNumber("ED-", inv.number) };
  }

  test("the vendor's own sent invoice opens with the invoice's details and when its W-9 went", async () => {
    const sentW9 = at(-40);
    const { number } = await mk(fx.vendorId, { sent: true, w9SentAt: sentW9 });
    const v = await run((tx) => vendorInvoiceView(vendorUser, tx, number));
    expect(v.d.number).toBe(number);
    expect(v.d.payee).toMatchObject({ name: "Avery Harmon", mailingAddress: "PO Box 12\nGulf Haven, FL 32400" });
    expect(v.d.totalCents).toBe(26000);
    expect(v.status).toBe("sent");
    expect(v.vendorPaid).toBe(false);
    expect(v.w9SentAt?.getTime()).toBe(sentW9.getTime());
  });

  test("another vendor's invoice is not found, like a missing one", async () => {
    const { number } = await mk(fx.otherVendorId, { sent: true });
    await expect(run((tx) => vendorInvoiceView(vendorUser, tx, number))).rejects.toBeInstanceOf(NotFoundError);
    await expect(run((tx) => vendorInvoiceView(vendorUser, tx, "ED-999999"))).rejects.toBeInstanceOf(NotFoundError);
  });

  test("an invoice still in review is not found", async () => {
    const { number } = await mk(fx.vendorId, { sent: false });
    await expect(run((tx) => vendorInvoiceView(vendorUser, tx, number))).rejects.toBeInstanceOf(NotFoundError);
  });

  test("a number with an earlier prefix still opens, and only vendors may ask", async () => {
    const { inv } = await mk(fx.vendorId, { sent: true });
    await run((tx) => updateSettings(admin, tx, { invoiceNumberPrefix: "INV-" }));
    try {
      const v = await run((tx) => vendorInvoiceView(vendorUser, tx, formatInvoiceNumber("ED-", inv.number)));
      expect(v.d.number).toBe(formatInvoiceNumber("INV-", inv.number));
    } finally {
      await run((tx) => updateSettings(admin, tx, { invoiceNumberPrefix: "ED-" }));
    }
    await expect(run((tx) => vendorInvoiceView(person, tx, formatInvoiceNumber("ED-", inv.number)))).rejects.toBeInstanceOf(ForbiddenError);
  });
});
