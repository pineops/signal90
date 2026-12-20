import { agencyDayKey } from "@/domain/time/agency-time";
import type { W9Mode } from "@/domain/w9/in-use";
import type { W9HistoryRow } from "@/domain/w9/w9";
import { ActionLink } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { Disclosure } from "@/ui/components/Disclosure";
import { Icon } from "@/ui/icons";
import { OwnRequestNote } from "../../coordinate/_coordinator/ui";
import { dateLabel } from "../../_personnel/format";
import { signedText, w9HasFile, w9OriginText, W9StatusChip } from "../../_shared/w9";
import { W9ReviewViewer, W9View } from "../../_shared/W9View";
import { W9Upload } from "../../profile/forms";
import { W9Review } from "./W9Review";
import { RemoveReceived, W9Received } from "./W9Received";

/** "Not approved: Line 2 missing", or for a W-9 recorded as received by mistake, "Record removed: Wrong person". */
const rejectedText = (w: W9HistoryRow) => `${w.source === "received" ? "Record removed" : "Not approved"}: ${w.rejectReason}`;

/** "Signed Jan 15, 2026. Approved by Casey Oakes." A W-9 recorded as received names who recorded it already. */
function approvedText(w: W9HistoryRow): string {
  if (w.source === "received") return `${signedText(w)}.`;
  const by = w.reviewedByName ? ` by ${w.reviewedByName}` : "";
  return `${signedText(w)}. Approved${by}.`;
}

type Person = { id: string; name: string; active: boolean };

/** The current W-9: who uploaded or recorded it, its review, and the file when there is one. */
function LatestW9({ u, latest, own }: Readonly<{ u: Person; latest: W9HistoryRow; own: boolean }>) {
  const file = w9HasFile(latest);
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="m-0 flex flex-wrap items-center gap-x-3">
        {w9OriginText(latest, latest.uploadedByName)}.
        {file ? (
          <a href={`/api/v1/users/${u.id}/w9`} className="inline-flex min-h-11 items-center gap-1 font-semibold" download>
            <Icon name="download" size={16} />
            Download
            <span className="sr-only">, logged under your name</span>
          </a>
        ) : null}
      </p>
      {latest.status === "approved" ? <p className="m-0 text-muted">{approvedText(latest)}</p> : null}
      {latest.status === "rejected" ? <p className="m-0 text-danger-ink">{rejectedText(latest)}</p> : null}
      {latest.fileDeleted ? <p className="m-0 text-muted">File deleted</p> : null}
      {file ? <p className="m-0 text-xs text-muted">Every view and download is kept in the audit log. W-9s hold Social Security numbers.</p> : null}
      {file && latest.status !== "pending" ? <W9View userId={u.id} w9Id={latest.id} title={`W-9 for ${u.name}`} /> : null}
      {!own && latest.source === "received" && latest.status === "approved" ? <RemoveReceived key={latest.id} w9Id={latest.id} name={u.name} /> : null}
    </div>
  );
}

/** The W-9s before the current one, each with its review, and View while its file is stored. */
function EarlierW9s({ u, older, own }: Readonly<{ u: Person; older: W9HistoryRow[]; own: boolean }>) {
  return (
    <Disclosure label={`Earlier W-9s (${older.length})`} openLabel="Hide earlier W-9s">
      <ul className="m-0 flex list-none flex-col divide-y divide-divider p-0">
        {older.map((h) => (
          <li key={h.id} className="flex flex-col gap-1 py-2 text-sm">
            <span className="flex flex-wrap items-center gap-2">
              <W9StatusChip status={h.status} source={h.source} />
              {w9OriginText(h, h.uploadedByName)}
            </span>
            <span className="text-muted">
              {h.status === "rejected" ? rejectedText(h) : null}
              {h.status === "approved" ? signedText(h) : null}
            </span>
            {h.fileDeleted ? <span className="text-muted">File deleted</span> : null}
            {w9HasFile(h) ? <W9View userId={u.id} w9Id={h.id} label="View this W-9" title={`W-9 for ${u.name}, uploaded ${dateLabel(h.uploadedAt)}`} /> : null}
            {/* An earlier record still on file (a later one was removed) still counts, so it can be removed too. */}
            {!own && h.source === "received" && h.status === "approved" ? <RemoveReceived key={h.id} w9Id={h.id} name={u.name} /> : null}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

/**
 * The person's W-9s, newest first: review the latest while it is pending, download or view one that has a file
 * (logged), and upload one for them. Kept outside Signal 90, staff record a W-9 as received instead of uploading, and
 * can remove a received record that is on file with a reason. On an assistant coordinator's `own` page someone else
 * reviews and records it (owner decision 10).
 */
export function W9Card({ user: u, history, today, mode, own = false }: Readonly<{ user: Person; history: W9HistoryRow[]; today: string; mode: W9Mode; own?: boolean }>) {
  const [latest, ...older] = history;
  const outside = mode === "outside";
  return (
    <Card id="w9" className="scroll-mt-24">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>W-9</CardTitle>
        {latest ? <W9StatusChip status={latest.status} source={latest.source} /> : null}
      </div>
      {latest ? (
        <LatestW9 u={u} latest={latest} own={own} />
      ) : (
        <p className="m-0 text-sm text-muted">No W-9 on file. They cannot sign up for details until one is {outside ? "recorded as received" : "approved"}.</p>
      )}
      {latest?.status === "pending" ? (
        // The form beside the decision: the W-9 on the left, Approve and Reject on the right (stacked on a phone).
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,20rem)]">
          <W9ReviewViewer userId={u.id} w9Id={latest.id} title={`W-9 for ${u.name}, waiting for review`} />
          {own ? (
            <OwnRequestNote text="Another coordinator or assistant coordinator reviews your W-9." />
          ) : (
            <W9Review key={latest.id} w9Id={latest.id} name={u.name} today={today} uploadedOn={agencyDayKey(latest.uploadedAt)} w9Mode={mode} />
          )}
        </div>
      ) : null}
      {older.length ? <EarlierW9s u={u} older={older} own={own} /> : null}
      {u.active && outside && !own ? <W9Received userId={u.id} name={u.name} today={today} /> : null}
      {u.active && outside && own ? <OwnRequestNote text="Another coordinator or assistant coordinator records your W-9." /> : null}
      {u.active && !outside ? <W9Upload hasW9={history.length > 0} url={`/api/v1/users/${u.id}/w9`} forName={u.name} /> : null}
      {u.active ? <ActionLink href={`/admin/w9?person=${u.id}`}>Ask {u.name} for a new W-9</ActionLink> : null}
    </Card>
  );
}
