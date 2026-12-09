import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { withTx } from "@/ui/shell/request";
import { STAFF_PAGE, recordTitle } from "@/ui/shell/record-title";
import { userRecord } from "@/domain/admin/views";
import { activeApiKeysOf } from "@/domain/api-keys/api-keys";
import { NotFoundError } from "@/domain/errors";
import { listQualifications } from "@/domain/jobs/qualifications";
import { listRanks } from "@/domain/ranks/ranks";
import { agencyDateOnly, agencyDayKey } from "@/domain/time/agency-time";
import { Card, CardTitle } from "@/ui/components/Card";
import { Chip } from "@/ui/components/Chip";
import { ContactList, EmailLinks, PhoneLink } from "@/ui/components/ContactList";
import { Notice } from "@/ui/components/Notice";
import { PageTitle } from "../../../_personnel/TabLinks";
import { dateLabel, dateTime, dayLabel } from "../../../_personnel/format";
import { ROLE_LABEL } from "../../_admin/labels";
import { managementActor } from "../../_admin/session";
import { AccessActions, EditAccount, EditHireDate, EditMailingAddress, GrantFlag, ManagedVendors, LiftSuspension, ReactivateForm, RevokeFlag, SuspendForm, WriteOffDetail } from "../UserActions";
import { UNPAID_STATUS_LABEL } from "../departure-labels";
import { ButtonLink } from "@/ui/components/Button";
import { dollars } from "@/ui/components/PayLabel";
import { CountSection, Row, Rows } from "../../../coordinate/_coordinator/ui";
import { dayText, w9History } from "@/domain/w9/w9";
import { w9Mode } from "@/domain/w9/in-use";
import { getSettings } from "@/domain/settings/settings";
import { W9Card } from "../W9Card";
import { managedVendorIdsOf } from "@/domain/vendors/managers";
import { vendorDirectory } from "@/domain/coordinator/views";
import { addressStatus } from "@/domain/users/account-status";
import { AddressChip } from "../status-chips";
import { invoicePath, jobHref } from "@/domain/links";
import { currentShiftText, listShiftSetup } from "@/domain/shifts/manage";
import { ownOpenShiftRequest } from "@/domain/shifts/shift-requests";
import { hireDateText, ownOpenHireDateRequest } from "@/domain/users/hire-date";
import { ShiftPicker } from "../../shifts/ShiftPicker";


/** "Deactivated on Nov 25, 2026 by Pat Lee: Moved away. Last day Nov 20, 2026." */
function departureText(d: { at: Date; byName: string | null; reason: string | null; lastDay: string | null } | null): string {
  if (!d) return "The account is turned off.";
  const last = d.lastDay ? agencyDateOnly(d.lastDay, "start") : null;
  const by = d.byName ? ` by ${d.byName}` : "";
  const reason = d.reason ? `: ${d.reason}` : "";
  const lastDay = last ? ` Last day ${dateLabel(last)}.` : "";
  return `Deactivated on ${dateLabel(d.at)}${by}${reason}.${lastDay}`;
}

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return recordTitle("User", STAFF_PAGE, async (actor, tx) => (await userRecord(actor, tx, id, new Date())).user.name);
}
type UserRec = Awaited<ReturnType<typeof userRecord>>;
type Status = "Turned off" | "Suspended" | "Locked" | "Active";

const STATUS_TONE = { Active: "success", Locked: "warning", Suspended: "danger", "Turned off": "danger" } as const;

function accountStatus(rec: UserRec): Status {
  if (!rec.user.active) return "Turned off";
  if (rec.suspended) return "Suspended";
  return rec.user.lockedAt ? "Locked" : "Active";
}

function inviteText(invite: UserRec["invite"]): string {
  if (!invite) return "None sent";
  return invite.usedAt ? `Accepted ${dateLabel(invite.usedAt)}` : `Sent ${dateLabel(invite.sentAt)}, not accepted yet`;
}

function lockedText(u: UserRec["user"]): string | null {
  if (!u.lockedAt) return null;
  const reason = u.lockReason ? `: ${u.lockReason}` : "";
  return `${dateLabel(u.lockedAt)}${reason}`;
}

/** A turned-off account: how it left, with Reactivate for those who may change it. */
function LeftAgency({ rec }: Readonly<{ rec: UserRec }>) {
  const u = rec.user;
  if (u.active) return null;
  return (
    <Card tone="danger">
      <CardTitle>Left the agency</CardTitle>
      <p className="m-0 max-w-[70ch]">{departureText(rec.departure)}</p>
      {rec.canChange ? <ReactivateForm userId={u.id} name={u.name} /> : null}
    </Card>
  );
}

