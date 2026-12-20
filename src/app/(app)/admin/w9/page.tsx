import type { Metadata } from "next";
import { asc, eq, ne, and } from "drizzle-orm";
import { withTx } from "@/ui/shell/request";
import { users } from "@/db/schema";
import { listQualifications } from "@/domain/jobs/qualifications";
import { listRanks } from "@/domain/ranks/ranks";
import { agencyDayKey } from "@/domain/time/agency-time";
import { listW9Requests, w9RequestDetail } from "@/domain/w9/requests";
import { dayText, pendingW9Reviews } from "@/domain/w9/w9";
import { W9S_OFF, w9Mode } from "@/domain/w9/in-use";
import { lastDownloadFoundNone, storedW9Count, storedW9sNotDownloaded, w9FilesAwaitingRemoval, w9sBlockingDelete } from "@/domain/w9/stored-files";
import { getSettings } from "@/domain/settings/settings";
import { isAgencyStaff } from "@/domain/auth/roles";
import { Card } from "@/ui/components/Card";
import { Chip } from "@/ui/components/Chip";
import { Disclosure } from "@/ui/components/Disclosure";
import { EmptyState } from "@/ui/components/EmptyState";
import { ButtonLink } from "@/ui/components/Button";
import Link from "next/link";
import { PageTitle } from "../../_personnel/TabLinks";
import { dateLabel, dateTime, plural } from "../../_personnel/format";
import { CountSection, Row, Rows } from "../../coordinate/_coordinator/ui";
import { managementActor } from "../_admin/session";
import { RequestForm } from "./RequestForm";
import { W9Mode } from "./W9Mode";
import { ReceivedList } from "./ReceivedList";
import { StoredW9Files } from "./StoredW9Files";
import { REQUEST_ORDER as ORDER, REQUEST_STATUS as STATUS } from "./request-status";
import { uploadedBy } from "../../_shared/w9";

export const metadata: Metadata = { title: "W-9s" };

const OUTSIDE_SUB = "W-9s are kept outside Signal 90. Each W-9 recorded as received, and each record removed, is kept in the audit log.";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * The W-9 choice, W-9s waiting for review, asking people for a new W-9, and every request with who is done, pending,
 * rejected or missing. Kept outside Signal 90, a request's people are ticked as received, the review list shows
 * only while uploads from before the switch still wait, and W-9 files stored before it can be downloaded and deleted.
 * The W-9 choice, its address and the stored files are agency-wide: an assistant coordinator does not see them.
 */
