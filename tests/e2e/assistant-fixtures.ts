/**
 * Data for the assistant coordinator suite, written straight to the e2e database before the app starts: a deputy's
 * flag request, the assistant's own flag request and date of hire request, an invoice held for review and a W-9
 * waiting for review. Nothing here touches the other suites' rows.
 */
import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { assignments, hireDateRequests, invoices, jobPositions, jobs, jobTypes, positionTypes, qualificationRequests, qualifications, ranks, users, vendors } from "@/db/schema";
import { agencyDateParts, agencyInstant } from "@/domain/time/agency-time";
import { E2E_USERS } from "./env";
import { seedPendingW9 } from "./w9-seed";

export const ASSIST = {
  /** A deputy with a flag request, an invoice held for review and a W-9 waiting for review. */
  deputy: { email: "dana.whitcomb@e2e.test", name: "Dana Whitcomb" },
  deputyFlag: "Incident Commander",
  /** The assistant coordinator's own requests: another staff member decides them. */
  ownFlag: "School Resource Deputy",
  ownHireDate: "2016-03-14",
  vendor: "Coral Point Marina",
  heldInvoiceJob: "Marina gate, held for review",
} as const;

function at(days: number, hour: number, minute = 0): Date {
  const p = agencyDateParts(new Date());
  return agencyInstant(p.year, p.month, p.day + days, hour, minute);
}

export async function seedAssistant(db: Db): Promise<void> {
  const [rank] = await db.select().from(ranks).where(eq(ranks.name, "Deputy Sheriff"));
  const quals = Object.fromEntries((await db.select().from(qualifications)).map((q) => [q.name, q.id]));
  const [assistant] = await db.select().from(users).where(eq(users.email, E2E_USERS.assistant.email));
  const [deputy] = await db
    .insert(users)
    .values({ ...ASSIST.deputy, emailVerified: true, role: "personnel", rankId: rank.id, mailingAddress: "PO Box 52, Pine Harbor, FL 32401" })
    .returning();

  await db.insert(qualificationRequests).values([
    { userId: deputy.id, qualificationId: quals[ASSIST.deputyFlag], note: "Finished the command course in August." },
    { userId: assistant.id, qualificationId: quals[ASSIST.ownFlag], note: "Assigned to the high school this term." },
  ]);
  await db.insert(hireDateRequests).values({ userId: assistant.id, hireDate: ASSIST.ownHireDate });

  // A worked detail billed for longer than planned, so its invoice waits for review.
  const [type] = await db.select().from(jobTypes).limit(1);
  const [pos] = await db.select().from(positionTypes).where(eq(positionTypes.name, "Deputy Sheriff"));
  const [vendor] = await db.insert(vendors).values({ name: ASSIST.vendor, billingEmails: ["office@coralpoint.example"], defaultRateCents: 6500 }).returning();
  const [job] = await db
    .insert(jobs)
    .values({ vendorId: vendor.id, typeId: type.id, title: ASSIST.heldInvoiceJob, startAt: at(-3, 8), endAt: at(-3, 12), rateCents: 6500, state: "scheduled", releaseAt: new Date("2000-01-01") })
    .returning();
  const [jp] = await db.insert(jobPositions).values({ jobId: job.id, positionTypeId: pos.id, count: 1 }).returning();
  const [a] = await db
    .insert(assignments)
    .values({ jobId: job.id, jobPositionId: jp.id, userId: deputy.id, status: "billed", billedAt: at(-3, 13), plannedStartAt: job.startAt, plannedEndAt: job.endAt, actualStartAt: job.startAt, actualEndAt: at(-3, 12, 45), hoursChangeReason: "Boats came in late" })
    .returning();
  await db
    .insert(invoices)
    .values({ assignmentId: a.id, vendorId: vendor.id, payeeUserId: deputy.id, minutes: 285, rateCents: 6500, totalCents: 30875, status: "pending_review", emailStatus: "not_queued", responsibleParty: "coordinator", responsibleSince: at(-3, 13) });

  await seedPendingW9(db, deputy.id);
}