/** What a turned-off account still has open: details not billed yet and invoices not paid. */
function LeftOpenWork({ rec }: Readonly<{ rec: UserRec }>) {
  if (rec.user.active || !(rec.unbilled.length || rec.unpaid.length)) return null;
  return (
    <div className="grid items-start gap-4.5 md:grid-cols-2">
      <CountSection title="Not billed yet" count={rec.unbilled.length}>
        {rec.unbilled.length ? (
          <Rows tone="warning">
            {rec.unbilled.map((b) => (
              <Row
                key={b.assignmentId}
                title={`#${b.jobNumber} ${b.vendorName}`}
                href={jobHref({ number: b.jobNumber }, "?tab=manage")}
                meta={`${dayLabel(b.startAt)}${b.lateCancel ? ". Late cancel pay" : ""}`}
                actions={
                  <>
                    <ButtonLink size="sm" href={`/billing/bill/${b.assignmentId}`}>
                      Bill for them
                    </ButtonLink>
                    <WriteOffDetail assignmentId={b.assignmentId} label={`#${b.jobNumber}`} />
                  </>
                }
              />
            ))}
          </Rows>
        ) : (
          <p className="m-0 text-muted">Nothing waiting to be billed.</p>
        )}
      </CountSection>
      <CountSection title="Unpaid invoices" count={rec.unpaid.length}>
        {rec.unpaid.length ? (
          <Rows>
            {rec.unpaid.map((i) => (
              <Row key={i.invoiceId} title={`${i.number} ${i.vendorName}`} href={invoicePath(i.number)} meta={`${dollars(i.totalCents)}. ${UNPAID_STATUS_LABEL[i.status] ?? i.status}. Detail #${i.jobNumber}. Vendors still owe it.`} />
            ))}
          </Rows>
        ) : (
          <p className="m-0 text-muted">No unpaid invoices.</p>
        )}
      </CountSection>
    </div>
  );
}

/** The account's facts and status, with the edit form for those who may change it. */
function AccountCard({ rec, ranks, canPickAdmin }: Readonly<{ rec: UserRec; ranks: Array<{ id: string; name: string }>; canPickAdmin: boolean }>) {
  const u = rec.user;
  const status = accountStatus(rec);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>Account</CardTitle>
        <Chip tone={STATUS_TONE[status]}>{status}</Chip>
      </div>
      <ContactList
        items={[
          { label: "Email", value: <EmailLinks emails={[u.email]} /> },
          { label: "Phone", value: u.phone ? <PhoneLink phone={u.phone} /> : null },
          {
            label: "Mailing address",
            value: (
              <span className="flex flex-col items-start gap-1">
                <AddressChip status={addressStatus(u.mailingAddress)} />
                {u.mailingAddress ? <span className="whitespace-pre-line">{u.mailingAddress}</span> : null}
              </span>
            ),
          },
          { label: "Role", value: ROLE_LABEL[u.role] },
          { label: "Rank", value: rec.rankName },
          { label: "Badge", value: u.badgeNumber },
          { label: "Last sign-in", value: u.lastSignInAt ? dateTime(u.lastSignInAt) : "Never" },
          { label: "Invite", value: inviteText(rec.invite) },
          { label: "Locked", value: lockedText(u) },
        ]}
      />
      {rec.canChange && u.active ? <EditMailingAddress userId={u.id} mailingAddress={u.mailingAddress ?? ""} /> : null}
      {rec.canChange && u.active ? (
        <EditAccount
          userId={u.id}
          ranks={ranks.map((r) => ({ id: r.id, name: r.name }))}
          canPickAdmin={canPickAdmin}
          initial={{ name: u.name, phone: u.phone ?? "", role: u.role, rankId: u.rankId ?? "", badgeNumber: u.badgeNumber ?? "" }}
        />
      ) : null}
    </Card>
  );
}

/** The person's special flags, with Revoke and Grant for those who may change them. */
type ShiftSetup = {
  teams: Array<{ id: string; name: string }>;
  times: Array<{ id: string; name: string }>;
  current: string;
  /** The person's open shift request, answered on To-do. */
  request: { teamName: string; timeLabel: string; wantedOn: string; note: string | null } | null;
};

/** "Requested: Bravo 6 PM to 6 AM, starting Jan 4, 2027. Note: ..." with a link to answer it on To-do. */
function OpenShiftRequest({ request }: Readonly<{ request: ShiftSetup["request"] }>) {
  if (!request) return null;
  return (
    <p className="m-0 text-sm">
      Requested: {request.teamName} {request.timeLabel}, starting {dayText(request.wantedOn)}.{request.note ? ` Note: ${request.note}` : ""}{" "}
      <Link href="/coordinate#shift-requests">Answer it on To-do</Link>
    </p>
  );
}

