/**
 * Data for the coordinator screens suite, written straight to the e2e database before the app starts. Times are
 * relative to now and set in agency time. Nothing here touches the personnel suite's rows.
 */
import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import {
  assignments,
  auditLog,
  deputyNotes,
  invoiceEvents,
  invoices,
  jobPositions,
  paymentMethods,
  jobs,
  jobTypes,
  opsPlans,
  paymentIssues,
  positionTypes,
  qualificationRequests,
  qualifications,
  ranks,
  users,
  vendorHolds,
  vendorLocations,
  vendors,
} from "@/db/schema";
import { updateSettings } from "@/domain/settings/settings";
import { agencyDateParts, agencyInstant } from "@/domain/time/agency-time";
import { drawableW9, seedApprovedW9 } from "./w9-seed";

export const COORD = {
  vendor: "Bayside County School Board",
  location: "Pine Harbor High School",
  address: "12615 US-1, Pine Harbor, FL 32401",
  heldVendor: "Lantern Events LLC",
  request: "Basketball, Pine Harbor High",
  lockedJob: "Lantern lot shift",
  approveInvoiceJob: "Church traffic, Sunday",
  /** Held for review; its vendor (the e2e vendor login's) is set to not get approved invoices by email. */
  unsentInvoiceJob: "Lakeview gate, approve without sending",
  unsentVendor: "Lakeview Community",
  sendBackInvoiceJob: "Parade route corner",
  issueJob: "Harborfront Arts July 4",
  opsJob: "Mardi Gras parade",
  unfilledJob: "Gym doors, early game",
  note: "Use the north gate after 6 PM; the south gate code changes weekly.",
  signed: { email: "riley@e2e.test", name: "Riley Signed" },
  batchVendor: "Seabreeze Market",
  batchJob: "Seabreeze lot, Saturday",
  waitingJob: "Seabreeze lot, Sunday",
  waitingDeputy: "Casey Waiting",
  /**
   * A Lakeview Community detail with two deputies on it, starting inside the late cancellation window: canceled
   * for the vendor (both are owed late-cancel pay) and reactivated by the coordinator suite.
   */
  backOnJob: "Homecoming lot, back on",
  backOnDeputies: [
    { email: "taylor.backon@e2e.test", name: "Taylor Brooks" },
    { email: "sam.backon@e2e.test", name: "Sam Okafor" },
  ],
  /** A coming detail whose one deputy has a W-9 a PDF reader can draw, for a quote with W-9s (none of the seeded W-9s can be drawn). */
  quoteJob: "Stadium lot, quote with W-9",
  quoteDeputy: { email: "jordan.quote@e2e.test", name: "Jordan Quote" },
  /** An active deputy with two details worked yesterday and not billed: staff bill one from Users, one from Manage. */
  billForDeputy: { email: "morgan.billfor@e2e.test", name: "Morgan Billfor" },
  billForUsersJob: "Boardwalk patrol, bill for them",
  billForManageJob: "Pier lot, bill for them",
  /** A vendor sent weekly with two invoices queued: one unpaid, one paid on the spot. Taken out of the send, edited and sent back from Send invoices. */
  queueVendor: "Driftwood Pier Shops",
  queueDeputy: { email: "pat.queue@e2e.test", name: "Pat Lee" },
  queuedJob: "Driftwood pier, take out",
  paidQueuedJob: "Driftwood pier, paid on the spot",
  /** Sent last month and paid since, by the vendor and confirmed by the deputy: found in the Payments Paid view. */
  paidJob: "Driftwood pier, paid last month",
  /**
   * I didn't work it: a deputy signed up on a detail that ended 2 hours ago (inside the billing grace, so no lock) and
   * on one that started an hour ago. Owned by not-worked.spec.ts.
   */
  notWorkedDeputy: { email: "rowan.notworked@e2e.test", name: "Rowan Notworked" },
  notWorkedEndedJob: "Boat ramp watch, not worked",
  notWorkedLiveJob: "Library lot watch, not worked",
  /** A self-reported no-show on a detail that ended yesterday, for Undo no-show. */
  undoNoShowDeputy: { email: "skyler.undo@e2e.test", name: "Skyler Undo" },
  undoNoShowJob: "Marina lot watch, no-show",
  undoNoShowReason: "Sick, called the office",
  /** A one-spot detail that ended yesterday with a coordinator's no-show on it, and the person who covered it, not on it yet. */
  coveredJob: "Pier lot watch, covered",
  coveredNoShow: { email: "jesse.absent@e2e.test", name: "Jesse Absent" },
  coveredBy: { email: "remy.cover@e2e.test", name: "Remy Cover" },
  /** A no-show on a detail that ended yesterday, by a deputy suspended since: undoing it needs an override (0.26.0). */
  ruleNoShowJob: "Dock lot watch, suspended",
  ruleNoShow: { email: "casey.halt@e2e.test", name: "Casey Halt" },
} as const;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** When the payment issue started waiting on the coordinator: 10 days and an hour ago, so it reads "Day 10" at any hour. */
export const issueWaitingSince = (now: Date = new Date()) => new Date(now.getTime() - 10 * DAY - HOUR);

