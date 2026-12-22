import type { Metadata } from "next";
import Link from "next/link";
import { and, eq, inArray, ne } from "drizzle-orm";
import { withTx } from "@/ui/shell/request";
import { assignments, invoices, jobs, users, vendors } from "@/db/schema";
import { lateCancelMinutes, resolveMinimum } from "@/domain/billing/rules";
import { effectiveSchedule } from "@/domain/invoices/send-schedule";
import { notWorkedChoice } from "@/domain/assignments/no-show";
import { activePaymentMethods, toBill, toBillFor } from "@/domain/personnel/views";
import { getSettings } from "@/domain/settings/settings";
import { w9Mode } from "@/domain/w9/in-use";
import { getOwnContact } from "@/domain/users/contact";
import { approvedW9, attachableW9, billingW9Notice } from "@/domain/w9/w9";
import { Card } from "@/ui/components/Card";
import { EmptyState } from "@/ui/components/EmptyState";
import { Icon } from "@/ui/icons";
import { clock, dateLabel, dayLabel, localInput, relativeDay, timeRange } from "../../../_personnel/format";
import { personnelActor } from "../../../_personnel/session";
import { BillForm } from "./BillForm";
import { NotWorked } from "./NotWorked";
import { actsAsDeputyOnOwnRecord, isStaff } from "@/domain/auth/roles";
import { jobHref } from "@/domain/links";

export const metadata: Metadata = { title: "Bill this detail" };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ from?: string | string[] }> };

/** The way back for staff billing for someone: the detail's Manage tab or Payments when they came from it, else the person's Users page. */
function behalfBack(owner: string, name: string, from: "job" | "payments" | null, jobNumber: number): { backHref: string; backLabel: string } {
  if (from === "job") return { backHref: jobHref({ number: jobNumber }, "?tab=manage"), backLabel: `Back to #${jobNumber}` };
  if (from === "payments") return { backHref: "/coordinate/payments", backLabel: "Back to payments" };
  return { backHref: `/admin/users/${owner}`, backLabel: `Back to ${name}` };
}

/** "#12 Vendor, today. Scheduled 5:00 to 11:00 PM." under the page heading. */
const scheduled = (d: { jobNumber: number; vendorName: string; startAt: Date; endAt: Date }, now: Date) =>
  `#${d.jobNumber} ${d.vendorName}, ${relativeDay(d.startAt, now) === "Today" ? "today" : dayLabel(d.startAt)}. Scheduled ${timeRange(d.startAt, d.endAt)}.`;

/** "11:00 PM" when the detail ends today, "2:00 AM tomorrow" or "2:00 AM on Thu, Dec 17" when it ends on a later day. */
function endsAt(end: Date, now: Date): string {
  const day = relativeDay(end, now);
  if (day === "Today") return clock(end);
  return day === "Tomorrow" ? `${clock(end)} tomorrow` : `${clock(end)} on ${day}`;
}

