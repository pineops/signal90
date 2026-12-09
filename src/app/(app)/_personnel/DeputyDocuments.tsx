import { Icon } from "@/ui/icons";
import { RemoveDeputyDocument } from "./DeputyDocumentActions";

type Doc = { id: string; label: string; url: string | null; fileId: string | null };

/** One document for deputies: a file to download, or a link. */
export function DeputyDocumentLink({ jobId, d }: Readonly<{ jobId: string; d: Doc }>) {
  if (d.url)
    return (
      <a href={d.url} target="_blank" rel="noreferrer noopener" className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold">
        {d.label}
        <span className="sr-only">, opens in a new tab</span>
        <Icon name="external" size={16} />
      </a>
    );
  return (
    <a href={`/api/v1/jobs/${jobId}/attachments/${d.id}/file`} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold" download>
      {d.label}
      <span className="sr-only">, download</span>
      <Icon name="download" size={16} />
    </a>
  );
}

/** The detail's documents for deputies, each with Remove for those who may edit them. */
export function DeputyDocumentList({ jobId, docs, canRemove }: Readonly<{ jobId: string; docs: Doc[]; canRemove: boolean }>) {
  if (docs.length === 0) return <p className="m-0 text-sm text-muted">None on this detail.</p>;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {docs.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center gap-2">
          <DeputyDocumentLink jobId={jobId} d={d} />
          {canRemove ? <RemoveDeputyDocument jobId={jobId} attachmentId={d.id} label={d.label} /> : null}
        </li>
      ))}
    </ul>
  );
}
