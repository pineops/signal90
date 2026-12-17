import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, auditLog, invoiceEvents, invoices, jobs, notifications, paymentMethods, users, vendors } from "@/db/schema";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { userRecord } from "@/domain/admin/views";
import { billAssignment, type BillInput } from "@/domain/billing/bill";
import { invoiceTimeline } from "@/domain/billing/payments";
import { RuleViolation } from "@/domain/errors";
import { invoiceHref } from "@/domain/links";
import { updateSettings } from "@/domain/settings/settings";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

/** The bill page renders against the database as the actor below (see bill-page-overlap.test.ts). */
const session = vi.hoisted(() => ({ actor: null as unknown as Actor, run: null as unknown as (fn: (tx: Tx) => Promise<unknown>) => Promise<unknown> }));
vi.mock("@/app/(app)/_personnel/session", () => ({ personnelActor: () => Promise.resolve(session.actor) }));
vi.mock("@/ui/shell/request", () => ({ withTx: (fn: (tx: Tx) => Promise<unknown>) => session.run(fn) }));
vi.mock("@/app/(app)/_personnel/actions", () => ({ billAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), redirect: vi.fn() }));

const { default: BillPage } = await import("@/app/(app)/billing/bill/[id]/page");
const { BillForm } = await import("@/app/(app)/billing/bill/[id]/BillForm");

/** The BillForm element in the page's tree. */
function findForm(node: ReactNode): ReactElement<Parameters<typeof BillForm>[0]> | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const found = findForm(n);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === BillForm) return node as ReactElement<Parameters<typeof BillForm>[0]>;
  return findForm((node.props as { children?: ReactNode }).children);
}

const GOOD_EMAIL = { provider: "smtp" as const, from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } };

