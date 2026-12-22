import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture, HOUR } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, auditLog, invoiceEvents, invoices, jobs, paymentMethods, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { billAssignment, type BillInput } from "@/domain/billing/bill";
import { buildInvoicePdfData } from "@/domain/invoices/invoices";
import { ForbiddenError, RuleViolation, ValidationError } from "@/domain/errors";
import { updateSettings } from "@/domain/settings/settings";
import { agencyDateParts, agencyInstant } from "@/domain/time/agency-time";
import { recordW9Received } from "@/domain/w9/received";
import { uploadW9 } from "@/domain/w9/w9";
import { approveCurrentW9 } from "../w9/helpers";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

const W9_PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("w9 form body ".repeat(20))]);
const GOOD_EMAIL = { provider: "smtp" as const, from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } };

describe("billing a detail", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-bill-"));
    setEmailSender(createMemorySender());
    fx = await setupFixture(db, "bill");
    admin = (await makeUser(db, "admin", "bill-admin@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, fx.vendorId));
  });

  const setSettings = (patch: Parameters<typeof updateSettings>[2]) =>
    get().db.transaction((tx) => updateSettings(admin, tx, patch));

  beforeEach(async () => {
    await setSettings({
      email: GOOD_EMAIL,
      billingReplyToEmail: "billing@sheriff.example",
      invoiceReviewMode: "immediate",
      minimumBillableMinutes: 240,
      hourRoundingMinutes: 15,
      lateCancelPayBasis: "minimum",
      billedHoursAllowanceMinutes: 60,
    });
  });

  // The job runs 17:00 to 23:00 agency time on a 2035 date; `after` is any later instant.
  const AFTER = new Date("2036-01-01T00:00:00Z");

  async function mk(o: { status?: "signed_up" | "late_canceled"; hours?: [number, number]; address?: string | null } = {}) {
    const { db } = get();
    const person = await fx.person("Deputy Sheriff", { w9: false });
    await db.update(users).set({ mailingAddress: o.address === undefined ? "1 Main St, Town, TX 75001" : o.address }).where(eq(users.id, person.userId));
    const { job, positionId } = await fx.mkJob({ hours: o.hours });
    const [a] = await db
      .insert(assignments)
      .values({ jobId: job.id, jobPositionId: positionId, userId: person.userId, status: o.status ?? "signed_up" })
      .returning();
    return { a, job, person };
  }

  const input = (job: { startAt: Date; endAt: Date }, over: Partial<BillInput> = {}): BillInput => ({
    startAt: job.startAt,
    endAt: job.endAt,
    attachW9: false,
    ...over,
  });
  const bill = (actor: Actor, id: string, i: BillInput, now = AFTER) =>
    get().db.transaction((tx) => billAssignment(actor, tx, id, i, now));
  const invoiceCount = async (assignmentId: string) =>
    (await get().db.select().from(invoices).where(eq(invoices.assignmentId, assignmentId))).length;

  test("billing before the job ends throws", async () => {
    const { a, job, person } = await mk();
    await expect(bill(person, a.id, input(job), new Date(job.endAt.getTime() - HOUR))).rejects.toThrow(RuleViolation);
    expect(await invoiceCount(a.id)).toBe(0);
  });

  test("changed hours without a reason throws, with a reason it is held in changed_hours_only mode", async () => {
    await setSettings({ invoiceReviewMode: "changed_hours_only" });
    const { a, job, person } = await mk();
    const changed = input(job, { endAt: new Date(job.endAt.getTime() + HOUR) });
    await expect(bill(person, a.id, changed)).rejects.toThrow(ValidationError);
    const r = await bill(person, a.id, { ...changed, changeReason: "Ran long" });
    expect(r.delivery).toBe("held_for_review");
    expect(r.invoice.status).toBe("pending_review");
    expect(r.invoice.sentAt).toBeNull();
    expect(r.invoice.responsibleParty).toBe("coordinator");
    expect(r.invoice.minutes).toBe(420);
    const [row] = await get().db.select().from(assignments).where(eq(assignments.id, a.id));
    expect(row.hoursChangeReason).toBe("Ran long");
  });

  test("unchanged hours in changed_hours_only mode are sent and queued", async () => {
    await setSettings({ invoiceReviewMode: "changed_hours_only" });
    const { a, job, person } = await mk();
    const r = await bill(person, a.id, input(job));
    expect(r.delivery).toBe("sent_queued");
    expect(r.invoice.status).toBe("sent");
    expect(r.invoice.sentAt).toEqual(AFTER);
    expect(r.invoice.emailStatus).toBe("queued");
    expect(r.invoice.responsibleParty).toBe("vendor");
    expect(r.invoice.minutes).toBe(360);
    expect(r.invoice.rateCents).toBe(job.rateCents);
  });

  test("planned times are the baseline for changed hours", async () => {
    await setSettings({ invoiceReviewMode: "changed_hours_only" });
    const { a, job, person } = await mk();
    const plannedEnd = new Date(job.endAt.getTime() - HOUR);
    await get().db.update(assignments).set({ plannedStartAt: job.startAt, plannedEndAt: plannedEnd }).where(eq(assignments.id, a.id));
    await expect(bill(person, a.id, input(job))).rejects.toThrow("A reason is required");
    const r = await bill(person, a.id, input(job, { changeReason: "Worked to the job end" }));
    expect(r.delivery).toBe("held_for_review");
  });

  test("an end time in the future is refused", async () => {
    const { a, job, person } = await mk();
    const now = new Date(job.endAt.getTime() + 10 * 60_000);
    const late = input(job, { endAt: new Date(job.endAt.getTime() + 30 * 60_000), changeReason: "Ran long" });
    await expect(bill(person, a.id, late, now)).rejects.toThrow(new ValidationError("The end time cannot be in the future."));
    expect(await invoiceCount(a.id)).toBe(0);
  });

  test("times past the billed hours allowance go to review whatever the review mode, with the reason on the timeline", async () => {
    const { db } = get();
    const { a, job, person } = await mk();
    const r = await bill(person, a.id, input(job, { endAt: new Date(job.endAt.getTime() + 61 * 60_000), changeReason: "Ran long" }));
    expect(r.delivery).toBe("held_for_review");
    expect(r.invoice.status).toBe("pending_review");
    const events = await db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, r.invoice.id));
    const held = events.find((e) => e.event === "review_required");
    expect(held?.note).toBe("The billed times run more than 60 minutes past the scheduled times.");
    expect(held?.vendorVisible).toBe(false);
    // Inside the allowance the review mode decides as before.
    const ok = await mk();
    const sent = await bill(ok.person, ok.a.id, input(ok.job, { startAt: new Date(ok.job.startAt.getTime() - HOUR), changeReason: "Came early" }));
    expect(sent.delivery).toBe("sent_queued");
  });

  test("the allowance counts from the flexible times and follows the setting", async () => {
    const { db } = get();
    const { a, job, person } = await mk();
    await db.update(jobs).set({ flexLatestEndAt: new Date(job.endAt.getTime() + 2 * HOUR) }).where(eq(jobs.id, job.id));
    const r = await bill(person, a.id, input(job, { endAt: new Date(job.endAt.getTime() + 3 * HOUR), changeReason: "Stayed to the flexible end" }));
    expect(r.delivery).toBe("sent_queued");
    await setSettings({ billedHoursAllowanceMinutes: 0 });
    const other = await mk();
    const held = await bill(other.person, other.a.id, input(other.job, { endAt: new Date(other.job.endAt.getTime() + 15 * 60_000), changeReason: "Ran long" }));
    expect(held.delivery).toBe("held_for_review");
    await setSettings({ billedHoursAllowanceMinutes: 60 });
  });

  test("a bill that overlaps another detail the person billed goes to review, naming the detail", async () => {
    const { db } = get();
    const first = await mk();
    await bill(first.person, first.a.id, input(first.job));
    const { job, positionId } = await fx.mkJob();
    await db.update(jobs).set({ startAt: first.job.startAt, endAt: first.job.endAt }).where(eq(jobs.id, job.id));
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: first.person.userId, status: "signed_up" }).returning();
    const r = await bill(first.person, a.id, input(first.job));
    expect(r.delivery).toBe("held_for_review");
    const events = await db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, r.invoice.id));
    expect(events.find((e) => e.event === "review_required")?.note).toBe(`The billed times overlap detail #${first.job.number}, also billed by this person.`);
  });

  test("two overlapping bills of the same person at once: one goes out, the other sees it and goes to review", async () => {
    const { db } = get();
    const first = await mk();
    const { job, positionId } = await fx.mkJob();
    await db.update(jobs).set({ startAt: first.job.startAt, endAt: first.job.endAt }).where(eq(jobs.id, job.id));
    const [second] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: first.person.userId, status: "signed_up" }).returning();
    const results = await Promise.all([bill(first.person, first.a.id, input(first.job)), bill(first.person, second.id, input(first.job))]);
    expect(results.map((r) => r.delivery).sort((x, y) => x.localeCompare(y))).toEqual(["held_for_review", "sent_queued"]);
  });

  test("a time in the repeated fall-back hour is refused for a worked detail; a late cancellation bills its own times", async () => {
    const { a, job, person } = await mk();
    const typed = { endAt: new Date(job.endAt.getTime() - 30 * 60_000), changeReason: "Left early", ambiguousTime: { end: true } };
    const refused = bill(person, a.id, input(job, typed));
    await expect(refused).rejects.toThrow(/happen twice on the night clocks fall back/);
    expect(await invoiceCount(a.id)).toBe(0);
    const late = await mk({ status: "late_canceled" });
    const r = await bill(late.person, late.a.id, input(late.job, { ambiguousTime: { start: true, end: true } }));
    expect(r.invoice.kind).toBe("late_cancel");
  });

  test("a planned end in the repeated fall-back hour, left as prefilled, bills as planned", async () => {
    const { db } = get();
    const { a, job, person } = await mk();
    // 9:00 PM Nov 3 2035 to the second 1:30 AM Nov 4, after clocks fall back: 5.5 hours.
    const startAt = agencyInstant(2035, 11, 3, 21, 0);
    const endAt = new Date(agencyInstant(2035, 11, 4, 1, 30).getTime() + HOUR);
    await db.update(jobs).set({ startAt, endAt }).where(eq(jobs.id, job.id));
    // The page sends "2035-11-04T01:30", which reads as the first 1:30, and flags it as the repeated hour.
    const firstOneThirty = agencyInstant(2035, 11, 4, 1, 30);
    const r = await bill(person, a.id, { startAt, endAt: firstOneThirty, attachW9: false, ambiguousTime: { end: true } });
    expect(r.invoice.minutes).toBe(330);
    expect(r.delivery).toBe("sent_queued");
    const [row] = await db.select().from(assignments).where(eq(assignments.id, a.id));
    expect(row.actualEndAt).toEqual(endAt);
  });

  test("end before start throws", async () => {
    const { a, job, person } = await mk();
    await expect(bill(person, a.id, input(job, { endAt: job.startAt }))).rejects.toThrow(new ValidationError("End must be after start"));
    await expect(bill(person, a.id, input(job, { endAt: new Date(job.startAt.getTime() - HOUR) }))).rejects.toThrow("End must be after start");
  });

  test("an 8 PM to 6 AM span across midnight bills 600 minutes", async () => {
    await setSettings({ invoiceReviewMode: "all" });
    const { a, job, person } = await mk({ hours: [20, 23] });
    const start = agencyInstant(2035, 3, 1, 20, 0);
    const end = agencyInstant(2035, 3, 2, 6, 0);
    const r = await bill(person, a.id, input(job, { startAt: start, endAt: end, changeReason: "Overnight" }));
    expect(r.invoice.minutes).toBe(600);
  });

  test("the minimum applies: job, then vendor, then agency", async () => {
    const { db } = get();
    const short = (job: { startAt: Date }) => ({ startAt: job.startAt, endAt: new Date(job.startAt.getTime() + HOUR) });
    await setSettings({ invoiceReviewMode: "all" });
    const one = await mk();
    const r1 = await bill(one.person, one.a.id, input(one.job, { ...short(one.job), changeReason: "Short" }));
    expect(r1.invoice.minutes).toBe(240);
    const two = await mk();
    await db.update(jobs).set({ minimumBillableMinutes: 120 }).where(eq(jobs.id, two.job.id));
    const r2 = await bill(two.person, two.a.id, input(two.job, { ...short(two.job), changeReason: "Short" }));
    expect(r2.invoice.minutes).toBe(120);
    const three = await mk();
    await db.update(vendors).set({ minimumBillableMinutes: 180 }).where(eq(vendors.id, fx.vendorId));
    const r3 = await bill(three.person, three.a.id, input(three.job, { ...short(three.job), changeReason: "Short" }));
    expect(r3.invoice.minutes).toBe(180);
    await db.update(vendors).set({ minimumBillableMinutes: null }).where(eq(vendors.id, fx.vendorId));
  });

  test("an invoice keeps whether the minimum raised its time, so later rounding or minimum changes do not move its note", async () => {
    await setSettings({ invoiceReviewMode: "all", minimumBillableMinutes: 120, hourRoundingMinutes: 30 });
    const note = async (id: string) => {
      const d = await get().db.transaction((tx) => buildInvoicePdfData(tx, id));
      return { applied: d.minimumApplied, minimum: d.minimumMinutes };
    };
    // 2 hours 10 minutes rounds to 2.5 hours under 30-minute rounding: no minimum raised it.
    const rounded = await mk();
    const r1 = await bill(rounded.person, rounded.a.id, input(rounded.job, { endAt: new Date(rounded.job.startAt.getTime() + 130 * 60_000), changeReason: "Short" }));
    expect(r1.invoice.minutes).toBe(150);
    expect(r1.invoice.minimumAppliedMinutes).toBe(0);
    // One hour worked, raised to the 2-hour minimum.
    const raised = await mk();
    const r2 = await bill(raised.person, raised.a.id, input(raised.job, { endAt: new Date(raised.job.startAt.getTime() + HOUR), changeReason: "Short" }));
    expect(r2.invoice.minutes).toBe(120);
    expect(r2.invoice.minimumAppliedMinutes).toBe(120);
    // Today's 15-minute rounding would read the first as raised to a minimum; a new minimum would rename the second's.
    await setSettings({ hourRoundingMinutes: 15, minimumBillableMinutes: 240 });
    expect(await note(r1.invoice.id)).toMatchObject({ applied: false });
    expect(await note(r2.invoice.id)).toEqual({ applied: true, minimum: 120 });
  });

  test("attachW9 without a W-9 throws and creates no invoice; with one it is stored", async () => {
    const { a, job, person } = await mk();
    await expect(bill(person, a.id, input(job, { attachW9: true }))).rejects.toThrow(RuleViolation);
    await expect(bill(person, a.id, input(job, { attachW9: true }))).rejects.toThrow("Your W-9 must be approved before it can be attached");
    // An upload alone is not enough: it waits for review.
    await get().db.transaction((tx) => uploadW9(person, tx, W9_PDF, "w9.pdf"));
    await expect(bill(person, a.id, input(job, { attachW9: true }))).rejects.toThrow("approved");
    expect(await invoiceCount(a.id)).toBe(0);
    await approveCurrentW9(get().db, person.userId);
    const r = await bill(person, a.id, input(job, { attachW9: true, w9Confirmed: true }));
    expect(r.invoice.attachW9).toBe(true);
  });

  test("with W-9s off, asking to attach a W-9 is refused and creates no invoice", async () => {
    const { a, job, person } = await mk();
    await get().db.transaction((tx) => updateSettings(fx.coord, tx, { w9Enabled: false }));
    try {
      await expect(bill(person, a.id, input(job, { attachW9: true }))).rejects.toThrow("This agency does not use W-9s.");
      expect(await invoiceCount(a.id)).toBe(0);
    } finally {
      await get().db.transaction((tx) => updateSettings(fx.coord, tx, { w9Enabled: true }));
    }
  });

  test("kept outside Signal 90, asking to attach a W-9 is refused even with one on file, and the invoice is not created", async () => {
    const { a, job, person } = await mk();
    await get().db.transaction((tx) => updateSettings(fx.coord, tx, { w9Storage: "outside", w9Email: "w9@example.test" }));
    try {
      await get().db.transaction((tx) => recordW9Received(fx.coord, tx, person.userId, "2035-12-01", AFTER));
      await expect(bill(person, a.id, input(job, { attachW9: true }))).rejects.toThrow("This agency keeps W-9s outside Signal 90, so none is attached.");
      expect(await invoiceCount(a.id)).toBe(0);
      // Without the choice it bills as usual.
      expect((await bill(person, a.id, input(job))).invoice.attachW9).toBe(false);
    } finally {
      await get().db.transaction((tx) => updateSettings(fx.coord, tx, { w9Storage: "app", w9Email: "" }));
    }
  });

  test("back in Uploaded mode, a W-9 recorded as received cannot be attached until a new one is uploaded and approved", async () => {
    const { a, job, person } = await mk();
    await get().db.transaction((tx) => updateSettings(fx.coord, tx, { w9Storage: "outside", w9Email: "w9@example.test" }));
    try {
      // Recorded before the new upload below, so the upload is the newest approved W-9.
      await get().db.transaction((tx) => recordW9Received(fx.coord, tx, person.userId, "2026-01-02", new Date("2026-01-05T12:00:00Z")));
    } finally {
      await get().db.transaction((tx) => updateSettings(fx.coord, tx, { w9Storage: "app", w9Email: "" }));
    }
    await expect(bill(person, a.id, input(job, { attachW9: true }))).rejects.toThrow("Your W-9 on file has no copy in Signal 90. Upload a new one in Profile to attach it");
    expect(await invoiceCount(a.id)).toBe(0);
    await get().db.transaction((tx) => uploadW9(person, tx, W9_PDF, "w9.pdf"));
    await approveCurrentW9(get().db, person.userId);
    expect((await bill(person, a.id, input(job, { attachW9: true, w9Confirmed: true }))).invoice.attachW9).toBe(true);
  });

  test("a payee with no mailing address throws and creates no invoice", async () => {
    const { a, job, person } = await mk({ address: null });
    const err = await bill(person, a.id, input(job)).catch((e) => e);
    expect(err).toBeInstanceOf(RuleViolation);
    expect(err.message).toBe("Add your mailing address in Profile before billing");
    expect(await invoiceCount(a.id)).toBe(0);
  });

  test("when the agency keeps mailing addresses, a deputy with none is told to ask their coordinator", async () => {
    const { a, job, person } = await mk({ address: null });
    await get().db.transaction((tx) => updateSettings(fx.coord, tx, { staffAddressSelfEdit: false }));
    try {
      await expect(bill(person, a.id, input(job))).rejects.toThrow("Ask your coordinator to add your mailing address before billing");
      expect(await invoiceCount(a.id)).toBe(0);
    } finally {
      await get().db.transaction((tx) => updateSettings(fx.coord, tx, { staffAddressSelfEdit: true }));
    }
  });

  test("paid on spot stores the method and reference, is sent as a paid invoice and closes as paid, with nobody's turn", async () => {
    const { db } = get();
    const [method] = await db.select().from(paymentMethods).where(eq(paymentMethods.name, "Cash"));
    const { a, job, person } = await mk();
    const r = await bill(person, a.id, input(job, { paidOnSpot: { methodId: method.id, reference: "receipt 12" } }));
    expect(r.invoice.status).toBe("paid");
    expect(r.invoice.sentAt).toEqual(AFTER);
    expect(r.invoice.emailStatus).toBe("queued");
    expect(r.invoice.deputyMethodId).toBe(method.id);
    expect(r.invoice.deputyReference).toBe("receipt 12");
    expect(r.invoice.deputyPaidAt).toEqual(AFTER);
    expect(r.invoice.responsibleParty).toBeNull();
    expect(r.delivery).toBe("sent_queued");
    const [asg] = await db.select().from(assignments).where(eq(assignments.id, a.id));
    expect(asg.status).toBe("paid");
  });

  test("an admin billing for the person may record paid on the spot; it closes as paid", async () => {
    const [method] = await get().db.select().from(paymentMethods).where(eq(paymentMethods.name, "Cash"));
    const { a, job } = await mk();
    const r = await bill(admin, a.id, input(job, { paidOnSpot: { methodId: method.id } }));
    expect(r.invoice.status).toBe("paid");
    expect(r.invoice.deputyMethodId).toBe(method.id);
    expect(r.invoice.deputyPaidAt).toEqual(AFTER);
  });

  test("paid on spot follows the review decision", async () => {
    await setSettings({ invoiceReviewMode: "all" });
    const [method] = await get().db.select().from(paymentMethods).where(eq(paymentMethods.name, "Cash"));
    const { a, job, person } = await mk();
    const r = await bill(person, a.id, input(job, { paidOnSpot: { methodId: method.id } }));
    expect(r.delivery).toBe("held_for_review");
    expect(r.invoice.status).toBe("pending_review");
    expect(r.invoice.deputyMethodId).toBe(method.id);
  });

  test("an unknown or inactive payment method throws", async () => {
    const { db } = get();
    const [method] = await db.select().from(paymentMethods).where(eq(paymentMethods.name, "Other"));
    const { a, job, person } = await mk();
    await expect(bill(person, a.id, input(job, { paidOnSpot: { methodId: "nope" } }))).rejects.toThrow(ValidationError);
    await db.update(paymentMethods).set({ active: false }).where(eq(paymentMethods.id, method.id));
    await expect(bill(person, a.id, input(job, { paidOnSpot: { methodId: method.id } }))).rejects.toThrow(ValidationError);
    await db.update(paymentMethods).set({ active: true }).where(eq(paymentMethods.id, method.id));
    expect(await invoiceCount(a.id)).toBe(0);
  });

  test("the assignment becomes billed with actual times, and billing twice throws", async () => {
    const { a, job, person } = await mk();
    await bill(person, a.id, input(job));
    const [row] = await get().db.select().from(assignments).where(eq(assignments.id, a.id));
    expect(row.status).toBe("billed");
    expect(row.actualStartAt).toEqual(job.startAt);
    expect(row.actualEndAt).toEqual(job.endAt);
    expect(row.billedAt).toEqual(AFTER);
    const err = await bill(person, a.id, input(job)).catch((e) => e);
    expect(err).toBeInstanceOf(RuleViolation);
    expect(err.message).toBe("This detail is already billed");
  });

  test("late-cancel pay cannot be billed before the detail's scheduled end, named in agency time; after it, it bills at the minimum with the job's times", async () => {
    const { a, job, person } = await mk({ status: "late_canceled" });
    const d = agencyDateParts(job.endAt);
    const month = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(d.year, d.month - 1, 15)));
    // The job ends at 23:00 agency time, which is the next day in UTC.
    expect(job.endAt.getUTCDate()).not.toBe(d.day);
    for (const early of [new Date(job.startAt.getTime() - 24 * HOUR), new Date(job.endAt.getTime() - 60_000)]) {
      const err = await bill(person, a.id, input(job), early).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(RuleViolation);
      expect((err as RuleViolation).checks.map((c) => c.message)).toEqual([`You can bill late-cancel pay after ${month} ${d.day}, ${d.year} at 11:00 PM`]);
    }
    expect(await invoiceCount(a.id)).toBe(0);
    const r = await bill(person, a.id, input(job, { startAt: new Date(0), endAt: new Date(1000) }), job.endAt);
    expect(r.invoice.kind).toBe("late_cancel");
    expect(r.invoice.minutes).toBe(240);
    const [row] = await get().db.select().from(assignments).where(eq(assignments.id, a.id));
    expect(row.actualStartAt).toEqual(job.startAt);
    expect(row.actualEndAt).toEqual(job.endAt);
  });

  test("late cancel on the scheduled basis bills the job's duration", async () => {
    await setSettings({ lateCancelPayBasis: "scheduled" });
    const { a, job, person } = await mk({ status: "late_canceled" });
    const r = await bill(person, a.id, input(job));
    expect(r.invoice.minutes).toBe(360);
  });

  test("only the assignee or a coordinator or admin bills; vendors and other deputies never", async () => {
    const { db } = get();
    const { a, job, person } = await mk();
    const other = await fx.person();
    await expect(bill(other, a.id, input(job))).rejects.toThrow(ForbiddenError);
    const vendorActor = {
      ...(await makeUser(db, "vendor", "bill-vendor@example.test")).actor,
      vendorId: fx.vendorId,
    };
    await expect(bill(vendorActor, a.id, input(job))).rejects.toThrow(ForbiddenError);
    const r = await bill(fx.coord, a.id, input(job));
    expect(r.invoice.payeeUserId).toBe(person.userId);
  });

  test("only signed_up or late_canceled can be billed", async () => {
    const { a, job, person } = await mk();
    await get().db.update(assignments).set({ status: "canceled" }).where(eq(assignments.id, a.id));
    await expect(bill(person, a.id, input(job))).rejects.toThrow(RuleViolation);
  });

  test("a written-off detail and a worked detail on a canceled job are refused with their own checks", async () => {
    const { db } = get();
    const off = await mk();
    await db.update(assignments).set({ writtenOffAt: AFTER }).where(eq(assignments.id, off.a.id));
    const e1 = await bill(off.person, off.a.id, input(off.job)).catch((e) => e);
    expect(e1).toBeInstanceOf(RuleViolation);
    expect(e1.message).toBe("This detail was written off and cannot be billed");
    const gone = await mk();
    await db.update(jobs).set({ state: "canceled" }).where(eq(jobs.id, gone.job.id));
    const e2 = await bill(gone.person, gone.a.id, input(gone.job)).catch((e) => e);
    expect(e2).toBeInstanceOf(RuleViolation);
    expect(e2.message).toBe("This detail was canceled and cannot be billed");
    expect(await invoiceCount(off.a.id)).toBe(0);
    expect(await invoiceCount(gone.a.id)).toBe(0);
  });

  test("billing is audited", async () => {
    const { a, job, person } = await mk();
    const r = await bill(person, a.id, input(job));
    const rows = await get().db.select().from(auditLog).where(eq(auditLog.entityId, a.id));
    expect(rows.map((x) => x.action)).toContain("assignment.bill");
    const inv = await get().db.select().from(auditLog).where(eq(auditLog.entityId, r.invoice.id));
    expect(inv.map((x) => x.action)).toContain("invoice.create");
  });

  test("incomplete email settings roll the whole billing back and surface the settings message", async () => {
    await setSettings({ billingReplyToEmail: "" });
    const { a, job, person } = await mk();
    const err = await bill(person, a.id, input(job)).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toMatch(/reply-to/i);
    expect(await invoiceCount(a.id)).toBe(0);
    const [row] = await get().db.select().from(assignments).where(eq(assignments.id, a.id));
    expect(row.status).toBe("signed_up");
    expect(row.billedAt).toBeNull();
  });
});
