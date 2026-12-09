"use client";

import Link from "next/link";
import { useState } from "react";
import type { BlockingW9 } from "@/domain/w9/stored-files";
import { Button } from "@/ui/components/Button";
import { Card } from "@/ui/components/Card";
import { usePanelFocus } from "@/ui/hooks/use-panel-focus";
import { Icon } from "@/ui/icons";
import { plural } from "../../_personnel/format";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { deleteStoredW9FilesAction } from "../_admin/actions";
import { ConfirmPanel } from "../_admin/ConfirmPanel";

function confirmText(count: number): string {
  if (count === 1) return "Delete 1 W-9 file from the server? It cannot be brought back. Download it first if you need a copy. The W-9 record stays on file.";
  return `Delete ${count} W-9 files from the server? They cannot be brought back. Download them first if you need copies. The W-9 records stay on file.`;
}

/**
 * W-9s kept outside Signal 90, while W-9 files from before the switch are still stored: download them all as one zip,
 * then delete them from the server. The confirmation replaces the Delete button: focus moves into it, and back to the
 * button on Cancel. Once deleted, this part of the page goes with the refresh and focus goes to the page's heading.
 */
export function StoredW9Files({ count, blocking }: Readonly<{ count: number; blocking: BlockingW9[] }>) {
  const [open, setOpen] = useState(false);
  const { run, busy } = useCoordAction();
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(open);
  const files = plural(count, "W-9 file");
  return (
    <Card>
      <div className="flex flex-col gap-3">
        <p className="m-0 max-w-[70ch] text-sm text-muted">
          {files} from before W-9s were kept outside Signal 90 {count === 1 ? "is" : "are"} still stored. If you need copies, download before you delete. The W-9 records
          stay on file. Every file downloaded is kept in the audit log.
        </p>
        {blocking.length ? (
          <div className="flex flex-col gap-1.5 rounded-md border border-line p-3">
            <h3 id="w9-delete-waits" className="m-0 text-sm font-semibold">
              Waiting for review before the files can be deleted
            </h3>
            <p className="m-0 text-sm text-muted">Approve or reject each one on the person&apos;s account. People no longer active are listed too.</p>
            <ul aria-labelledby="w9-delete-waits" className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
              {blocking.map((b) => (
                <li key={b.w9Id}>
                  <Link href={`/admin/users/${b.userId}#w9`}>
                    Review W-9, {b.name}
                    {b.active ? "" : " (inactive)"}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/api/v1/w9/files"
            data-button-link
            className="inline-flex h-11 items-center gap-2 rounded-md border border-line bg-surface px-4 font-semibold text-ink no-underline hover:bg-subtle hover:text-ink"
            download
          >
            <Icon name="download" size={16} />
            Download all W-9s
          </a>
          {open ? null : (
            <Button ref={triggerRef} variant="secondary" onClick={() => setOpen(true)}>
              Delete stored W-9 files
            </Button>
          )}
        </div>
        {open ? (
          <ConfirmPanel
            ref={panelRef}
            label="Delete stored W-9 files"
            message={confirmText(count)}
            confirm="Delete W-9 files"
            busy={busy}
            onConfirm={() => run(() => deleteStoredW9FilesAction())}
            onCancel={() => setOpen(false)}
          />
        ) : null}
      </div>
    </Card>
  );
}
