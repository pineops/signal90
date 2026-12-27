"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { Chip } from "@/ui/components/Chip";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { plural } from "../../_personnel/format";
import { deleteFilesAction } from "./actions";
import { sizeText } from "./size";

export type FileRowView = {
  id: string;
  filename: string;
  size: number;
  type: string;
  uploaded: string;
  lastUsed: string;
  uses: Array<{ text: string; href: string | null }>;
  contract: boolean;
  protected: boolean;
  /** Opens in the app's PDF viewer page rather than straight from the file route. */
  pdf: boolean;
};

const box = "size-4.5 accent-accent";

/** The listed files with checkboxes, and Delete with a confirmation that names the count and the space freed. */
export function FilesTable({ rows }: Readonly<{ rows: FileRowView[] }>) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const { run, busy } = useCoordAction();
  const choosable = rows.filter((r) => !r.protected);
  const chosen = rows.filter((r) => picked.has(r.id));
  const bytes = chosen.reduce((n, r) => n + r.size, 0);
  const allPicked = choosable.length > 0 && choosable.every((r) => picked.has(r.id));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
    setConfirming(false);
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            className={box}
            checked={allPicked}
            disabled={choosable.length === 0}
            onChange={(e) => {
              setPicked(e.target.checked ? new Set(choosable.map((r) => r.id)) : new Set());
              setConfirming(false);
            }}
          />
          <span>Select all shown</span>
        </label>
        <span className="text-sm text-muted" data-numeric>
          {chosen.length ? `${plural(chosen.length, "file")} selected, ${sizeText(bytes)}` : "None selected"}
        </span>
        <Button variant="danger" size="sm" disabled={chosen.length === 0} onClick={() => setConfirming(true)}>
          Delete selected
        </Button>
      </div>
      {confirming && chosen.length ? (
        <div role="alertdialog" aria-labelledby="delete-files-title" className="flex flex-col gap-2 rounded-md border border-danger-line bg-danger-soft p-3">
          <p id="delete-files-title" className="m-0 font-semibold text-danger-ink">
            Delete {plural(chosen.length, "file")} ({sizeText(bytes)}) for good?
          </p>
          <p className="m-0 text-sm">
            They are removed from the server and from every detail and vendor that uses them. This cannot be undone. The audit log keeps who deleted them and when.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="danger"
              size="sm"
              busy={busy}
              onClick={() =>
                run(
                  () => deleteFilesAction(chosen.map((r) => r.id)),
                  () => {
                    setPicked(new Set());
                    setConfirming(false);
                  },
                )
              }
            >
              Delete for good
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      <ul aria-label="Files" className="m-0 flex list-none flex-col divide-y divide-divider p-0">
        {rows.map((r) => (
          <li key={r.id} className="flex items-start gap-3 py-3">
            <input
              type="checkbox"
              className={`${box} mt-1 shrink-0`}
              aria-label={`Select ${r.filename}`}
              checked={picked.has(r.id)}
              disabled={r.protected}
              onChange={(e) => toggle(r.id, e.target.checked)}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <a href={r.pdf ? `/admin/files/${r.id}` : `/api/v1/files/${r.id}`} target="_blank" rel="noopener" className="font-semibold break-all">
                  {r.filename}
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
                <Chip>{r.type}</Chip>
                {r.contract ? <Chip>Contract, kept</Chip> : null}
                {r.protected && !r.contract ? <Chip tone="warning">On an upcoming detail</Chip> : null}
              </div>
              <p className="m-0 text-sm text-muted">
                {r.uses.length === 0
                  ? "Not used anywhere."
                  : r.uses.map((u, i) => (
                      <span key={`${u.href ?? ""}|${u.text}`}>
                        {i > 0 ? "; " : ""}
                        {u.href ? <Link href={u.href}>{u.text}</Link> : u.text}
                      </span>
                    ))}
              </p>
              <p className="m-0 text-sm text-muted" data-numeric>
                Last used {r.lastUsed}. Uploaded {r.uploaded}. {sizeText(r.size)}.
              </p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
