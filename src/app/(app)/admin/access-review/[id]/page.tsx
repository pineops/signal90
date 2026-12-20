import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { inArray } from "drizzle-orm";
import { withTx } from "@/ui/shell/request";
import { users } from "@/db/schema";
import { NotFoundError } from "@/domain/errors";
import { accessReviewReport, accessSnapshots, type AccessChanges, type AccessSnapshot } from "@/domain/users/access-review";
import { StatTile } from "@/ui/components/StatTile";
import { Table } from "@/ui/components/Table";
import { PageTitle } from "../../../_personnel/TabLinks";
import { dateLabel } from "../../../_personnel/format";
import { decisionLabel, ROLE_LABEL } from "../../_admin/labels";
import { agencySettingsActor } from "../../_admin/session";
import type { Role } from "@/domain/actor";

export const metadata: Metadata = { title: "Access review report" };

type Props = { params: Promise<{ id: string }> };

/** Every account in one review with the decision, who made it and when. */
export default async function AccessReviewReportPage({ params }: Readonly<Props>) {
  const actor = await agencySettingsActor();
  const { id } = await params;
  const data = await withTx(async (tx) => {
    try {
      const report = await accessReviewReport(actor, tx, id);
      const deciders = [...new Set(report.items.map((i) => i.decidedBy).filter((x): x is string => !!x))];
      const names = new Map(deciders.length ? (await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, deciders))).map((u) => [u.id, u.name]) : []);
      // Decided items show what was confirmed or left; undecided ones show the account as it is now.
      const undecided = report.items.filter((i) => !i.snapshot);
      const byUser = await accessSnapshots(tx, undecided.map((i) => i.userId));
      const current = new Map<string, AccessSnapshot>();
      for (const i of undecided) {
        const snapshot = byUser.get(i.userId);
        if (!snapshot) throw new NotFoundError("User not found.");
        current.set(i.id, snapshot);
      }
      return { report, names, current };
    } catch (e) {
      if (e instanceof NotFoundError) return null;
      throw e;
    }
  });
  if (!data) notFound();
  const { report, names, current } = data;
  const snap = (i: (typeof report.items)[number]) => (i.snapshot as AccessSnapshot | null) ?? current.get(i.id) ?? null;
  const changed = report.items.filter((i) => i.changes);
  const r = report.review;
  const progress = r.completedAt ? `Finished ${dateLabel(r.completedAt)}.` : `Due ${dateLabel(r.dueAt)}, still open.`;
  return (
    <div className="flex flex-col gap-4.5">
      <p className="m-0 text-sm">
        <Link href="/admin/access-review">Access review</Link>
      </p>
      <PageTitle sub={`Started ${dateLabel(r.startedAt)}. ${progress}`}>Access review report</PageTitle>
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        <StatTile label="Kept" value={String(report.counts.keep)} />
        <StatTile label="Changed" value={String(report.counts.change)} />
        {report.counts.needsChange ? <StatTile label="Needs change" value={String(report.counts.needsChange)} /> : null}
        <StatTile label="Turned off" value={String(report.counts.deactivate)} />
        <StatTile label="Not decided" value={String(report.counts.pending)} tone={report.counts.pending ? "warning" : undefined} />
      </div>
      <Table
        caption="Accounts"
        rows={report.items}
        rowKey={(i) => i.id}
        columns={[
          { header: "Person", render: (i) => <span className="flex flex-col"><span className="font-medium">{i.userName}</span><span className="text-sm text-muted">{i.userEmail}</span></span> },
          { header: "Role", render: (i) => ROLE_LABEL[(snap(i)?.role ?? i.userRole) as Role] ?? i.userRole },
          { header: "Rank", render: (i) => (i.userRole === "vendor" ? "" : (snap(i)?.rank ?? "No rank")) },
          { header: "Special flags", render: (i) => (i.userRole === "vendor" ? "" : snap(i)?.flags.join(", ") || "None") },
          { header: "Decision", render: (i) => decisionLabel(i) },
          { header: "Note", render: (i) => i.note ?? "" },
          { header: "Decided by", render: (i) => (i.decidedBy ? (names.get(i.decidedBy) ?? "") : "") },
          { header: "When", render: (i) => (i.decidedAt ? dateLabel(i.decidedAt) : "") },
        ]}
      />
      {changed.length ? (
        <Table
          caption="Changes made during the review"
          rows={changed}
          rowKey={(i) => i.id}
          columns={[
            { header: "Person", render: (i) => i.userName },
            { header: "Before", render: (i) => describe((i.changes as AccessChanges).before) },
            { header: "After", render: (i) => describe((i.changes as AccessChanges).after) },
            { header: "Reason", render: (i) => i.note ?? "" },
          ]}
        />
      ) : null}
    </div>
  );
}

/** "Personnel, Deputy Sheriff. Flags: K9, Motors" */
function describe(s: AccessSnapshot): string {
  return `${ROLE_LABEL[s.role as Role] ?? s.role}, ${s.rank ?? "No rank"}. Flags: ${s.flags.join(", ") || "none"}`;
}
