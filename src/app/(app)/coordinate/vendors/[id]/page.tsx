import type { Metadata } from "next";
import { scheduleText } from "@/domain/invoices/send-schedule";
import Link from "next/link";
import { notFound } from "next/navigation";
import { withTx } from "@/ui/shell/request";
import { STAFF_PAGE, recordTitle } from "@/ui/shell/record-title";
import { staffDirectory, vendorRecord, vendorTypeChoices } from "@/domain/coordinator/views";
import { NotFoundError } from "@/domain/errors";
import { Card, CardTitle } from "@/ui/components/Card";
import { MapsLink } from "@/ui/components/MapsLink";
import { Chip } from "@/ui/components/Chip";
import { ContactList, EmailLinks, PhoneLink } from "@/ui/components/ContactList";
import { dollars } from "@/ui/components/PayLabel";
import { StatTile } from "@/ui/components/StatTile";
import { Icon } from "@/ui/icons";
import { dateLabel, dateTime, hoursText, plural } from "../../../_personnel/format";
import { coordinatorActor } from "../../_coordinator/session";
import { VendorCurrentYearW9, VendorEmailApproved, VendorSendSchedule } from "../../_coordinator/ChoiceSave";
import { Notice } from "@/ui/components/Notice";
import { agencyDateParts } from "@/domain/time/agency-time";
import { dayText, vendorW9Gaps } from "@/domain/w9/w9";
import { getSettings } from "@/domain/settings/settings";
import { CountSection, Row, Rows } from "../../_coordinator/ui";
import { ContactsManager } from "../../_coordinator/ContactsManager";
import { RemoveContract } from "../../_coordinator/RemoveContract";
import { EditLocation } from "../../../vendor/locations/LocationForms";
import { AddDocumentLink, AddLocation, AddLogin, EditVendor, LiftRestriction, LocationActive, NoteTools, PaymentHold, Restrict, VendorActive } from "../VendorActions";
import { VendorLoginTools } from "../VendorLoginTools";
import { hasPassword } from "@/domain/auth/invites";
import { notSignedInNote } from "@/domain/vendors/vendor-login-copy";
import { mayChangeEmail } from "@/domain/users/email-change";
import { vendorUpcomingDetails } from "@/domain/vendors/deactivate";
import type { CancelItem } from "../../../_shared/CancelChecklist";


type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return recordTitle("Vendor", STAFF_PAGE, async (actor, tx) => (await vendorRecord(actor, tx, id)).vendor.name);
}

const day = (key: string) => dateLabel(new Date(`${key}T12:00:00Z`));

type VendorRec = Awaited<ReturnType<typeof vendorRecord>>;

/** A document: a link, a file to download, or its label alone. */
function DocumentLabel({ d, vendorId }: Readonly<{ d: VendorRec["documents"][number]; vendorId: string }>) {
  if (d.url)
    return (
      <a href={d.url} target="_blank" rel="noreferrer noopener">
        {d.label}
      </a>
    );
  if (d.fileId)
    return (
      <a href={`/api/v1/vendors/${vendorId}/documents/${d.id}/file`} className="inline-flex items-center gap-1" download>
        {d.label}
        <span className="sr-only">, download</span>
        <Icon name="download" size={16} />
      </a>
    );
  return <>{d.label}</>;
}

/** An active location's address, map link, pin and detail count. */
function LocationMeta({ l }: Readonly<{ l: VendorRec["locations"][number] }>) {
  return (
    <span className="flex flex-col gap-0.5">
      <span className="text-ink">{l.address ?? "No address"}</span>
      {l.address || l.lat !== null ? <MapsLink address={l.address} lat={l.lat} lng={l.lng} /> : null}
      <span>
        {l.lat !== null ? "Pin set" : "No pin"}. {plural(l.details, "detail")}
      </span>
    </span>
  );
}

/** The vendor's W-9 rule, or null when the agency does not use W-9s. */
function w9Text(w9s: boolean, currentYear: boolean): string | null {
  if (!w9s) return null;
  return currentYear ? "Must be signed this year" : "Any approved W-9";
}

