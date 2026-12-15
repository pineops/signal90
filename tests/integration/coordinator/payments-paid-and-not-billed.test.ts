import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, invoices, jobPositions, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { billAssignment } from "@/domain/billing/bill";
import { matchesNotBilledRow, parsePaymentFilters } from "@/domain/coordinator/payment-filters";
import { notBilledCard, notBilledYet, paidInvoices } from "@/domain/coordinator/payments-lists";
import { ForbiddenError } from "@/domain/errors";
import { formatInvoiceNumber } from "@/domain/links";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

/**
 * Release 0.22.0, sections 11 and 12: Payments lists paid (and written-off) invoices for court and audit, searchable
 * by number, person, vendor and date; and it shows the worked details not billed yet, with an estimate that follows
 * the billing rules, and Bill for them on every row but the viewer's own.
 */
// The fixture's details run 17:00 to 23:00 agency time on 2035 dates; AFTER is later.
const AFTER = new Date("2036-01-01T00:00:00Z");

describe("Payments: paid invoices and work not billed yet", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;
  let vendorActor: Actor;
  let prefix: string;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    fx = await setupFixture(db, "pnb");
    admin = (await makeUser(db, "admin", "pnb-admin@example.test")).actor;
    vendorActor = { ...(await makeUser(db, "vendor", "pnb-vendor@example.test")).actor, vendorId: fx.vendorId };
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, fx.vendorId));
    await db.transaction((tx) =>
      updateSettings(admin, tx, { email: { provider: "smtp", from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } }, billingReplyToEmail: "billing@sheriff.example", invoiceReviewMode: "immediate" }),
    );
    prefix = (await db.transaction((tx) => getSettings(tx))).invoiceNumberPrefix;
  });

  async function named(name: string) {
    const p = await fx.person("Deputy Sheriff", { w9: false });
    await get().db.update(users).set({ name, mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, p.userId));
    return p;
  }

  /** An invoice written straight to the database for a worked detail, in the given status. */
  async function invoiced(p: Actor, status: "paid" | "written_off" | "sent", o: { vendor?: string; sentAt?: Date } = {}) {
    const { db } = get();
    const { job, positionId } = await fx.mkJob({ vendor: o.vendor });
    const [a] = await db
      .insert(assignments)
      .values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: status === "paid" ? "paid" : "billed", plannedStartAt: job.startAt, plannedEndAt: job.endAt, actualStartAt: job.startAt, actualEndAt: job.endAt })
      .returning();
    const sentAt = o.sentAt ?? job.endAt;
    const paid = status === "paid" ? { vendorPaidAt: sentAt, deputyPaidAt: sentAt } : {};
    const [inv] = await db
      .insert(invoices)
      .values({ assignmentId: a.id, vendorId: o.vendor ?? fx.vendorId, payeeUserId: p.userId, minutes: 360, rateCents: 7000, totalCents: 42000, status, sentAt, emailStatus: "sent", ...paid })
      .returning();
    return { inv, number: formatInvoiceNumber(prefix, inv.number) };
  }

  const paid = (actor: Actor, sp: Record<string, string | string[]>, pageSize?: number) =>
    get().db.transaction((tx) => paidInvoices(actor, tx, parsePaymentFilters({ view: "paid", ...sp }), pageSize === undefined ? undefined : { pageSize }));

  describe("the Paid view", () => {
    let avery: Actor;
    let found: Awaited<ReturnType<typeof invoiced>>;
    let unpaid: Awaited<ReturnType<typeof invoiced>>;
    let writtenOff: Awaited<ReturnType<typeof invoiced>>;
    let other: Awaited<ReturnType<typeof invoiced>>;

    beforeAll(async () => {
      avery = await named("Avery Paidwell");
      found = await invoiced(avery, "paid", { sentAt: agencyInstant(2035, 3, 10, 9, 0) });
      unpaid = await invoiced(await named("Blair Unpaid"), "sent", { sentAt: agencyInstant(2035, 3, 10, 9, 0) });
      writtenOff = await invoiced(await named("Corey Writeoff"), "written_off", { sentAt: agencyInstant(2035, 3, 11, 9, 0) });
      other = await invoiced(await named("Dana Othervendor"), "paid", { vendor: fx.otherVendorId, sentAt: agencyInstant(2035, 4, 20, 9, 0) });
    });

    const ids = (r: Awaited<ReturnType<typeof paid>>) => r.rows.map((x) => x.invoiceId);

    test("lists paid and written-off invoices, newest number first, and never an unpaid one", async () => {
      const r = await paid(fx.coord, {});
      expect(ids(r)).toEqual([other.inv.id, writtenOff.inv.id, found.inv.id]);
      expect(r.total).toBe(3);
      expect(r.rows.find((x) => x.invoiceId === writtenOff.inv.id)?.status).toBe("written_off");
      const row = r.rows.find((x) => x.invoiceId === found.inv.id)!;
      expect(row).toMatchObject({ number: found.number, payeeName: "Avery Paidwell", payeeUserId: avery.userId, vendorId: fx.vendorId, status: "paid", totalCents: 42000 });
      expect(ids(r)).not.toContain(unpaid.inv.id);
      // Searching for the unpaid one by its number finds nothing here.
      expect(ids(await paid(fx.coord, { number: unpaid.number }))).toEqual([]);
    });

    test("finds a paid invoice by number, written out or bare, and not by another number", async () => {
      expect(ids(await paid(fx.coord, { number: found.number }))).toEqual([found.inv.id]);
      expect(ids(await paid(fx.coord, { number: found.number.toLowerCase() }))).toEqual([found.inv.id]);
      expect(ids(await paid(fx.coord, { number: String(found.inv.number) }))).toEqual([found.inv.id]);
      expect(ids(await paid(fx.coord, { number: "999999" }))).toEqual([]);
      expect(ids(await paid(fx.coord, { number: "no such invoice" }))).toEqual([]);
    });

    test("finds a paid invoice by person, vendor and invoice date, and not by a non-match", async () => {
      expect(ids(await paid(fx.coord, { deputy: avery.userId }))).toEqual([found.inv.id]);
      expect(ids(await paid(fx.coord, { deputy: fx.coord.userId }))).toEqual([]);
      expect(ids(await paid(fx.coord, { vendor: fx.otherVendorId }))).toEqual([other.inv.id]);
      expect(ids(await paid(fx.coord, { vendor: fx.vendorId, deputy: avery.userId }))).toEqual([found.inv.id]);
      expect(ids(await paid(fx.coord, { vendor: fx.otherVendorId, deputy: avery.userId }))).toEqual([]);
      expect(ids(await paid(fx.coord, { from: "2035-03-10", to: "2035-03-10" }))).toEqual([found.inv.id]);
      expect(ids(await paid(fx.coord, { from: "2035-03-11" }))).toEqual([other.inv.id, writtenOff.inv.id]);
      expect(ids(await paid(fx.coord, { to: "2035-03-09" }))).toEqual([]);
    });

    test("pages through the results and offers the people and vendors that have closed invoices", async () => {
      const first = await paid(fx.coord, {}, 2);
      expect(first).toMatchObject({ total: 3, page: 1, pages: 2 });
      expect(ids(first)).toEqual([other.inv.id, writtenOff.inv.id]);
      const second = await paid(fx.coord, { page: "2" }, 2);
      expect(ids(second)).toEqual([found.inv.id]);
      // A page past the end shows the last one.
      expect(ids(await paid(fx.coord, { page: "9" }, 2))).toEqual([found.inv.id]);
      expect(first.deputies.map((d) => d.name)).toEqual(["Avery Paidwell", "Corey Writeoff", "Dana Othervendor"]);
      expect(first.vendors.map((v) => v.id).sort((a, b) => a.localeCompare(b))).toEqual([fx.vendorId, fx.otherVendorId].sort((a, b) => a.localeCompare(b)));
    });

    test("an assistant coordinator may list them; a deputy or a vendor may not", async () => {
      const assistant = (await makeUser(get().db, "assistant_coordinator", "pnb-assistant@example.test")).actor;
      expect((await paid(assistant, {})).total).toBe(3);
      await expect(paid(avery, {})).rejects.toBeInstanceOf(ForbiddenError);
      await expect(paid(vendorActor, {})).rejects.toBeInstanceOf(ForbiddenError);
    });

    test("a number printed under an earlier prefix still finds the invoice after the prefix changes", async () => {
      const setPrefix = (invoiceNumberPrefix: string) => get().db.transaction((tx) => updateSettings(admin, tx, { invoiceNumberPrefix }));
      try {
        // A prefix only the earlier-prefix rule can read back: not letters, so not the general "AB-123" form.
        await setPrefix("2035/");
        const printed = formatInvoiceNumber("2035/", found.inv.number);
        expect(ids(await paid(fx.coord, { number: printed }))).toEqual([found.inv.id]);
        await setPrefix("PN-");
        expect(ids(await paid(fx.coord, { number: printed }))).toEqual([found.inv.id]);
        expect(ids(await paid(fx.coord, { number: found.number }))).toEqual([found.inv.id]);
        expect(ids(await paid(fx.coord, { number: formatInvoiceNumber("PN-", found.inv.number) }))).toEqual([found.inv.id]);
        expect(ids(await paid(fx.coord, { number: String(found.inv.number) }))).toEqual([found.inv.id]);
        // Text that names no invoice still finds nothing, a stray "%" included.
        for (const text of ["no such invoice", "50%"]) expect(ids(await paid(fx.coord, { number: text }))).toEqual([]);
      } finally {
        await setPrefix(prefix);
      }
    });
  });

  describe("Not billed yet", () => {
    const list = (actor: Actor) => get().db.transaction((tx) => notBilledYet(actor, tx, AFTER));

    async function worked(p: Actor, o: { vendor?: string; hours?: [number, number]; status?: "signed_up" | "late_canceled"; differential?: number } = {}) {
      const { db } = get();
      const { job, positionId } = await fx.mkJob({ vendor: o.vendor, hours: o.hours });
      if (o.differential) await db.update(jobPositions).set({ rateDifferentialCents: o.differential }).where(eq(jobPositions.id, positionId));
      const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: o.status ?? "signed_up", plannedStartAt: job.startAt, plannedEndAt: job.endAt }).returning();
      return { a, job };
    }

    let differential: Awaited<ReturnType<typeof worked>>;
    let minimum: Awaited<ReturnType<typeof worked>>;
    let lateCancel: Awaited<ReturnType<typeof worked>>;
    let own: Awaited<ReturnType<typeof worked>>;
    let evan: Actor;

    beforeAll(async () => {
      const { db } = get();
      // The other vendor's minimum (5 hours) beats the agency's (4 hours, the default).
      await db.update(vendors).set({ minimumBillableMinutes: 300 }).where(eq(vendors.id, fx.otherVendorId));
      evan = await named("Evan Differential");
      // Six hours at $70 plus a $5 position differential: $450.
      differential = await worked(evan, { differential: 500 });
      // Two hours under the vendor's five-hour minimum at $70: $350.
      minimum = await worked(await named("Fran Minimum"), { vendor: fx.otherVendorId, hours: [17, 19] });
      // A late cancellation pays the agency minimum (4 hours) at $70: $280, not the six scheduled hours.
      lateCancel = await worked(await named("Gale Latecancel"), { status: "late_canceled" });
      // The coordinator's own worked detail: listed, never with Bill for them.
      own = await worked(fx.coord);
      // Not in the list: a detail staff wrote off.
      const gone = await worked(await named("Harper Writtenoff"));
      await db.update(assignments).set({ writtenOffAt: AFTER, writtenOffBy: admin.userId, writeOffReason: "Left the agency" }).where(eq(assignments.id, gone.a.id));
    });

    test("lists each worked detail not billed with its estimate under the billing rules, and the card adds them up", async () => {
      const rows = await list(fx.coord);
      const by = new Map(rows.map((r) => [r.assignmentId, r]));
      expect(by.get(differential.a.id)).toMatchObject({ name: "Evan Differential", vendorId: fx.vendorId, jobNumber: differential.job.number, estimateCents: 45000, lateCancel: false });
      expect(by.get(minimum.a.id)).toMatchObject({ name: "Fran Minimum", vendorId: fx.otherVendorId, estimateCents: 35000 });
      expect(by.get(lateCancel.a.id)).toMatchObject({ name: "Gale Latecancel", estimateCents: 28000, lateCancel: true });
      expect(by.get(own.a.id)).toMatchObject({ estimateCents: 42000 });
      // Only the Paid view's invoices and these four are in the database: nothing billed is listed.
      expect(rows.map((r) => r.assignmentId).sort((a, b) => a.localeCompare(b))).toEqual([differential.a.id, minimum.a.id, lateCancel.a.id, own.a.id].sort((a, b) => a.localeCompare(b)));
      const card = notBilledCard(rows);
      expect(card).toEqual({ count: rows.length, cents: rows.reduce((s, r) => s + r.estimateCents, 0) });
      expect(card).toEqual({ count: 4, cents: 45000 + 35000 + 28000 + 42000 });
    });

    test("the viewer's own row has no Bill for them; everyone else's has", async () => {
      const rows = await list(fx.coord);
      expect(rows.find((r) => r.assignmentId === own.a.id)?.canBill).toBe(false);
      for (const r of rows.filter((x) => x.assignmentId !== own.a.id)) expect(r.canBill).toBe(true);
      // Another coordinator may bill the first coordinator's.
      expect((await list(admin)).every((r) => r.canBill)).toBe(true);
    });

    test("the vendor, person and date filters narrow it; an invoice status, days waiting or sent hides it", async () => {
      const rows = await list(fx.coord);
      const kept = (sp: Record<string, string>) => rows.filter((r) => matchesNotBilledRow({ vendorId: r.vendorId, payeeUserId: r.userId, issuedAt: r.startAt, totalCents: r.estimateCents }, parsePaymentFilters(sp))).map((r) => r.assignmentId);
      expect(kept({})).toHaveLength(4);
      expect(kept({ vendor: fx.otherVendorId })).toEqual([minimum.a.id]);
      expect(kept({ deputy: evan.userId })).toEqual([differential.a.id]);
      expect(kept({ from: "2036-01-01" })).toEqual([]);
      expect(kept({ to: "2034-12-31" })).toEqual([]);
      expect(kept({ status: "vendor" })).toEqual([]);
      expect(kept({ days: "0-7" })).toEqual([]);
      expect(kept({ sent: "unsent" })).toEqual([]);
    });

    test("a billed detail leaves the list and the card", async () => {
      const before = notBilledCard(await list(fx.coord));
      await get().db.transaction((tx) => billAssignment(fx.coord, tx, differential.a.id, { startAt: differential.job.startAt, endAt: differential.job.endAt, attachW9: false }, AFTER));
      const rows = await list(fx.coord);
      expect(rows.map((r) => r.assignmentId)).not.toContain(differential.a.id);
      expect(notBilledCard(rows)).toEqual({ count: before.count - 1, cents: before.cents - 45000 });
    });

    test("a deputy or a vendor cannot see it", async () => {
      await expect(list(evan)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(list(vendorActor)).rejects.toBeInstanceOf(ForbiddenError);
    });
  });
});
