"use client";

import { Button } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { Chip } from "@/ui/components/Chip";
import { EmptyState } from "@/ui/components/EmptyState";
import { usePanelFocus } from "@/ui/hooks/use-panel-focus";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { closeReportAction, markReportSentAction } from "./actions";

export type ReportItem = { id: string; status: "new" | "sent" | "closed"; page: string; when: string; sentWhen: string | null; description: string; reporter: string; reporterRemoved: boolean; issueUrl: string | null };

const STATUS = { new: { label: "New", tone: "attention" }, sent: { label: "Sent", tone: "success" }, closed: { label: "Closed", tone: "neutral" } } as const;

function Actions({ r }: Readonly<{ r: ReportItem }>) {
  const sent = useCoordAction();
  const close = useCoordAction();
  // When a button goes with its action (Mark as sent, or every button once closed), focus moves to the Reports heading.
  const { triggerRef: sentRef } = usePanelFocus(false);
  const { triggerRef: closeRef } = usePanelFocus(false);
  if (r.status === "closed") return null;
  return (
    <div className="flex flex-wrap gap-2">
      {r.issueUrl ? (
        <a href={r.issueUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center rounded-md border border-line px-3 text-sm font-semibold">
          Send to developers<span className="sr-only"> (opens GitHub in a new tab)</span>
        </a>
      ) : (
        // With the account gone, its name is unknown and cannot be taken out of the text, so no draft is made.
        <p className="m-0 self-center text-sm text-muted">
          {r.reporterRemoved ? "The reporter's account was removed, so this report can't be sent from here." : "This server has no GitHub address set, so this report can't be sent from here."}
        </p>
      )}
      {r.status === "new" ? (
        <Button ref={sentRef} type="button" size="sm" variant="secondary" busy={sent.busy} onClick={() => sent.run(() => markReportSentAction(r.id))}>
          Mark as sent
        </Button>
      ) : null}
      <Button ref={closeRef} type="button" size="sm" variant="secondary" busy={close.busy} onClick={() => close.run(() => closeReportAction(r.id))}>
        Close
      </Button>
    </div>
  );
}

/** Every accessibility problem report, newest first. */
export function ReportList({ rows }: Readonly<{ rows: ReportItem[] }>) {
  return (
    <Card pad={false} aria-labelledby="reports-title" className="max-w-240">
      <div className="px-4 pt-4 md:px-5.5 md:pt-5.5">
        <CardTitle>
          <span id="reports-title">Reports</span>
        </CardTitle>
      </div>
      {rows.length === 0 ? (
        <div className="p-4 md:p-5.5">
          <EmptyState title="No reports yet">A report shows here when someone sends one from the Accessibility page.</EmptyState>
        </div>
      ) : (
        <ul className="m-0 mt-2 list-none divide-y divide-divider border-t border-divider p-0">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-col gap-2 px-4 py-3.25 md:px-5.5">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-ink">{r.page}</span>
                <Chip tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Chip>
              </span>
              <span className="text-sm text-muted">
                {r.when}, from {r.reporter}
                {r.sentWhen ? `. Sent ${r.sentWhen}` : ""}.
              </span>
              <p className="m-0 max-w-[65ch] whitespace-pre-line">{r.description}</p>
              <Actions r={r} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
