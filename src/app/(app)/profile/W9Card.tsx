import type { W9Lock, W9Request } from "@/domain/w9/requests";
import type { W9Mode } from "@/domain/w9/in-use";
import { dayText, type ApprovedW9, type W9Row } from "@/domain/w9/w9";
import { Card, CardTitle } from "@/ui/components/Card";
import { Notice } from "@/ui/components/Notice";
import { Icon } from "@/ui/icons";
import { dateLabel } from "../_personnel/format";
import { signedText, w9HasFile, w9OriginText, W9StatusChip } from "../_shared/w9";
import { W9View } from "../_shared/W9View";
import { W9Upload } from "./forms";

/** The IRS's current blank Form W-9 (owner decision 2026-12-06). */
const IRS_W9_URL = "https://www.irs.gov/pub/irs-pdf/fw9.pdf";

export type ProfileW9Data = { latest: (W9Row & { fileDeleted: boolean }) | null; approved: ApprovedW9 | null; requests: W9Request[]; lock: W9Lock };

/** The link to the IRS's blank form, with what to send: page 1 only. */
function BlankForm({ verb }: Readonly<{ verb: "upload" | "send" }>) {
  return (
    <div className="flex flex-col gap-1 border-t border-divider pt-3 text-sm">
      <a href={IRS_W9_URL} target="_blank" rel="noreferrer noopener" className="inline-flex min-h-11 w-fit items-center gap-1 font-semibold">
        <Icon name="download" size={16} />
        Download W-9
        <span className="sr-only">, the blank form from the IRS, opens in a new tab</span>
      </a>
      <p className="m-0 max-w-[70ch] text-muted">
        The blank form comes from the IRS website. Please {verb} only page 1, completed and signed. Pages 2 through 6 are IRS instructions and do not need to be submitted.
      </p>
    </div>
  );
}

/**
 * A rejected upload ("Not approved") or a received record removed by mistake, with its reason. With `upload`, what to
 * upload below: a corrected W-9, or the W-9 again.
 */
function RejectedNotice({ w9, upload }: Readonly<{ w9: ProfileW9Data["latest"]; upload: boolean }>) {
  if (w9?.status !== "rejected") return null;
  const received = w9.source === "received";
  const next = received ? " Upload your W-9 below." : " Upload a corrected W-9 below.";
  return <Notice tone="danger">{`${received ? "Your W-9 record was removed" : "Not approved"}: ${w9.rejectReason}.${upload ? next : ""}`}</Notice>;
}

/** The current W-9: when it came, its review, and the file when there is one. */
function LatestUpload({ latest, approved }: Readonly<{ latest: NonNullable<ProfileW9Data["latest"]>; approved: ApprovedW9 | null }>) {
  const file = w9HasFile(latest);
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="m-0 flex flex-wrap items-center gap-x-3">
        {w9OriginText(latest, null)}.
        {file ? (
          <a href="/api/v1/me/w9" className="inline-flex min-h-11 items-center gap-1 font-semibold" download>
            <Icon name="download" size={16} />
            Download
          </a>
        ) : null}
      </p>
      {latest.status === "approved" ? <p className="m-0 text-muted">{signedText(latest)}.</p> : null}
      {latest.status === "pending" ? <p className="m-0 text-muted">The extra duty office reviews it before it can go with an invoice.</p> : null}
      <RejectedNotice w9={latest} upload />
      {latest.status !== "approved" && approved ? <p className="m-0 text-muted">Until then your approved W-9 from {dateLabel(approved.uploadedAt)} is used. {signedText(approved)}.</p> : null}
      {approved && !approved.hasFile && latest.status !== "pending" ? <p className="m-0 text-muted">Signal 90 has no copy of this W-9, so it cannot go with an invoice. Upload a new one below to attach it.</p> : null}
      {file ? <W9View userId={latest.userId} w9Id={latest.id} own title="Your W-9" /> : null}
    </div>
  );
}

/** The W-9 on file and its review, with download and upload. A newer upload waiting for review does not replace an approved one. */
function UploadedW9Card({ w9 }: Readonly<{ w9: ProfileW9Data }>) {
  const { latest, approved, requests, lock } = w9;
  return (
    <Card id="w9" className="scroll-mt-24">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>W-9</CardTitle>
        {latest ? <W9StatusChip status={latest.status} source={latest.source} /> : null}
      </div>
      {latest ? (
        <LatestUpload latest={latest} approved={approved} />
      ) : (
        <p className="m-0 text-sm text-muted">No W-9 on file. You need an approved W-9 to sign up for details, and vendors often need one with your first invoice.</p>
      )}
      {requests.map((r) => (
        <Notice key={r.id} tone="warning">
          A new W-9 is due {dayText(r.dueOn)}.{r.note ? ` ${r.note}.` : ""} Upload it below; it has to be approved before then or sign-ups lock.
        </Notice>
      ))}
      {lock.locked ? <Notice tone="danger">{lock.message}.</Notice> : null}
      <BlankForm verb="upload" />
      <W9Upload hasW9={latest !== null} />
    </Card>
  );
}

/**
 * Kept outside Signal 90: where to send the W-9, and whether one is on file with its signed date. No upload. A record
 * removed by mistake shows its reason; an upload from before the switch still waits for review.
 */
function OutsideW9Card({ w9, email }: Readonly<{ w9: ProfileW9Data; email: string }>) {
  const { latest, approved, requests, lock } = w9;
  const signed = approved?.signedOn ? `signed ${dayText(approved.signedOn)}` : "signature date unknown";
  return (
    <Card id="w9" className="scroll-mt-24">
      <CardTitle>W-9</CardTitle>
      <p className="m-0 text-sm font-semibold">{approved ? `On file, ${signed}.` : "Not on file."}</p>
      <p className="m-0 max-w-[70ch] text-sm">
        Send your W-9 to <a href={`mailto:${email}`}>{email}</a>. Your coordinator records it when it arrives.
      </p>
      {latest?.status === "pending" ? <p className="m-0 text-sm text-muted">The W-9 you uploaded earlier is waiting for review.</p> : null}
      <RejectedNotice w9={latest} upload={false} />
      {requests.map((r) => (
        <Notice key={r.id} tone="warning">
          A new W-9 is due {dayText(r.dueOn)}.{r.note ? ` ${r.note}.` : ""} Send it to {email}; it has to be on file before then or sign-ups lock.
        </Notice>
      ))}
      {lock.locked ? <Notice tone="danger">{lock.message}.</Notice> : null}
      <BlankForm verb="send" />
    </Card>
  );
}

/** The Profile's W-9 section: none while W-9s are off. */
export function ProfileW9({ mode, email, w9 }: Readonly<{ mode: W9Mode; email: string; w9: ProfileW9Data }>) {
  if (mode === "off") return null;
  return mode === "outside" ? <OutsideW9Card w9={w9} email={email} /> : <UploadedW9Card w9={w9} />;
}