/** The billing form for one worked (or late-canceled) detail of the person's own, or, for staff, of someone they bill for. */
export default async function BillPage({ params, searchParams }: Readonly<Props>) {
  const actor = await personnelActor();
  const { id } = await params;
  // Where staff billing for someone go back to: the detail's Manage tab (`from=job`), Payments (`from=payments`), or the person's Users page.
  const fromParam = (await searchParams).from;
  const from = fromParam === "job" || fromParam === "payments" ? fromParam : null;
  const now = new Date();
  const staff = isStaff(actor.role);
  const data = await withTx(async (tx) => {
    let owner = actor.userId;
    let item = (await toBill(actor, tx, now)).find((b) => b.assignmentId === id);
    // Staff may bill someone else's detail on their behalf (someone who left the agency, for one).
    if (!item && staff) {
      const [a] = await tx.select({ userId: assignments.userId }).from(assignments).where(eq(assignments.id, id));
      if (a && a.userId !== actor.userId) {
        owner = a.userId;
        item = (await toBillFor(actor, tx, owner, now)).find((b) => b.assignmentId === id);
      }
    }
    if (!item) return null;
    const [row] = await tx
      .select({
        vendorId: vendors.id,
        vendorName: vendors.name,
        vendorSchedule: vendors.invoiceSendSchedule,
        vendorEmailsApproved: vendors.emailApprovedInvoices,
        jobMin: jobs.minimumBillableMinutes,
        vendorMin: vendors.minimumBillableMinutes,
        emails: vendors.billingEmails,
        jobStart: jobs.startAt,
        jobEnd: jobs.endAt,
        flexStart: jobs.flexEarliestStartAt,
        flexEnd: jobs.flexLatestEndAt,
      })
      .from(assignments)
      .innerJoin(jobs, eq(jobs.id, assignments.jobId))
      .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
      .where(eq(assignments.id, id));
    return {
      item,
      row,
      settings: await getSettings(tx),
      contact: owner === actor.userId ? await getOwnContact(actor, tx) : (await tx.select({ name: users.name, mailingAddress: users.mailingAddress }).from(users).where(eq(users.id, owner)))[0],
      w9: await approvedW9(tx, owner),
      w9Attachable: row ? await attachableW9(tx, owner, row.vendorId) : null,
      owner,
      methods: await activePaymentMethods(tx),
      rebill: (await tx.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.assignmentId, id), eq(invoices.status, "returned")))).length > 0,
      // "I didn't work it": the person's own signed-up sign-up only, never when staff bill for someone.
      choice: owner === actor.userId ? await notWorkedChoice(actor, tx, id, now) : null,
      // The person's other details billed or paid as worked: times overlapping one go to review (bill.ts, forcedReviewReasons).
      overlaps: await tx
        .select({ start: assignments.actualStartAt, end: assignments.actualEndAt })
        .from(assignments)
        .innerJoin(invoices, eq(invoices.assignmentId, assignments.id))
        .where(
          and(
            eq(assignments.userId, owner),
            ne(assignments.id, id),
            inArray(assignments.status, ["billed", "paid"]),
            eq(invoices.kind, "detail"),
          ),
        ),
    };
  });

  // Started and not ended: nothing to bill yet, but the person may say they did not work it.
  const before = data ? null : await withTx((tx) => notWorkedChoice(actor, tx, id, now));
  const onBehalf = data && data.owner !== actor.userId ? behalfBack(data.owner, data.contact.name, from, data.item.jobNumber) : undefined;
  const who = onBehalf ? (data?.contact.name ?? "") : "Your";
  const w9Notice = data ? billingW9Notice(data.settings, data.w9Attachable, who, onBehalf !== undefined, new Date()) : null;
  const back = (
    <Link href={onBehalf?.backHref ?? "/billing"} className="inline-flex min-h-11 w-fit items-center gap-1 text-sm font-semibold">
      <Icon name="chevronLeft" size={18} />
      {onBehalf?.backLabel ?? "Back to billing"}
    </Link>
  );
  if (!data && before && !before.ended) {
    return (
      <div className="mx-auto flex w-full max-w-160 flex-col gap-4.5">
        {back}
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-2xl font-bold md:text-3xl">Bill this detail</h1>
          <p className="m-0 text-muted">{scheduled(before, now)}</p>
        </div>
        <NotWorked assignmentId={id}>
          <p className="m-0">
            You can bill this detail after it ends at <time dateTime={before.endAt.toISOString()}>{endsAt(before.endAt, now)}</time>.
          </p>
        </NotWorked>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex flex-col gap-4.5">
        {back}
        <h1 className="m-0 text-2xl font-bold md:text-3xl">Bill this detail</h1>
        <Card pad={false}>
          <EmptyState title="Nothing to bill here">This detail is already billed, has not ended yet, or is not yours.</EmptyState>
        </Card>
      </div>
    );
  }
  const { item, row, settings } = data;
  const minimum = resolveMinimum(row.jobMin, row.vendorMin, settings.minimumBillableMinutes);
  const form = (
    <BillForm
      assignmentId={item.assignmentId}
      plannedStart={localInput(item.startAt)}
      plannedEnd={localInput(item.endAt)}
      lateCancel={item.lateCancel}
      lateCancelMinutes={
        item.lateCancel
          ? lateCancelMinutes({ startAt: row.jobStart, endAt: row.jobEnd }, { lateCancelPayBasis: settings.lateCancelPayBasis, minimumBillableMinutes: minimum, hourRoundingMinutes: settings.hourRoundingMinutes })
          : 0
      }
      rateCents={item.rateCents}
      rounding={settings.hourRoundingMinutes}
      minimum={minimum}
      reviewMode={settings.invoiceReviewMode}
      w9={data.w9?.hasFile ? dateLabel(data.w9.uploadedAt) : null}
      w9NoCopy={data.w9 !== null && !data.w9.hasFile}
      w9s={w9Mode(settings) === "uploaded"}
      w9Notice={w9Notice}
      w9Sendable={data.w9Attachable?.w9 != null}
      sendsTo={row.emails}
      payee={data.contact.name}
      vendorName={row.vendorName}
      vendorEmailsAtOnce={row.vendorEmailsApproved && effectiveSchedule(row.vendorSchedule, settings) === "immediate"}
      mailingAddress={data.contact.mailingAddress}
      addressLocked={!onBehalf && actsAsDeputyOnOwnRecord(actor.role) && !settings.staffAddressSelfEdit}
      methods={data.methods}
      onBehalf={onBehalf}
      rebill={data.rebill}
      allowed={{ start: localInput(row.flexStart ?? row.jobStart), end: localInput(row.flexEnd ?? row.jobEnd), minutes: settings.billedHoursAllowanceMinutes }}
      instants={{ plannedStart: item.startAt.getTime(), plannedEnd: item.endAt.getTime(), allowedStart: (row.flexStart ?? row.jobStart).getTime(), allowedEnd: (row.flexEnd ?? row.jobEnd).getTime() }}
      overlaps={data.overlaps.flatMap((o) => (o.start && o.end ? [{ start: o.start.getTime(), end: o.end.getTime() }] : []))}
    />
  );

  return (
    <div className="mx-auto flex w-full max-w-160 flex-col gap-4.5">
      {back}
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-bold md:text-3xl">{onBehalf ? `Bill for ${data.contact.name}` : "Bill this detail"}</h1>
        <p className="m-0 text-muted">{scheduled(item, now)}</p>
      </div>
      {data.choice && !item.lateCancel && !data.rebill ? <NotWorked assignmentId={id}>{form}</NotWorked> : form}
    </div>
  );
}