/** The agency shift the person is on (the sign-up checks use it), with Team and Shift time for those who may change it. */
function ShiftCard({ rec, shift }: Readonly<{ rec: UserRec; shift: ShiftSetup }>) {
  const u = rec.user;
  const lists = shift.teams.length > 0 && shift.times.length > 0;
  let change: React.ReactNode = null;
  if (rec.canChange && u.active && lists) {
    change = <ShiftPicker key={`${u.shiftTeamId}-${u.shiftTimeId}`} userId={u.id} teams={shift.teams} times={shift.times} teamId={u.shiftTeamId} timeId={u.shiftTimeId} />;
  } else if (rec.canChange && u.active) {
    change = (
      <p className="m-0 text-sm text-muted">
        Add teams and shift times in <Link href="/admin/shifts">Shift teams</Link> first.
      </p>
    );
  }
  return (
    <Card id="shift" className="scroll-mt-24">
      <CardTitle>Shift</CardTitle>
      <p className="m-0">{shift.current === "No shift" ? "Not on a shift." : shift.current}</p>
      <OpenShiftRequest request={shift.request} />
      {change}
    </Card>
  );
}

/**
 * Date of hire and years of service (the earlier sign-up by years of service uses it). A deputy enters it once for
 * approval; afterward only coordinators and admins change it, here.
 */
function HireDateCard({ rec, request, today, now }: Readonly<{ rec: UserRec; request: { hireDate: string } | null; today: string; now: Date }>) {
  const u = rec.user;
  return (
    <Card id="hire-date" className="scroll-mt-24">
      <CardTitle>Date of hire</CardTitle>
      <p className="m-0">{u.hireDate ? hireDateText(u.hireDate, now) : "No date of hire set. Counts as 0 years of service."}</p>
      {request ? (
        <p className="m-0 text-sm">
          Entered by them for approval: {dayText(request.hireDate)}. <Link href="/coordinate#hire-date-requests">Answer it on To-do</Link>
        </p>
      ) : null}
      {rec.canChange ? <EditHireDate key={u.hireDate ?? ""} userId={u.id} hireDate={u.hireDate} today={today} /> : null}
    </Card>
  );
}

