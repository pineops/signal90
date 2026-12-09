"use client";

import { Button } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { Chip } from "@/ui/components/Chip";
import { EmptyState } from "@/ui/components/EmptyState";
import { useCoordAction } from "../../../coordinate/_coordinator/status";
import { liftIpBlockAction } from "../_system/actions";

export type BlockRow = { id: string; address: string; times: number; started: string; left: string; until: string };

const MONO = "[font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace]";

function Lift({ row }: Readonly<{ row: BlockRow }>) {
  const { run, busy } = useCoordAction();
  return (
    <Button type="button" size="sm" variant="secondary" busy={busy} onClick={() => run(() => liftIpBlockAction(row.id))} aria-label={`Lift the block on ${row.address}`}>
      Lift
    </Button>
  );
}

/** The addresses blocked now, newest first. */
export function BlockList({ rows }: Readonly<{ rows: BlockRow[] }>) {
  return (
    <Card pad={false} aria-labelledby="blocks-title" className="max-w-240">
      <div className="flex items-center gap-2 px-4 pt-4 md:px-5.5 md:pt-5.5">
        <CardTitle>
          <span id="blocks-title">Blocked now</span>
        </CardTitle>
        <span className="inline-flex h-5.5 min-w-5.5 items-center justify-center rounded-full bg-accent-soft px-2 text-xs font-semibold text-link" data-numeric>
          {rows.length}
        </span>
      </div>
      {rows.length === 0 ? (
        <div className="p-4 md:p-5.5">
          <EmptyState title="No address is blocked">An address shows here when it is blocked after too many failed sign-ins.</EmptyState>
        </div>
      ) : (
        <ul className="m-0 mt-2 list-none divide-y divide-divider border-t border-divider p-0">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3.25 md:px-5.5">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className={`font-semibold text-ink ${MONO}`}>{r.address}</span>
                  <Chip tone={r.times > 1 ? "danger" : "warning"}>{r.times === 1 ? "Blocked once" : `Blocked ${r.times} times in a row`}</Chip>
                </span>
                <span className="text-sm text-muted">
                  {r.left} left, until {r.until}. Started {r.started}.
                </span>
              </div>
              <Lift row={r} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