describe("staff bill a detail for an active deputy", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;
  let vendor: Actor;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(mail);
    fx = await setupFixture(db, "billfor");
    admin = (await makeUser(db, "admin", "billfor-admin@example.test")).actor;
    vendor = { ...(await makeUser(db, "vendor", "billfor-vendor@example.test")).actor, vendorId: fx.vendorId };
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, fx.vendorId));
  });

  beforeEach(async () => {
    await get().db.transaction((tx) => updateSettings(admin, tx, { email: GOOD_EMAIL, billingReplyToEmail: "billing@sheriff.example", invoiceReviewMode: "immediate" }));
  });

  // The job runs 17:00 to 23:00 agency time on a 2035 date; AFTER is later.
  const AFTER = new Date("2036-01-01T00:00:00Z");

  async function worked() {
    const { db } = get();
    const person = await fx.person("Deputy Sheriff", { w9: false });
    await db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, person.userId));
    const { job, positionId } = await fx.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: person.userId, status: "signed_up" }).returning();
    return { a, job, person };
  }

  const input = (job: { startAt: Date; endAt: Date }, over: Partial<BillInput> = {}): BillInput => ({ startAt: job.startAt, endAt: job.endAt, attachW9: false, ...over });
  const bill = (actor: Actor, id: string, i: BillInput) => get().db.transaction((tx) => billAssignment(actor, tx, id, i, AFTER));
  const events = (invoiceId: string) => get().db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, invoiceId), eq(invoiceEvents.event, "billed_for")));
  const alerts = (userId: string) => get().db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, "invoice.billed_for_you")));
  const nameOf = async (userId: string) => (await get().db.select({ name: users.name }).from(users).where(eq(users.id, userId)))[0].name;

  test("coordinator bills an active deputy's worked detail", async () => {
    const { a, job, person } = await worked();
    const r = await bill(fx.coord, a.id, input(job));
    const [inv] = await get().db.select().from(invoices).where(eq(invoices.assignmentId, a.id));
    expect(inv.id).toBe(r.invoice.id);
    expect(inv.payeeUserId).toBe(person.userId);

    const [event] = await events(inv.id);
    expect(event).toMatchObject({ event: "billed_for", vendorVisible: false, actorUserId: fx.coord.userId, note: `${await nameOf(fx.coord.userId)} for ${await nameOf(person.userId)}` });
    expect(await events(inv.id)).toHaveLength(1);

    const sent = await alerts(person.userId);
    expect(sent).toHaveLength(1);
    expect(sent[0].title).toBe(`A coordinator billed #${job.number} for you`);
    expect(sent[0].link).toBe(invoiceHref(inv, "ED-"));
    // Nobody else is told this way.
    expect(await get().db.select().from(notifications).where(and(eq(notifications.type, "invoice.billed_for_you"), eq(notifications.link, invoiceHref(inv, "ED-"))))).toHaveLength(1);
  });

  test("an active deputy's Users page lists their details not billed yet, gone once billed", async () => {
    const { a, job, person } = await worked();
    const before = await get().db.transaction((tx) => userRecord(fx.coord, tx, person.userId, AFTER));
    expect(before.unbilled.map((u) => u.assignmentId)).toEqual([a.id]);
    expect(before.unpaid).toEqual([]);
    await bill(fx.coord, a.id, input(job));
    expect((await get().db.transaction((tx) => userRecord(fx.coord, tx, person.userId, AFTER))).unbilled).toEqual([]);
  });

  test("the bill page goes back to the detail's Manage tab from=job, to Payments from=payments; anything else goes to the person's Users page", async () => {
    const { a, job, person } = await worked();
    // The page reads the clock: the detail ended yesterday.
    const endAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await get().db.update(jobs).set({ startAt: new Date(endAt.getTime() - 6 * 60 * 60 * 1000), endAt, releaseAt: new Date("2000-01-01") }).where(eq(jobs.id, job.id));
    session.actor = fx.coord;
    session.run = (fn) => get().db.transaction(fn);
    const back = async (from?: string | string[]) => {
      const tree = await BillPage({ params: Promise.resolve({ id: a.id }), searchParams: Promise.resolve(from === undefined ? {} : { from }) });
      return findForm(tree)?.props.onBehalf;
    };
    expect(await back("job")).toEqual({ backHref: `/jobs/${job.number}?tab=manage`, backLabel: `Back to #${job.number}` });
    expect(await back("payments")).toEqual({ backHref: "/coordinate/payments", backLabel: "Back to payments" });
    const users = { backHref: `/admin/users/${person.userId}`, backLabel: `Back to ${await nameOf(person.userId)}` };
    for (const from of [undefined, "users", "https://evil.example/", "/jobs/1", ["job", "job"]]) expect(await back(from)).toEqual(users);
  });

  test("vendor timeline does not show billed_for", async () => {
    const { a, job, person } = await worked();
    const r = await bill(fx.coord, a.id, input(job));
    expect(r.invoice.sentAt).not.toBeNull();
    const forVendor = await get().db.transaction((tx) => invoiceTimeline(vendor, tx, r.invoice.id));
    expect(forVendor.map((e) => e.event)).toContain("sent");
    expect(forVendor.map((e) => e.event)).not.toContain("billed_for");
    // Staff and the payee see it.
    for (const who of [fx.coord, person]) {
      const rows = await get().db.transaction((tx) => invoiceTimeline(who, tx, r.invoice.id));
      expect(rows.map((e) => e.event)).toContain("billed_for");
    }
  });

  const cash = async () => (await get().db.select().from(paymentMethods).where(eq(paymentMethods.name, "Cash")))[0];
  const setMode = (invoiceReviewMode: "immediate" | "changed_hours_only" | "all") => get().db.transaction((tx) => updateSettings(admin, tx, { invoiceReviewMode }));

  test("a coordinator billing for a deputy can record paid at the detail", async () => {
    // Every invoice a deputy bills for themselves is held under this mode; a coordinator who saw the payment is the reviewer.
    await setMode("all");
    const method = await cash();
    const { a, job, person } = await worked();
    const r = await bill(fx.coord, a.id, input(job, { paidOnSpot: { methodId: method.id, reference: "receipt 7" } }));
    expect(r.invoice.status).toBe("paid");
    expect(r.invoice.deputyPaidAt).toEqual(AFTER);
    expect(r.invoice.deputyMethodId).toBe(method.id);
    expect(r.invoice.deputyReference).toBe("receipt 7");
    expect(r.invoice.sentAt).toEqual(AFTER);
    expect(r.delivery).toBe("sent_queued");
    const [asg] = await get().db.select().from(assignments).where(eq(assignments.id, a.id));
    expect(asg.status).toBe("paid");

    const sent = await alerts(person.userId);
    expect(sent).toHaveLength(1);
    expect(sent[0].title).toBe(`A coordinator billed #${job.number} for you`);
    expect(sent[0].body).toBe(`A coordinator billed #${job.number} for you and recorded that you were paid at the detail.`);

    const [event] = await events(r.invoice.id);
    expect(event).toMatchObject({
      actorUserId: fx.coord.userId,
      vendorVisible: false,
      note: `${await nameOf(fx.coord.userId)} for ${await nameOf(person.userId)}, recorded as paid at the detail`,
    });
    // The close as paid is audited as the coordinator's.
    const closed = await get().db.select().from(auditLog).where(and(eq(auditLog.entityId, r.invoice.id), eq(auditLog.action, "invoice.close")));
    expect(closed.map((e) => e.actorUserId)).toEqual([fx.coord.userId]);
  });

  test("the vendor's email for a paid-at-the-detail bill shows nothing due", async () => {
    await setMode("all");
    const method = await cash();
    const { a, job } = await worked();
    // Earlier tests leave their invoice emails queued.
    await drain();
    mail.clear();
    await bill(fx.coord, a.id, input(job, { paidOnSpot: { methodId: method.id, reference: "receipt 8" } }));
    await drain();
    const toVendor = mail.sent.filter((m) => m.to.includes("ap@vendor.example"));
    expect(toVendor).toHaveLength(1);
    expect(toVendor[0].text).toContain("Amount due: $0.00 (paid). The invoice is attached as a PDF.");
  });

  test("hours past the allowance still hold a coordinator's paid-at-the-detail bill", async () => {
    const method = await cash();
    const { a, job } = await worked();
    // Two hours past the scheduled end, beyond the agency's allowance.
    const endAt = new Date(job.endAt.getTime() + 2 * 3_600_000);
    const r = await bill(fx.coord, a.id, input(job, { endAt, changeReason: "Vendor asked me to stay", paidOnSpot: { methodId: method.id } }));
    expect(r.delivery).toBe("held_for_review");
    expect(r.invoice.status).toBe("pending_review");
    expect(r.invoice.deputyPaidAt).toEqual(AFTER);
    expect(r.invoice.deputyMethodId).toBe(method.id);
  });

  // Changed hours within the allowance are held only by the review mode, which a coordinator who saw the payment skips.
  const changedWithin = (job: { startAt: Date; endAt: Date }, over: Partial<BillInput> = {}) =>
    input(job, { endAt: new Date(job.endAt.getTime() + 30 * 60_000), changeReason: "Vendor asked me to stay", ...over });

  test("changed hours within the allowance do not hold a coordinator's paid-at-the-detail bill", async () => {
    await setMode("changed_hours_only");
    const method = await cash();
    const { a, job } = await worked();
    const r = await bill(fx.coord, a.id, changedWithin(job, { paidOnSpot: { methodId: method.id } }));
    expect(r.delivery).toBe("sent_queued");
    expect(r.invoice.status).toBe("paid");
    expect(r.invoice.deputyPaidAt).toEqual(AFTER);
  });

  test("changed hours within the allowance still hold a coordinator's bill for someone not paid at the detail", async () => {
    await setMode("changed_hours_only");
    const { a, job } = await worked();
    const r = await bill(fx.coord, a.id, changedWithin(job));
    expect(r.delivery).toBe("held_for_review");
    expect(r.invoice.status).toBe("pending_review");
    expect(r.invoice.deputyPaidAt).toBeNull();
  });

  test("an assistant coordinator billing for a deputy can record paid at the detail", async () => {
    await setMode("all");
    const assistant = (await makeUser(get().db, "assistant_coordinator", "billfor-assistant@example.test")).actor;
    const method = await cash();
    const { a, job, person } = await worked();
    const r = await bill(assistant, a.id, input(job, { paidOnSpot: { methodId: method.id } }));
    expect(r.invoice.status).toBe("paid");
    expect(r.invoice.deputyPaidAt).toEqual(AFTER);
    expect((await alerts(person.userId))[0].body).toBe(`A coordinator billed #${job.number} for you and recorded that you were paid at the detail.`);
  });

  test("a deputy cannot record paid at the detail for someone else", async () => {
    const method = await cash();
    const { a, job, person } = await worked();
    const other = await fx.person();
    const err = await bill(other, a.id, input(job, { paidOnSpot: { methodId: method.id } })).catch((e) => e);
    expect(err).toBeInstanceOf(RuleViolation);
    expect((err as RuleViolation).checks[0].check).toBe("billing.paid_on_spot_payee");
    expect(await get().db.select().from(invoices).where(eq(invoices.assignmentId, a.id))).toHaveLength(0);
    expect(await alerts(person.userId)).toHaveLength(0);
  });

  test("a coordinator billing their own detail uses the own-bill path", async () => {
    const { db } = get();
    await setMode("all");
    const method = await cash();
    await db.update(users).set({ mailingAddress: "2 Oak St, Town, TX 75001" }).where(eq(users.id, fx.coord.userId));
    const { job, positionId } = await fx.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: fx.coord.userId, status: "signed_up" }).returning();
    const r = await bill(fx.coord, a.id, input(job, { paidOnSpot: { methodId: method.id } }));
    // As a deputy's own bill: the agency's review mode holds it, and nobody is told it was billed for them.
    expect(r.delivery).toBe("held_for_review");
    expect(r.invoice.status).toBe("pending_review");
    expect(r.invoice.deputyPaidAt).toEqual(AFTER);
    expect(await events(r.invoice.id)).toHaveLength(0);
    expect(await alerts(fx.coord.userId)).toHaveLength(0);
  });

  test("deputy billing their own detail writes no billed_for event and no alert", async () => {
    const { a, job, person } = await worked();
    const r = await bill(person, a.id, input(job));
    expect(await events(r.invoice.id)).toHaveLength(0);
    expect(await alerts(person.userId)).toHaveLength(0);
  });
});