function FlagsCard({ rec, flags }: Readonly<{ rec: UserRec; flags: Array<{ id: string; name: string }> }>) {
  const u = rec.user;
  const held = new Set(rec.flags.map((f) => f.qualificationId));
  return (
    <Card>
      <CardTitle>Special flags</CardTitle>
      {rec.flags.length ? (
        <ul className="m-0 flex list-none flex-col divide-y divide-divider p-0">
          {rec.flags.map((f) => (
            <li key={f.qualificationId} className="flex items-center justify-between gap-3 py-2">
              <span className="flex flex-col">
                <span className="font-medium">{f.name}</span>
                <span className="text-sm text-muted">Since {dateLabel(f.grantedAt)}</span>
              </span>
              {rec.canChange ? <RevokeFlag userId={u.id} qualificationId={f.qualificationId} label={f.name} /> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-muted">No special flags.</p>
      )}
      {rec.canChange && u.active ? <GrantFlag userId={u.id} chooseLabel="Flag" choices={flags.filter((f) => !held.has(f.id)).map((f) => ({ id: f.id, name: f.name }))} /> : null}
    </Card>
  );
}

/**
 * Vendors this deputy manages (owner decision 2026-11-27): for these only they create and staff details, decide the
 * vendor's requests and keep its locations and site contacts.
 */
function ManagedVendorsCard({ rec, vendors, managed }: Readonly<{ rec: UserRec; vendors: Array<{ id: string; name: string; active: boolean }>; managed: string[] }>) {
  const u = rec.user;
  const names = vendors.filter((v) => managed.includes(v.id)).map((v) => v.name);
  // Inactive vendors are offered only when already chosen, so they can be cleared.
  const choices = vendors.filter((v) => v.active || managed.includes(v.id)).map((v) => ({ id: v.id, name: v.active ? v.name : `${v.name} (inactive)` }));
  return (
    <Card id="managed-vendors" className="scroll-mt-24">
      <CardTitle>Vendor manager</CardTitle>
      <p className="m-0 max-w-[70ch] text-sm text-muted">
        For the vendors chosen here, {u.name} creates, edits and staffs details, decides the vendor&apos;s requests and keeps its locations and site contacts. Everything else stays as for any deputy.
      </p>
      {rec.canChange && u.active ? (
        <ManagedVendors userId={u.id} vendors={choices} initial={managed} />
      ) : (
        <p className="m-0">{names.length ? names.join(", ") : "No vendors."}</p>
      )}
    </Card>
  );
}

/** Suspension and access for an active account someone else may change. */
function ManageCards({ rec, today, apiKeys }: Readonly<{ rec: UserRec; today: string; apiKeys: Array<{ name: string; prefix: string }> }>) {
  const u = rec.user;
  return (
    <div className="flex flex-col gap-4.5">
      <Card tone={rec.suspended ? "danger" : "default"}>
        <CardTitle>Suspension</CardTitle>
        {rec.suspended ? (
          <>
            <p className="m-0">{u.suspensionReason}</p>
            <p className="m-0 text-sm text-danger-ink">{u.suspendedUntil ? `Until ${dateLabel(u.suspendedUntil)}.` : "Until a coordinator lifts it."} They cannot sign up for details.</p>
            <LiftSuspension userId={u.id} />
          </>
        ) : (
          <SuspendForm userId={u.id} today={today} />
        )}
      </Card>
      <Card>
        <CardTitle>Access</CardTitle>
        <AccessActions userId={u.id} name={u.name} canResend={!rec.invite?.usedAt && !u.lastSignInAt} sent={!!rec.invite} today={today} apiKeys={apiKeys.map((k) => ({ name: k.name, prefix: k.prefix }))} />
      </Card>
    </div>
  );
}

/** One account: its facts, suspension, special flags and access. Coordinators see admin accounts read-only. */
export default async function UserPage({ params }: Readonly<Props>) {
  const actor = await managementActor();
  const { id } = await params;
  const now = new Date();
  const data = await withTx(async (tx) => {
    try {
      const rec = await userRecord(actor, tx, id, now);
      // Turning an admin off stops the API keys they made: an admin deactivating them sees which.
      const apiKeys = actor.role === "admin" && rec.user.role === "admin" && rec.user.active ? await activeApiKeysOf(actor, tx, id, now) : [];
      const w9mode = w9Mode(await getSettings(tx));
      const w9 = rec.user.role === "vendor" || w9mode === "off" ? [] : await w9History(actor, tx, id);
      const vendorList = rec.user.role === "personnel" ? await vendorDirectory(actor, tx, now) : [];
      const managed = rec.user.role === "personnel" ? await managedVendorIdsOf(tx, id) : [];
      const setup = await listShiftSetup(actor, tx);
      const shift = {
        teams: setup.teams.map((t) => ({ id: t.id, name: t.name })),
        times: setup.times.map((t) => ({ id: t.id, name: t.label })),
        current: await currentShiftText(tx, rec.user),
        request: await ownOpenShiftRequest(tx, id),
      };
      const hireRequest = await ownOpenHireDateRequest(tx, id);
      return { rec, apiKeys, w9, w9mode, vendorList, managed, shift, hireRequest, ranks: (await listRanks(tx)).filter((r) => r.active), flags: (await listQualifications(actor, tx)).filter((f) => f.active) };
    } catch (e) {
      if (e instanceof NotFoundError) return null;
      throw e;
    }
  });
  if (!data || data.rec.user.role === "vendor") notFound();
  const { rec, apiKeys, ranks, flags, w9, w9mode, vendorList, managed, shift, hireRequest } = data;
  const u = rec.user;

  return (
    <div className="flex flex-col gap-4.5">
      <p className="m-0 text-sm">
        <Link href="/admin/users">Users</Link>
      </p>
      <PageTitle>{u.name}</PageTitle>
      {!rec.canChange ? <Notice tone="info">Only admins can change admin accounts.</Notice> : null}
      <LeftAgency rec={rec} />
      <LeftOpenWork rec={rec} />
      <div className="grid items-start gap-4.5 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-4.5">
          <AccountCard rec={rec} ranks={ranks} canPickAdmin={actor.role === "admin"} />
          <FlagsCard rec={rec} flags={flags} />
          <ShiftCard rec={rec} shift={shift} />
          <HireDateCard rec={rec} request={hireRequest} today={agencyDayKey(now)} now={now} />
          {u.role === "personnel" ? <ManagedVendorsCard rec={rec} vendors={vendorList} managed={managed} /> : null}
        </div>
        {rec.canChange && u.active && u.id !== actor.userId ? <ManageCards rec={rec} today={agencyDayKey(now)} apiKeys={apiKeys} /> : null}
      </div>
      {/* Full width, always in this one place (so an upload's result survives the refresh), so a W-9 waiting for review
          sits beside Approve and Reject. */}
      {w9mode === "off" ? null : <W9Card user={u} history={w9} today={agencyDayKey(now)} mode={w9mode} />}
    </div>
  );
}
