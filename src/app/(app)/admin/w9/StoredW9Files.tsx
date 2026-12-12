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
  if (count === 1) return "Delete 1 W-9 file from the server? It cannot be brought back. Keep the downloaded zip safe. The W-9 record stays on file.";
  return `Delete ${count} W-9 files from the server? They cannot be brought back. Keep the downloaded zip safe. The W-9 records stay on file.`;
}

const isAre = (n: number) => (n === 1 ? "is" : "are");

type Props = Readonly<{
  count: number;
  blocking: BlockingW9[];
  /** Stored files no finished Download all W-9s holds yet: the delete is refused until one does. */
  notDownloaded: number;
  /** Deleted W-9 files whose stored object still waits to be removed. */
  awaitingRemoval: number;
  /** When the newest download found none of the stored files in storage (it does not count): how many it missed. */
  foundNone: number;
}>;

/**
 * W-9s kept outside Signal 90, while W-9 files from before the switch are still stored: download them all as one zip,
 * then delete them from the server (refused until a finished download holds every one). The confirmation replaces the
 * Delete button: focus moves into it, and back to the button on Cancel. Once deleted, the download and delete go with
 * the refresh and focus goes to the page's heading; a note stays while any deleted file waits to be removed.
 */
export function StoredW9Files({ count, blocking, notDownloaded, awaitingRemoval, foundNone }: Props) {
  const [open, setOpen] = useState(false);
  const [zipChecked, setZipChecked] = useState(false);
  const { run, busy } = useCoordAction();
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(open);
  const files = plural(count, "W-9 file");
  const waiting = awaitingRemoval ? (
    <p className="m-0 max-w-[70ch] text-sm text-muted">
      {plural(awaitingRemoval, "deleted W-9 file")} {isAre(awaitingRemoval)} still waiting to be removed from storage. Signal 90 keeps trying, at least once a day. This
      note goes once every one is removed.
    </p>
  ) : null;
  if (count === 0) return <Card>{waiting}</Card>;
  return (
    <Card>
      <div className="flex flex-col gap-3">
        <p className="m-0 max-w-[70ch] text-sm text-muted">
          {files} from before W-9s were kept outside Signal 90 {isAre(count)} still stored. Download them all, then delete them. The W-9 records stay on file. Every
          file downloaded is kept in the audit log.
        </p>
        {foundNone ? (
          <p className="m-0 max-w-[70ch] text-sm font-semibold">
            {`The last Download all W-9s found none of the ${plural(foundNone, "stored file")} in storage, so it does not count. Check the storage settings (the S3 bucket and endpoint, or the files folder) before you delete anything.`}
          </p>
        ) : null}
        {notDownloaded ? (
          <p className="m-0 max-w-[70ch] text-sm">
            {plural(notDownloaded, "stored file")} {isAre(notDownloaded)} not in a finished download yet. Download all W-9s and let the download finish before you delete.
          </p>
        ) : null}
        {waiting}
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
            onConfirm={() => run(() => deleteStoredW9FilesAction({ zipChecked }))}
            onCancel={() => setOpen(false)}
          >
            {/* The server cannot tell whether the browser saved the zip, so the person says they checked it. */}
            <label className="flex items-start gap-2 text-sm text-danger-ink">
              <input type="checkbox" className="mt-0.5 size-4.5 shrink-0 accent-accent" required checked={zipChecked} onChange={(e) => setZipChecked(e.target.checked)} />
              <span>I opened the downloaded zip and it holds the W-9 files.</span>
            </label>
          </ConfirmPanel>
        ) : null}
      </div>
    </Card>
  );
}