/** The vendor's facts, edit, payment hold, send schedule and email choice. */
function VendorCard({ rec, types, upcoming, agencySchedule, w9s, w9Gaps, year }: Readonly<{ rec: VendorRec; types: Array<{ id: string; name: string }>; upcoming: CancelItem[] | null; agencySchedule: Parameters<typeof VendorSendSchedule>[0]["agency"]; w9s: boolean; w9Gaps: Awaited<ReturnType<typeof vendorW9Gaps>>; year: number }>) {
  const v = rec.vendor;
  return (
    <Card>
      <div className="flex flex-wrap gap-1.5">
        {v.active ? <Chip tone="success">Active</Chip> : <Chip>Inactive</Chip>}
        {v.paymentHold ? <Chip tone="danger">Payment hold</Chip> : null}
      </div>
      <h1 className="m-0 text-2xl font-bold md:text-3xl">{v.name}</h1>
      <ContactList
        items={[
          { label: "Contact", value: v.contactName },
          { label: "Phone", value: v.phone ? <PhoneLink phone={v.phone} /> : null },
          { label: v.billingEmails.length > 1 ? "Billing emails" : "Billing email", value: v.billingEmails.length ? <EmailLinks emails={v.billingEmails} /> : null },
          { label: "Default rate", value: v.defaultRateCents ? <span data-numeric>{dollars(v.defaultRateCents)}/hr</span> : "Agency default" },
          { label: "Minimum billable", value: v.minimumBillableMinutes === null ? "Agency minimum" : hoursText(v.minimumBillableMinutes) },
          { label: "Vendor type", value: rec.typeName },
          {
            label: "Invoices go",
            value: (
              <span>
                {scheduleText(v.invoiceSendSchedule, { invoiceSendSchedule: agencySchedule })}. <a href="#send-settings">Change</a>
                {v.invoiceSendSchedule ? null : (
                  <>
                    {" "}
                    or <Link href="/admin/settings/billing">change the agency default</Link>
                  </>
                )}
              </span>
            ),
          },
          { label: "Email approved invoices", value: v.emailApprovedInvoices ? "Yes, approving sends them" : "No, approving does not send them" },
          { label: "W-9", value: w9Text(w9s, v.requiresCurrentYearW9) },
          { label: "Notes", value: v.notes ? <span className="whitespace-pre-line">{v.notes}</span> : null },
        ]}
      />
      <div className="flex flex-wrap gap-2" id="hold">
        <EditVendor
          vendorId={v.id}
          types={types}
          initial={{ name: v.name, typeId: v.typeId ?? "", contactName: v.contactName ?? "", phone: v.phone ?? "", billingEmails: v.billingEmails.join(", "), rate: v.defaultRateCents ? String(v.defaultRateCents / 100) : "", minimumHours: v.minimumBillableMinutes === null ? "" : String(Math.round((v.minimumBillableMinutes / 60) * 100) / 100), notes: v.notes ?? "" }}
        />
        <PaymentHold vendorId={v.id} onHold={v.paymentHold} />
        <VendorActive vendorId={v.id} active={v.active} upcoming={upcoming} />
      </div>
      <div id="send-settings" className="flex scroll-mt-24 flex-col gap-3">
        <VendorSendSchedule vendorId={v.id} current={v.invoiceSendSchedule} agency={agencySchedule} />
        <VendorEmailApproved vendorId={v.id} initial={v.emailApprovedInvoices} />
        {w9s ? <VendorCurrentYearW9 vendorId={v.id} initial={v.requiresCurrentYearW9} /> : null}
      </div>
      {w9Gaps.length ? (
        <Notice tone="warning">
          This vendor needs a W-9 signed in {year}. These payees have open invoices to it without one, so their invoices go without a W-9:{" "}
          {w9Gaps.map((g, i) => (
            <span key={g.userId}>
              {i ? ", " : ""}
              <Link href={`/admin/users/${g.userId}#w9`}>{g.name}</Link> ({g.signedOn ? `signed ${dayText(g.signedOn)}` : "no signature date"})
            </span>
          ))}
          .
        </Notice>
      ) : null}
      {v.paymentHold ? <p className="m-0 text-sm text-danger-ink">On hold: {v.paymentHoldReason}. Future details are locked and closed to sign-ups.</p> : null}
    </Card>
  );
}

