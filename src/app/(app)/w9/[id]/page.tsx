import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { withTx } from "@/ui/shell/request";
import { PERSONNEL_PAGE, recordTitle } from "@/ui/shell/record-title";
import { W9FileDeletedError, w9ForViewer } from "@/domain/w9/w9";
import { Card } from "@/ui/components/Card";
import { EmptyState } from "@/ui/components/EmptyState";
import { PdfViewer } from "@/ui/components/PdfViewer";
import { Icon } from "@/ui/icons";
import { dateLabel } from "../../_personnel/format";
import { personnelActor } from "../../_personnel/session";
import { PageTitle } from "../../_personnel/TabLinks";
import { W9StatusChip } from "../../_shared/w9";
import { w9ViewSrc } from "../../_shared/w9-links";


type Props = { params: Promise<{ id: string }> };

/** Back to the owner's Profile, or for staff to the person's account. */
function backLink(userId: string, name: string, own: boolean): { href: string; label: string } {
  return own ? { href: "/profile#w9", label: "Profile" } : { href: `/admin/users/${userId}#w9`, label: name };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return recordTitle("W-9", PERSONNEL_PAGE, async (actor, tx) => {
    const found = await w9ForViewer(actor, tx, id);
    return found ? `W-9, ${found.name}` : null;
  });
}

/**
 * One W-9 on its own page, for "Open in new tab": the owner, coordinators and admins. It is drawn in the page, never
 * downloaded; viewing it is audited like a download. Anyone else gets the same not-found page as for no such W-9.
 */
export default async function W9Page({ params }: Readonly<Props>) {
  const actor = await personnelActor();
  const { id } = await params;
  const found = await withTx((tx) => w9ForViewer(actor, tx, id)).catch((e: unknown) => {
    // A W-9 whose stored file was deleted (W-9s kept outside Signal 90) says so to those allowed to see it.
    if (e instanceof W9FileDeletedError) return e;
    throw e;
  });
  if (found instanceof W9FileDeletedError) {
    const back = backLink(found.userId, found.name, found.userId === actor.userId);
    return (
      <div className="flex flex-col gap-4.5">
        <p className="m-0 text-sm">
          <Link href={back.href}>{back.label}</Link>
        </p>
        <PageTitle>W-9</PageTitle>
        <Card pad={false}>
          <EmptyState title={found.message}>The W-9 record stays on file.</EmptyState>
        </Card>
      </div>
    );
  }
  if (!found) notFound();
  const { w9, name } = found;
  const own = w9.userId === actor.userId;
  const back = backLink(w9.userId, name, own);
  const download = own ? `/api/v1/me/w9?w9=${w9.id}` : `/api/v1/users/${w9.userId}/w9?w9=${w9.id}`;
  const title = own ? "Your W-9" : `W-9 for ${name}`;
  return (
    <div className="flex flex-col gap-4.5">
      <p className="m-0 text-sm">
        <Link href={back.href}>{back.label}</Link>
      </p>
      <PageTitle sub={`Uploaded ${dateLabel(w9.uploadedAt)}. Every view is kept in the audit log.`}>{title}</PageTitle>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <W9StatusChip status={w9.status} />
          <a href={download} className="inline-flex min-h-11 items-center gap-1 font-semibold" download>
            <Icon name="download" size={16} />
            Download
          </a>
        </div>
        <PdfViewer src={w9ViewSrc(w9.userId, w9.id, own)} title={title} fallback={<>Use Download instead.</>} className="h-[78vh] min-h-96" />
      </Card>
    </div>
  );
}