export default async function W9Page({ searchParams }: Readonly<Props>) {
  const actor = await managementActor();
  const sp = await searchParams;
  const person = typeof sp.person === "string" ? sp.person : "";
  const now = new Date();
  const settings = await withTx((tx) => getSettings(tx));
  const mode = w9Mode(settings);
  const agency = isAgencyStaff(actor.role);
  if (mode === "off") {
    return (
      <div className="flex flex-col gap-4.5">
        <p className="m-0 text-sm">
          <Link href="/admin">Management</Link>
        </p>
        <PageTitle>W-9s</PageTitle>
        {agency ? <W9Mode mode="off" email={settings.w9Email} /> : null}
        <EmptyState title={W9S_OFF} />
      </div>
    );
  }
  const showFiles = agency && mode === "outside";
  const data = await withTx(async (tx) => {
    const requests = await listW9Requests(actor, tx, now);
    const people = new Map<string, Awaited<ReturnType<typeof w9RequestDetail>>["people"]>();
    // Sequential: one short read per request in this transaction.
    for (const r of requests) people.set(r.id, (await w9RequestDetail(actor, tx, r.id)).people);
    return {
      pending: await pendingW9Reviews(tx),
      stored: showFiles ? await storedW9Count(tx) : 0,
      blocking: showFiles ? await w9sBlockingDelete(tx) : [],
      notDownloaded: showFiles ? await storedW9sNotDownloaded(tx) : 0,
      awaitingRemoval: showFiles ? await w9FilesAwaitingRemoval(tx) : 0,
      foundNone: showFiles ? await lastDownloadFoundNone(tx) : 0,
      requests,
      people,
      ranks: (await listRanks(tx)).filter((r) => r.active).map((r) => ({ id: r.id, name: r.name })),
      flags: (await listQualifications(actor, tx)).filter((f) => f.active).map((f) => ({ id: f.id, name: f.name })),
      directory: await tx.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.active, true), ne(users.role, "vendor"))).orderBy(asc(users.name)),
    };
  });
  const tomorrow = agencyDayKey(new Date(now.getTime() + 86_400_000));
  const today = agencyDayKey(now);
  const outside = mode === "outside";

  return (
    <div className="flex flex-col gap-4.5">
      <p className="m-0 text-sm">
        <Link href="/admin">Management</Link>
      </p>
      <PageTitle sub={outside ? OUTSIDE_SUB : "Every W-9 is stored encrypted, and every view, approval and rejection is kept in the audit log."}>W-9s</PageTitle>
      {agency ? <W9Mode mode={mode} email={settings.w9Email} /> : null}

      {/* Kept outside, only uploads from before the switch can wait for review: the list shows while any do. */}
      {outside && data.pending.length === 0 ? null : (
        <CountSection title="W-9 to review" count={data.pending.length}>
          {data.pending.length ? (
            <Rows>
              {data.pending.map((w) => (
                <Row
                  key={w.w9Id}
                  title={w.name}
                  href={`/admin/users/${w.userId}#w9`}
                  meta={`Uploaded ${dateTime(w.uploadedAt)}${uploadedBy(w.uploadedByName)}`}
                  actions={
                    <ButtonLink href={`/admin/users/${w.userId}#w9`} size="sm" variant="secondary" aria-label={`Review W-9, ${w.name}`}>
                      Review
                    </ButtonLink>
                  }
                />
              ))}
            </Rows>
          ) : (
            <Card pad={false}>
              <EmptyState title="Nothing to review">New W-9s show up here and on To-do.</EmptyState>
            </Card>
          )}
        </CountSection>
      )}

      {/* Kept outside, W-9 files stored before the switch can be downloaded and then deleted: shown while any are, and
          while any deleted file still waits to be removed from storage. */}
      {showFiles && (data.stored > 0 || data.awaitingRemoval > 0) ? (
        <CountSection title="Stored W-9 files" count={data.stored}>
          <StoredW9Files count={data.stored} blocking={data.blocking} notDownloaded={data.notDownloaded} awaitingRemoval={data.awaitingRemoval} foundNone={data.foundNone} />
        </CountSection>
      ) : null}

      <CountSection title="Ask for a new W-9">
        <Card>
          <p className="m-0 max-w-[70ch] text-sm text-muted">
            Each person asked gets an alert with the due date, then reminders a week before and the day before. Their current W-9 keeps counting until the due date.
          </p>
          <RequestForm ranks={data.ranks} flags={data.flags} people={data.directory} tomorrow={tomorrow} initialPerson={data.directory.some((d) => d.id === person) ? person : ""} outside={outside} />
        </Card>
      </CountSection>

      <CountSection title="Requests" count={data.requests.length}>
        {data.requests.length ? (
          <Rows>
            {data.requests.map((r) => {
              const sorted = [...(data.people.get(r.id) ?? [])].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
              return (
                <Row
                  key={r.id}
                  title={`${r.audienceLabel}, due ${dayText(r.dueOn)}`}
                  meta={[`Asked ${dateLabel(r.requestedAt)} by ${r.requestedByName}.`, `${plural(r.total, "person", "people")}.`, r.note].filter(Boolean).join(" ")}
                  actions={
                    <span className="flex flex-wrap gap-1.5">
                      {r.overdue ? <Chip tone="danger">Past due</Chip> : null}
                      {ORDER.filter((s) => r.counts[s] > 0).map((s) => (
                        <Chip key={s} tone={STATUS[s].tone}>
                          {r.counts[s]} {STATUS[s].label.toLowerCase()}
                        </Chip>
                      ))}
                    </span>
                  }
                >
                  <Disclosure label="Show people" openLabel="Hide people">
                    {outside ? (
                      <ReceivedList requestId={r.id} people={sorted} today={today} />
                    ) : (
                      <ul className="m-0 flex list-none flex-col divide-y divide-divider p-0">
                        {sorted.map((p) => (
                          <li key={p.userId} className="flex items-center justify-between gap-3 py-2 text-sm">
                            <Link href={`/admin/users/${p.userId}#w9`}>{p.name}</Link>
                            <Chip tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Chip>
                          </li>
                        ))}
                      </ul>
                    )}
                  </Disclosure>
                </Row>
              );
            })}
          </Rows>
        ) : (
          <Card pad={false}>
            <EmptyState title="No requests yet">Ask for a new W-9 when the IRS publishes a new revision, or when one is out of date.</EmptyState>
          </Card>
        )}
      </CountSection>
    </div>
  );
}