/** One vendor's record: contact, payment hold, locations, contracts, deputy notes, payments, restrictions and logins. */
export default async function VendorPage({ params, searchParams }: Readonly<Props>) {
  const actor = await coordinatorActor();
  const { id } = await params;
  // Deactivate opens with the upcoming details to cancel; they are read only when asked.
  const deactivating = (await searchParams).deactivate === "1";
  const data = await withTx(async (tx) => {
    try {
      const s = await getSettings(tx);
      const rec = await vendorRecord(actor, tx, id);
      const upcoming: CancelItem[] | null =
        deactivating && rec.vendor.active
          ? (await vendorUpcomingDetails(actor, tx, id)).map((d) => ({ id: d.id, label: `#${d.number} ${d.title}, ${dateTime(d.startAt)}`, signedUp: d.signedUp, latePay: d.latePay }))
          : null;
      // Which logins set a password: they get no Resend invite, and Change email tells them rather than inviting.
      const withPassword = new Set<string>();
      // Sequential: one transaction.
      for (const l of rec.logins) if (await hasPassword(tx, l.userId)) withPassword.add(l.userId);
      return { rec, upcoming, withPassword, types: await vendorTypeChoices(actor, tx, rec.vendor.typeId), people: await staffDirectory(actor, tx), agencySchedule: s.invoiceSendSchedule, w9s: s.w9Enabled, w9Gaps: s.w9Enabled ? await vendorW9Gaps(actor, tx, id) : [] };
    } catch (e) {
      if (e instanceof NotFoundError) return null;
      throw e;
    }
  });
  if (!data) notFound();
  const { rec } = data;
  const v = rec.vendor;
  const lastHold = rec.holds.find((h) => h.resolvedAt);

  return (
    <div className="flex flex-col gap-4.5">
      <Link href="/coordinate/vendors" className="inline-flex min-h-11 w-fit items-center gap-1 text-sm font-semibold">
        <Icon name="chevronLeft" size={18} />
        Back to vendors
      </Link>
      <VendorCard rec={rec} types={data.types} upcoming={data.upcoming} agencySchedule={data.agencySchedule} w9s={data.w9s} w9Gaps={data.w9Gaps} year={agencyDateParts(new Date()).year} />

      <div className="grid gap-4.5 md:grid-cols-[minmax(0,1fr)_360px] md:items-start md:gap-6">
        <div className="flex min-w-0 flex-col gap-4.5">
          <CountSection title="Locations" count={rec.locations.filter((l) => l.active).length} action={<AddLocation vendorId={v.id} />}>
            {rec.locations.length === 0 ? (
              <Card>
                <p className="m-0 text-sm text-muted">No locations yet.</p>
              </Card>
            ) : (
              <Rows>
                {rec.locations.map((l) => (
                  <Row
                    key={l.id}
                    title={l.name}
                    meta={l.active ? <LocationMeta l={l} /> : "Deactivated, kept for history."}
                    actions={
                      <>
                        {l.active && l.lat === null ? <Chip tone="warning">Check pin</Chip> : null}
                        <LocationActive locationId={l.id} active={l.active} name={l.name} />
                      </>
                    }
                  >
                    {l.active ? <EditLocation location={{ id: l.id, name: l.name, address: l.address ?? "", notes: l.notes ?? "", lat: l.lat, lng: l.lng, source: l.geocodeSource }} /> : null}
                  </Row>
                ))}
              </Rows>
            )}
          </CountSection>

          <CountSection title="Site contacts" id="contacts" count={rec.contacts.filter((c) => c.active).length}>
            <ContactsManager vendorId={v.id} contacts={rec.contacts} staff />
          </CountSection>

          <CountSection title="Contracts and documents" id="documents" action={<AddDocumentLink vendorId={v.id} />}>
            <Card as="div">
              {rec.documents.length === 0 ? (
                <p className="m-0 text-sm text-muted">No contract on file. Details can still be posted.</p>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
                  {rec.documents.map((d) => (
                    <li key={d.id} className="flex flex-col gap-0.5">
                      <span className="flex flex-wrap items-center gap-2 font-semibold">
                        <DocumentLabel d={d} vendorId={v.id} />
                        {d.kind === "contract" ? <Chip>Contract</Chip> : null}
                      </span>
                      <span className="text-sm text-muted">
                        {[d.signedOn ? `Signed ${day(d.signedOn)}` : "", d.expiresOn ? `Expires ${day(d.expiresOn)}` : "", `Added ${dateLabel(d.createdAt)}`].filter(Boolean).join(". ")}.
                      </span>
                      {d.kind === "contract" ? (
                        <RemoveContract
                          from={{ vendorId: v.id, documentId: d.id }}
                          label={d.label}
                          message={`Remove "${d.label}" from ${v.name}? Details with no other contract go back on To-do.${d.fileId ? " The uploaded file itself is kept." : ""}`}
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              <p className="m-0 text-xs text-muted">Reminders go to coordinators 60 and 30 days before a contract expires.</p>
            </Card>
          </CountSection>

          <CountSection title="Deputy notes" count={rec.notes.length}>
            <p className="m-0 -mt-1 text-sm text-muted">Never shown to the vendor.</p>
            {rec.notes.length === 0 ? (
              <Card>
                <p className="m-0 text-sm text-muted">No notes yet.</p>
              </Card>
            ) : (
              <Rows>
                {rec.notes.map((n) => (
                  <Row key={n.id} title={n.body} meta={`${n.locationName ?? "All locations"}. ${n.authorName}, ${dateLabel(n.submittedAt)}.${n.status === "pending" ? " Waiting for review." : ""}`} actions={<NoteTools noteId={n.id} body={n.body} approved={n.status === "approved"} />} />
                ))}
              </Rows>
            )}
          </CountSection>
        </div>

        <div className="flex flex-col gap-4.5">
          <Card>
            <CardTitle>Payments</CardTitle>
            <div className="grid grid-cols-3 gap-2">
              <StatTile label="Overdue" value={dollars(rec.payments.overdueCents)} tone={rec.payments.overdueCents > 0 ? "warning" : "default"} />
              <StatTile label="Waiting" value={dollars(rec.payments.waitingCents)} />
              <StatTile label="Past issues" value={rec.payments.pastIssues} />
            </div>
            <p className="m-0 text-sm text-muted">
              {v.paymentHold ? "On payment hold now." : "No payment hold."} Last hold: {lastHold ? `${dateLabel(lastHold.placedAt)}, resolved ${dateLabel(lastHold.resolvedAt!)}` : "none"}.
            </p>
          </Card>
          <Card>
            <CardTitle>Restricted deputies</CardTitle>
            {rec.restrictions.length === 0 ? (
              <p className="m-0 text-sm text-muted">Nobody is restricted from this vendor.</p>
            ) : (
              <ul className="m-0 flex list-none flex-col divide-y divide-divider p-0">
                {rec.restrictions.map((r) => (
                  <li key={r.id} className="flex items-start justify-between gap-2 py-2.5">
                    <span className="flex flex-col">
                      <span className="font-semibold">{r.userName}</span>
                      <span className="text-sm text-muted">
                        {r.own ? "You are restricted. The reason is kept from you" : r.reason}, {dateLabel(r.createdAt)}.{r.placedBy ? ` Placed by ${r.placedBy}.` : ""}
                      </span>
                    </span>
                    {r.own ? (
                      <span className="text-sm text-muted">Another assistant coordinator, a coordinator or an admin lifts it.</span>
                    ) : (
                      <LiftRestriction restrictionId={r.id} name={r.userName} />
                    )}
                  </li>
                ))}
              </ul>
            )}
            <Restrict vendorId={v.id} people={data.people.filter((p) => p.role === "personnel" || p.role === "assistant_coordinator")} />
            <p className="m-0 text-xs text-muted">Staff only. The vendor and the restricted person are not told the reason.</p>
          </Card>
          <Card>
            <CardTitle>Vendor logins</CardTitle>
            {rec.logins.length === 0 ? (
              <p className="m-0 text-sm text-muted">No logins yet.</p>
            ) : (
              <ul className="m-0 flex list-none flex-col divide-y divide-divider p-0">
                {rec.logins.map((l) => (
                  <li key={l.userId} className="flex flex-col gap-2 py-2.5">
                    <span className="flex flex-col">
                      <span id={`vendor-login-${l.userId}`} className="font-semibold">
                        {l.name}
                      </span>
                      <span className="text-sm text-muted">
                        {l.email}. {l.lastSignInAt ? `Last sign-in ${dateLabel(l.lastSignInAt)}` : notSignedInNote(data.withPassword.has(l.userId))}
                        {l.active ? "" : ", deactivated"}.
                      </span>
                    </span>
                    <VendorLoginTools
                      vendorId={v.id}
                      login={{ userId: l.userId, name: l.name, email: l.email, active: l.active }}
                      labelledBy={`vendor-login-${l.userId}`}
                      canChangeEmail={mayChangeEmail(actor, { id: l.userId, role: "vendor" })}
                      hasPassword={data.withPassword.has(l.userId)}
                      vendorActive={v.active}
                    />
                  </li>
                ))}
              </ul>
            )}
            <AddLogin vendorId={v.id} />
          </Card>
        </div>
      </div>
    </div>
  );
}
