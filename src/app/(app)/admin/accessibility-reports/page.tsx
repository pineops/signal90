import type { Metadata } from "next";
import Link from "next/link";
import { sourceRepoUrl } from "@/lib/project";
import { githubIssueUrl } from "@/domain/accessibility/issue-url";
import { listReports } from "@/domain/accessibility/reports";
import { accessibilityContact, getSettings } from "@/domain/settings/settings";
import { loadShell } from "@/ui/shell/load-shell";
import { withTx } from "@/ui/shell/request";
import { PageTitle } from "../../_personnel/TabLinks";
import { dateTime } from "../../_personnel/format";
import { systemActor } from "../_admin/session";
import { ReportList, type ReportItem } from "./ReportList";

export const metadata: Metadata = { title: "Accessibility reports" };

/**
 * Admins only: problems people reported from the Accessibility page. "Send to developers" opens a new GitHub issue
 * filled in with the page and description, the reporter's and the agency's details taken out; the admin reads it
 * and submits it there, then marks the report sent.
 */
export default async function AccessibilityReportsPage() {
  const actor = await systemActor();
  if ((await loadShell())?.mode === "training") {
    return (
      <div className="flex flex-col gap-4.5">
        <p className="m-0 text-sm">
          <Link href="/admin">Management</Link>
        </p>
        <PageTitle sub="Reports are kept with live data. Leave training to see them.">Accessibility reports</PageTitle>
      </div>
    );
  }
  const { reports, settings } = await withTx(async (tx) => ({ reports: await listReports(actor, tx), settings: await getSettings(tx) }));
  const repo = sourceRepoUrl();
  const agency = [accessibilityContact(settings), settings.agency.email, settings.agency.phone, settings.agency.name, settings.billingReplyToEmail];
  const rows: ReportItem[] = reports.map((r) => ({
    id: r.id,
    status: r.status,
    page: r.page,
    when: dateTime(r.createdAt),
    sentWhen: r.sentAt ? dateTime(r.sentAt) : null,
    description: r.description,
    reporter: r.reporter ? `${r.reporter.name} (${r.reporter.email})` : "a removed account",
    reporterRemoved: !r.reporter,
    // A removed reporter's name is unknown, so it could not be taken out: no draft. No draft either without a GitHub address.
    issueUrl: r.reporter && repo ? githubIssueUrl(r, [r.reporter.name, r.reporter.email, r.reporter.phone ?? "", ...agency], repo) : null,
  }));
  return (
    <div className="flex flex-col gap-4.5">
      <p className="m-0 text-sm">
        <Link href="/admin">Management</Link>
      </p>
      <PageTitle
        sub={`Problems people reported from the Accessibility page. ${repo ? "Send to developers opens a GitHub issue with names, emails and phone numbers taken out. " : ""}Admins only.`}
      >
        Accessibility reports
      </PageTitle>
      <ReportList rows={rows} />
    </div>
  );
}