function at(days: number, hour: number, minute = 0): Date {
  const p = agencyDateParts(new Date());
  return agencyInstant(p.year, p.month, p.day + days, hour, minute);
}

export async function seedCoordinator(db: Db): Promise<void> {
  const [rank] = await db.select().from(ranks).where(eq(ranks.name, "Deputy Sheriff"));
  const [type] = await db.select().from(jobTypes).limit(1);
  const pos = Object.fromEntries((await db.select().from(positionTypes)).map((p) => [p.name, p.id]));
  const [coordinator] = await db.select().from(users).where(eq(users.email, "coordinator@e2e.test"));
  const [riley] = await db
    .insert(users)
    .values({ ...COORD.signed, emailVerified: true, role: "personnel", rankId: rank.id, mailingAddress: "PO Box 9, Pine Harbor, FL 32401" })
    .returning();

  const [school] = await db.insert(vendors).values({ name: COORD.vendor, billingEmails: ["athletics@school.example"], defaultRateCents: 6500, contactName: "Athletics office" }).returning();
  const [gym] = await db
    .insert(vendorLocations)
    .values({ vendorId: school.id, name: COORD.location, address: COORD.address, lat: 29.4986, lng: -82.1364 })
    .returning();
  const [lantern] = await db
    .insert(vendors)
    .values({ name: COORD.heldVendor, billingEmails: ["ap@lantern.example"], defaultRateCents: 7000, paymentHold: true, paymentHoldReason: "Two invoices unpaid past 30 days" })
    .returning();
  await db.insert(vendorHolds).values({ vendorId: lantern.id, placedBy: coordinator.id, placedAt: new Date(Date.now() - 21 * HOUR), reason: "Two invoices unpaid past 30 days" });

  const job = async (values: Omit<typeof jobs.$inferInsert, "typeId">, count = 1) => {
    const [j] = await db.insert(jobs).values({ state: "scheduled", releaseAt: new Date(Date.now() - 48 * HOUR), typeId: type.id, ...values }).returning();
    const [p] = await db.insert(jobPositions).values({ jobId: j.id, positionTypeId: pos["Deputy Sheriff"], count }).returning();
    return { job: j, positionId: p.id };
  };

  // A vendor request waiting for a coordinator.
  await job({ vendorId: school.id, locationId: gym.id, title: COORD.request, startAt: at(11, 17, 30), endAt: at(11, 21, 30), rateCents: 6500, state: "requested", releaseAt: null });

  // A locked detail that has started: the vendor went on hold before it began.
  const locked = await job({ vendorId: lantern.id, title: COORD.lockedJob, startAt: new Date(Date.now() - HOUR), endAt: new Date(Date.now() + 3 * HOUR), rateCents: 7000 });
  await db.insert(assignments).values({ jobId: locked.job.id, jobPositionId: locked.positionId, userId: riley.id, status: "signed_up", plannedStartAt: locked.job.startAt, plannedEndAt: locked.job.endAt });

  // Two invoices held for review.
  const held = async (title: string, days: number, reason: string) => {
    const j = await job({ vendorId: school.id, locationId: gym.id, title, startAt: at(days, 6), endAt: at(days, 12, 40), rateCents: 7500 });
    const [a] = await db
      .insert(assignments)
      .values({ jobId: j.job.id, jobPositionId: j.positionId, userId: riley.id, status: "billed", billedAt: at(days, 13), plannedStartAt: at(days, 6), plannedEndAt: at(days, 12), actualStartAt: at(days, 6), actualEndAt: at(days, 12, 40), hoursChangeReason: reason })
      .returning();
    await db
      .insert(invoices)
      .values({ assignmentId: a.id, vendorId: school.id, payeeUserId: riley.id, minutes: 405, rateCents: 7500, totalCents: 50625, status: "pending_review", emailStatus: "not_queued", responsibleParty: "coordinator", responsibleSince: at(days, 13) });
  };
  await held(COORD.approveInvoiceJob, -3, "Vendor asked me to stay");
  await held(COORD.sendBackInvoiceJob, -2, "Crowd stayed late");
  {
    const [lakeview] = await db.update(vendors).set({ emailApprovedInvoices: false, billingEmails: ["office@lakeview.example"] }).where(eq(vendors.name, COORD.unsentVendor)).returning();
    const j = await job({ vendorId: lakeview.id, title: COORD.unsentInvoiceJob, startAt: at(-4, 6), endAt: at(-4, 10), rateCents: 7000 });
    const [a] = await db
      .insert(assignments)
      .values({ jobId: j.job.id, jobPositionId: j.positionId, userId: riley.id, status: "billed", billedAt: at(-4, 11), plannedStartAt: at(-4, 6), plannedEndAt: at(-4, 10), actualStartAt: at(-4, 6), actualEndAt: at(-4, 10) })
      .returning();
    await db
      .insert(invoices)
      .values({ assignmentId: a.id, vendorId: lakeview.id, payeeUserId: riley.id, minutes: 240, rateCents: 7000, totalCents: 28000, status: "pending_review", emailStatus: "not_queued", responsibleParty: "coordinator", responsibleSince: at(-4, 11) });
  }

  // A vendor sent weekly: one invoice ready to send (due) and one held until a second deputy bills.
  const [seabreeze] = await db.insert(vendors).values({ name: COORD.batchVendor, billingEmails: ["ap@seabreeze.example"], defaultRateCents: 7000, invoiceSendSchedule: "weekly" }).returning();
  const [casey] = await db.insert(users).values({ name: COORD.waitingDeputy, email: "casey.waiting@e2e.test", emailVerified: true, role: "personnel", rankId: rank.id }).returning();
  const ready = async (title: string, days: number, waiting: boolean) => {
    const j = await job({ vendorId: seabreeze.id, title, startAt: at(days, 8), endAt: at(days, 14), rateCents: 7000 }, waiting ? 2 : 1);
    const [a] = await db
      .insert(assignments)
      .values({ jobId: j.job.id, jobPositionId: j.positionId, userId: riley.id, status: "billed", billedAt: at(days, 15), plannedStartAt: j.job.startAt, plannedEndAt: j.job.endAt, actualStartAt: j.job.startAt, actualEndAt: j.job.endAt })
      .returning();
    if (waiting) await db.insert(assignments).values({ jobId: j.job.id, jobPositionId: j.positionId, userId: casey.id, status: "signed_up", plannedStartAt: j.job.startAt, plannedEndAt: j.job.endAt });
    await db.insert(invoices).values({ assignmentId: a.id, vendorId: seabreeze.id, payeeUserId: riley.id, minutes: 360, rateCents: 7000, totalCents: 42000, status: "ready_to_send", readyAt: at(days, 16), emailStatus: "not_queued" });
  };
  await ready(COORD.batchJob, -12, false);
  await ready(COORD.waitingJob, -11, true);

  // A payment issue on a sent invoice, waiting on the coordinator for 10 days.
  const issueSince = issueWaitingSince();
  const issued = await job({ vendorId: school.id, locationId: gym.id, title: COORD.issueJob, startAt: at(-45, 9), endAt: at(-45, 17), rateCents: 7500 });
  const [ia] = await db
    .insert(assignments)
    .values({ jobId: issued.job.id, jobPositionId: issued.positionId, userId: riley.id, status: "billed", billedAt: at(-45, 18), plannedStartAt: issued.job.startAt, plannedEndAt: issued.job.endAt })
    .returning();
  const [inv] = await db
    .insert(invoices)
    .values({ assignmentId: ia.id, vendorId: school.id, payeeUserId: riley.id, minutes: 480, rateCents: 7500, totalCents: 60000, status: "sent", sentAt: at(-45, 18), emailStatus: "sent", responsibleParty: "coordinator", responsibleSince: issueSince })
    .returning();
  await db.insert(invoiceEvents).values([
    { invoiceId: inv.id, event: "sent", party: "deputy", at: at(-45, 18) },
    { invoiceId: inv.id, actorUserId: riley.id, event: "issue_opened", party: "deputy", note: "Never arrived", at: issueSince },
  ]);
  await db.insert(paymentIssues).values({ invoiceId: inv.id, openedBy: riley.id, note: "Never arrived", createdAt: issueSince, updatedAt: issueSince });

  // An ops plan that is overdue: due yesterday, detail in two days.
  const ops = await job({ vendorId: school.id, locationId: gym.id, title: COORD.opsJob, startAt: at(2, 10), endAt: at(2, 16), rateCents: 7500, opsPlanRequired: true, opsPlanDueAt: at(-1, 10) });
  await db.insert(opsPlans).values({ jobId: ops.job.id, vendorId: school.id, eventName: COORD.opsJob, year: agencyDateParts(ops.job.startAt).year, location: COORD.location });

  // Worked six days ago and never billed: Riley's sign-ups are locked.
  const unbilled = await job({ vendorId: school.id, locationId: gym.id, title: "Old gate shift", startAt: at(-6, 8), endAt: at(-6, 12), rateCents: 6500 });
  await db.insert(assignments).values({ jobId: unbilled.job.id, jobPositionId: unbilled.positionId, userId: riley.id, status: "signed_up", plannedStartAt: unbilled.job.startAt, plannedEndAt: unbilled.job.endAt });

  // Invoices go out by email, so the sender must be set.
  await db.transaction((tx) =>
    updateSettings({ userId: coordinator.id, role: "admin", rankId: null, vendorId: null }, tx, { email: { provider: "smtp", from: "Signal 90 <no-reply@sheriff.example>", smtp: { host: "smtp.test" } }, billingReplyToEmail: "billing@sheriff.example" }),
  );

  // Unfilled and starting within 72 hours.
  await job({ vendorId: school.id, locationId: gym.id, title: COORD.unfilledJob, startAt: new Date(Date.now() + 30 * HOUR), endAt: new Date(Date.now() + 34 * HOUR), rateCents: 6500 }, 2);

  // Two deputies on a released detail for the e2e vendor (Lakeview Community, seeded before the fixtures).
  const [lakeview] = await db.select().from(vendors).where(eq(vendors.name, "Lakeview Community"));
  const backOn = await job({ vendorId: lakeview.id, title: COORD.backOnJob, startAt: new Date(Date.now() + 22 * HOUR), endAt: new Date(Date.now() + 26 * HOUR), rateCents: 6500 }, 2);
  for (const [i, d] of COORD.backOnDeputies.entries()) {
    const [u] = await db.insert(users).values({ ...d, emailVerified: true, role: "personnel", rankId: rank.id }).returning();
    await db.insert(assignments).values({ jobId: backOn.job.id, jobPositionId: backOn.positionId, userId: u.id, status: "signed_up", requestedAt: new Date(Date.now() - (3 - i) * DAY), plannedStartAt: backOn.job.startAt, plannedEndAt: backOn.job.endAt });
  }

  // A deputy with a W-9 that can be drawn, on a coming detail: not given the seeded W-9 (tests/e2e/server.ts).
  const quoted = await job({ vendorId: school.id, locationId: gym.id, title: COORD.quoteJob, startAt: at(5, 9), endAt: at(5, 13), rateCents: 6500 });
  const [jordan] = await db.insert(users).values({ ...COORD.quoteDeputy, emailVerified: true, role: "personnel", rankId: rank.id }).returning();
  await db.insert(assignments).values({ jobId: quoted.job.id, jobPositionId: quoted.positionId, userId: jordan.id, status: "signed_up", plannedStartAt: quoted.job.startAt, plannedEndAt: quoted.job.endAt });
  await seedApprovedW9(db, jordan.id, undefined, await drawableW9(COORD.quoteDeputy.name));

  // An active deputy who worked two details yesterday and billed neither.
  const [morgan] = await db.insert(users).values({ ...COORD.billForDeputy, emailVerified: true, role: "personnel", rankId: rank.id, mailingAddress: "8 Dune Rd, Pine Harbor, FL 32401" }).returning();
  for (const [i, title] of [COORD.billForUsersJob, COORD.billForManageJob].entries()) {
    const worked = await job({ vendorId: school.id, locationId: gym.id, title, startAt: at(-1, 8 + 5 * i), endAt: at(-1, 12 + 5 * i), rateCents: 6500 });
    await db.insert(assignments).values({ jobId: worked.job.id, jobPositionId: worked.positionId, userId: morgan.id, status: "signed_up", plannedStartAt: worked.job.startAt, plannedEndAt: worked.job.endAt });
  }

  // Two invoices queued for a weekly vendor's next send: one unpaid, one paid on the spot ("Paid, nothing due").
  const [driftwood] = await db.insert(vendors).values({ name: COORD.queueVendor, billingEmails: ["ap@driftwood.example"], defaultRateCents: 7000, invoiceSendSchedule: "weekly" }).returning();
  const [pat] = await db.insert(users).values({ ...COORD.queueDeputy, emailVerified: true, role: "personnel", rankId: rank.id, mailingAddress: "3 Pier Rd, Pine Harbor, FL 32401" }).returning();
  const [cash] = await db.select().from(paymentMethods).where(eq(paymentMethods.active, true)).limit(1);
  for (const [title, paid] of [[COORD.queuedJob, false], [COORD.paidQueuedJob, true]] as const) {
    const j = await job({ vendorId: driftwood.id, title, startAt: at(-1, 8), endAt: at(-1, 12), rateCents: 7000 });
    const [a] = await db
      .insert(assignments)
      .values({ jobId: j.job.id, jobPositionId: j.positionId, userId: pat.id, status: paid ? "paid" : "billed", billedAt: at(-1, 13), plannedStartAt: j.job.startAt, plannedEndAt: j.job.endAt, actualStartAt: j.job.startAt, actualEndAt: j.job.endAt })
      .returning();
    const spot = paid ? { deputyPaidAt: at(-1, 13), deputyMethodId: cash.id, deputyReference: "cash", paidSendQueued: true } : {};
    await db.insert(invoices).values({ assignmentId: a.id, vendorId: driftwood.id, payeeUserId: pat.id, minutes: 240, rateCents: 7000, totalCents: 28000, status: paid ? "paid" : "ready_to_send", readyAt: at(-1, 14), emailStatus: "not_queued", ...spot });
  }
  // Paid and closed: on no list but the Paid view.
  const closed = await job({ vendorId: driftwood.id, title: COORD.paidJob, startAt: at(-40, 8), endAt: at(-40, 12), rateCents: 7000 });
  const [ca] = await db
    .insert(assignments)
    .values({ jobId: closed.job.id, jobPositionId: closed.positionId, userId: pat.id, status: "paid", billedAt: at(-40, 13), plannedStartAt: closed.job.startAt, plannedEndAt: closed.job.endAt, actualStartAt: closed.job.startAt, actualEndAt: closed.job.endAt })
    .returning();
  await db.insert(invoices).values({ assignmentId: ca.id, vendorId: driftwood.id, payeeUserId: pat.id, minutes: 240, rateCents: 7000, totalCents: 28000, status: "paid", sentAt: at(-40, 14), vendorPaidAt: at(-30, 9), deputyPaidAt: at(-29, 9), deputyMethodId: cash.id, emailStatus: "sent" });

  // I didn't work it: Rowan on a detail that ended 2 hours ago and on one that started an hour ago.
  const [rowan] = await db.insert(users).values({ ...COORD.notWorkedDeputy, emailVerified: true, role: "personnel", rankId: rank.id, mailingAddress: "21 Ramp Rd, Pine Harbor, FL 32401" }).returning();
  for (const [title, start, end] of [[COORD.notWorkedEndedJob, -6, -2], [COORD.notWorkedLiveJob, -1, 3]] as const) {
    const j = await job({ vendorId: school.id, locationId: gym.id, title, startAt: new Date(Date.now() + start * HOUR), endAt: new Date(Date.now() + end * HOUR), rateCents: 6500 });
    await db.insert(assignments).values({ jobId: j.job.id, jobPositionId: j.positionId, userId: rowan.id, status: "signed_up", plannedStartAt: j.job.startAt, plannedEndAt: j.job.endAt });
  }

  // Undo no-show: Skyler reported yesterday's detail as not worked.
  const [skyler] = await db.insert(users).values({ ...COORD.undoNoShowDeputy, emailVerified: true, role: "personnel", rankId: rank.id, mailingAddress: "4 Marina Way, Pine Harbor, FL 32401" }).returning();
  const marina = await job({ vendorId: school.id, locationId: gym.id, title: COORD.undoNoShowJob, startAt: at(-1, 6), endAt: at(-1, 10), rateCents: 6500 });
  const [reported] = await db
    .insert(assignments)
    .values({ jobId: marina.job.id, jobPositionId: marina.positionId, userId: skyler.id, status: "no_show", plannedStartAt: marina.job.startAt, plannedEndAt: marina.job.endAt })
    .returning();
  await db.insert(auditLog).values({ actorUserId: skyler.id, action: "assignment.no_show_reported", entityType: "assignment", entityId: reported.id, after: reported, reason: COORD.undoNoShowReason, at: at(-1, 7) });

  // A no-show holds no spot: Jesse was marked a no-show on a one-spot detail; Remy covered it and is not on it yet.
  const [jesse] = await db.insert(users).values({ ...COORD.coveredNoShow, emailVerified: true, role: "personnel", rankId: rank.id }).returning();
  await db.insert(users).values({ ...COORD.coveredBy, emailVerified: true, role: "personnel", rankId: rank.id });
  const pier = await job({ vendorId: school.id, locationId: gym.id, title: COORD.coveredJob, startAt: at(-1, 14), endAt: at(-1, 18), rateCents: 6500 });
  const [absent] = await db
    .insert(assignments)
    .values({ jobId: pier.job.id, jobPositionId: pier.positionId, userId: jesse.id, status: "no_show", plannedStartAt: pier.job.startAt, plannedEndAt: pier.job.endAt })
    .returning();
  await db.insert(auditLog).values({ actorUserId: coordinator.id, action: "assignment.no_show", entityType: "assignment", entityId: absent.id, after: absent, reason: "Did not arrive", at: at(-1, 15) });

  // Undo no-show breaks a rule: Casey Halt was marked a no-show and is suspended now.
  const [suspended] = await db
    .insert(users)
    .values({ ...COORD.ruleNoShow, emailVerified: true, role: "personnel", rankId: rank.id, mailingAddress: "9 Dock Road, Pine Harbor, FL 32401", suspensionReason: "Pending review" })
    .returning();
  const dock = await job({ vendorId: school.id, locationId: gym.id, title: COORD.ruleNoShowJob, startAt: at(-1, 6), endAt: at(-1, 10), rateCents: 6500 });
  const [halted] = await db
    .insert(assignments)
    .values({ jobId: dock.job.id, jobPositionId: dock.positionId, userId: suspended.id, status: "no_show", plannedStartAt: dock.job.startAt, plannedEndAt: dock.job.endAt })
    .returning();
  await db.insert(auditLog).values({ actorUserId: coordinator.id, action: "assignment.no_show", entityType: "assignment", entityId: halted.id, after: halted, reason: "Did not arrive", at: at(-1, 7) });

  // A deputy note and a flag request to review.
  await db.insert(deputyNotes).values({ vendorId: school.id, body: COORD.note, status: "pending", submittedBy: riley.id, submittedFromJobId: issued.job.id, submittedAt: at(-1, 8) });
  const [motors] = await db.insert(qualifications).values({ name: "Motors" }).onConflictDoNothing().returning();
  const qual = motors ?? (await db.select().from(qualifications).where(eq(qualifications.name, "Motors")))[0];
  await db.insert(qualificationRequests).values({ userId: riley.id, qualificationId: qual.id, note: "Completed the motors course in October." });
}
