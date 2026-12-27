import type { Metadata } from "next";
import Link from "next/link";
import { FILE_LIST_LIMIT, listStoredFiles, type FileCategory, type FileUse } from "@/domain/files/cleanup";
import { jobHref } from "@/domain/links";
import { agencyDateOnly, agencyDayKey } from "@/domain/time/agency-time";
import { withTx } from "@/ui/shell/request";
import { Button } from "@/ui/components/Button";
import { Card } from "@/ui/components/Card";
import { EmptyState } from "@/ui/components/EmptyState";
import { FormField, Input, Select } from "@/ui/components/FormField";
import { PageTitle } from "../../_personnel/TabLinks";
import { dateLabel, plural } from "../../_personnel/format";
import { agencySettingsActor } from "../_admin/session";
import { FilesTable, type FileRowView } from "./FilesTable";
import { sizeText } from "./size";

export const metadata: Metadata = { title: "Files" };

const TYPES: Record<FileCategory, string> = {
  document: "Document for deputies",
  contract: "Detail contract",
  vendor: "Vendor contract or document",
  ops_plan: "Ops plan",
  unused: "Not used anywhere",
};

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

function useText(u: FileUse): { text: string; href: string | null } {
  if (u.kind === "vendor") return { text: `${u.vendorName}: ${u.label}`, href: `/coordinate/vendors/${u.vendorId}#documents` };
  if (u.kind === "ops_plan_library") return { text: `Ops plan library: ${u.label}`, href: null };
  return { text: `#${u.number} ${u.title}`, href: jobHref(u, u.kind === "document" || u.kind === "contract" ? "?tab=manage#attachments" : "?tab=manage") };
}

/** Three years before today, the usual "no longer needed" line, as a date input value. */
function yearsAgo(n: number): string {
  const [y, m, d] = agencyDayKey(new Date()).split("-");
  return `${Number(y) - n}-${m}-${d}`;
}

/**
 * Management, Files: stored files with where each is used and when it was last used, so coordinators and admins can
 * delete what is no longer needed (owner decision 2026-12-06), contracts excepted (2026-12-26). W-9s and the agency logo
 * in use are never listed.
 */
export default async function FilesPage({ searchParams }: Readonly<Props>) {
  const actor = await agencySettingsActor();
  const sp = await searchParams;
  const type = one(sp.type) as FileCategory | "";
  const before = /^\d{4}-\d{2}-\d{2}$/.test(one(sp.before)) ? one(sp.before) : "";
  const sort = one(sp.sort) === "largest" ? "largest" : "oldest";
  const category = type && type in TYPES ? type : undefined;
  const data = await withTx((tx) => listStoredFiles(actor, tx, { category, usedBefore: (before && agencyDateOnly(before)) || undefined, sort }));
  const rows: FileRowView[] = data.files.map((f) => ({
    id: f.id,
    filename: f.filename,
    size: f.size,
    type: TYPES[f.category],
    pdf: f.contentType === "application/pdf",
    uploaded: f.uploadedBy ? `${dateLabel(f.uploadedAt)} by ${f.uploadedBy}` : dateLabel(f.uploadedAt),
    lastUsed: dateLabel(f.lastUsed),
    uses: f.uses.map(useText),
    contract: f.contract,
    protected: f.protected,
  }));
  const threeYears = yearsAgo(3);
  return (
    <div className="flex flex-col gap-4.5">
      <p className="m-0 text-sm">
        <Link href="/admin">Management</Link>
      </p>
      <PageTitle sub="Files kept on the server: documents for deputies, contracts and ops plans. Delete those no longer needed, such as a site map once your retention period has passed. Contracts are kept: if one was added by mistake, remove it from its detail or vendor first. W-9s and the agency logo are not listed.">
        Files
      </PageTitle>
      <Card>
        <form method="get" action="/admin/files" aria-label="Filter files" className="grid items-end gap-3 sm:grid-cols-[repeat(3,minmax(0,1fr))_auto]">
          <FormField label="Type">
            <Select name="type" defaultValue={category ?? ""}>
              <option value="">All types</option>
              {Object.entries(TYPES).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="Last used before" hint="Blank shows every date.">
            <Input type="date" name="before" defaultValue={before} />
          </FormField>
          <FormField label="Sort">
            <Select name="sort" defaultValue={sort}>
              <option value="oldest">Last used, oldest first</option>
              <option value="largest">Largest first</option>
            </Select>
          </FormField>
          <Button type="submit" variant="secondary">
            Show
          </Button>
        </form>
        <p className="m-0 text-sm">
          <Link href={`/admin/files?before=${threeYears}`}>Last used more than 3 years ago</Link>
          {" · "}
          <Link href="/admin/files?type=unused">Not used anywhere</Link>
          {" · "}
          <Link href="/admin/files">Show all</Link>
        </p>
      </Card>
      <Card>
        <p className="m-0 text-sm font-semibold" data-numeric>
          {plural(data.total, "file")}, {sizeText(data.totalBytes)} in all
          {data.total > FILE_LIST_LIMIT ? `. The first ${FILE_LIST_LIMIT} are shown; narrow the list to see the rest.` : "."}
        </p>
        {rows.length ? <FilesTable rows={rows} /> : <EmptyState title="No files match." />}
      </Card>
    </div>
  );
}
