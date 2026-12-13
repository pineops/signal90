"use client";

import Link from "next/link";
import { useState } from "react";
import type { KeepPlan } from "@/domain/users/access-review";
import { Button } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { Chip } from "@/ui/components/Chip";
import { Notice } from "@/ui/components/Notice";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { keepItemsAction, planKeepAction } from "../_admin/actions";
import { DecideItem, type EditableAccess } from "./ReviewActions";

export type ReviewRow = {
  itemId: string;
  userId: string;
  name: string;
  email: string;
  roleLabel: string;
  vendor: boolean;
  rankName: string | null;
  flags: Array<{ id: string; name: string }>;
  lastSignIn: string;
  canDeactivate: boolean;
  access?: EditableAccess;
};

const box = "size-4.5 shrink-0 accent-accent";

/** The Keep confirm step: the count, and each account left out with a second checkbox to include it on purpose. */
function KeepConfirm({ ids, plan, onDone }: Readonly<{ ids: string[]; plan: KeepPlan; onDone: () => void }>) {
  const [include, setInclude] = useState<Set<string>>(new Set());
  const { run, busy } = useCoordAction();
  const total = plan.keep.length + include.size;
  return (
    <Card tone="accent" as="div">
      <CardTitle>Keep {total === 1 ? "1 account" : `${total} accounts`}</CardTitle>
      <p className="m-0 text-sm">Each account gets its own Keep decision, with its role, rank and special flags as shown, in the review report and the audit log.</p>
      {plan.excluded.length ? (
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
          <legend className="mb-1 text-sm font-semibold">Left out ({plan.excluded.length}). Tick any to keep them anyway.</legend>
          <p className="m-0 mb-1 max-w-[65ch] text-sm text-muted">
            Keeping many at once leaves out accounts that need a closer look: accounts that never signed in, accounts with no sign-in in 90 days or more, and
            admin accounts when a coordinator reviews. An account nobody uses is an easy way in for someone who should not have access. Tick one only if you know it is
            still needed, for example a new deputy who has not signed in yet. Ticked accounts are kept and recorded the same way as the others.
          </p>
          {plan.excluded.map((e) => (
            <label key={e.itemId} className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                className={box}
                checked={include.has(e.itemId)}
                onChange={() =>
                  setInclude((s) => {
                    const n = new Set(s);
                    if (n.has(e.itemId)) n.delete(e.itemId);
                    else n.add(e.itemId);
                    return n;
                  })
                }
              />
              <span className="font-medium">
                {e.name} <span className="font-normal text-muted">{e.reason}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {total === 0 ? <Notice tone="warning">Nothing left to keep. Decide the accounts left out one by one, or tick them above.</Notice> : null}
      <div className="flex flex-wrap gap-2">
        <Button busy={busy} disabled={total === 0} onClick={() => run(() => keepItemsAction(ids, [...include]), onDone)}>
          {total === 1 ? "Keep 1 account" : `Keep ${total} accounts`}
        </Button>
        <Button variant="secondary" onClick={onDone}>
          Close
        </Button>
      </div>
    </Card>
  );
}

/**
 * The accounts still to decide, each with its role, rank and special flags: tick some (or all shown) and Keep
 * selected, or Keep all remaining; decide any one with Keep, Needs change or Turn off.
 */
export function ReviewList({ rows, allIds, today }: Readonly<{ rows: ReviewRow[]; allIds: string[]; today: string }>) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [plan, setPlan] = useState<{ ids: string[]; plan: KeepPlan } | null>(null);
  const { run, busy } = useCoordAction();
  const shownAll = rows.length > 0 && rows.every((r) => picked.has(r.itemId));
  const ask = (ids: string[]) => run(() => planKeepAction(ids), (r) => setPlan({ ids, plan: JSON.parse(r.value ?? "null") }), { refresh: false, quiet: true });
  const selected = [...picked].filter((id) => allIds.includes(id));
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" className={box} checked={shownAll} disabled={rows.length === 0} onChange={() => setPicked(shownAll ? new Set() : new Set(rows.map((r) => r.itemId)))} />Select all shown
        </label>
        <span className="text-sm text-muted" data-numeric aria-live="polite">
          {selected.length ? `${selected.length} selected` : ""}
        </span>
        <Button size="sm" variant="secondary" disabled={selected.length === 0} busy={busy} onClick={() => ask(selected)}>
          Keep selected
        </Button>
        <Button size="sm" disabled={allIds.length === 0} busy={busy} onClick={() => ask(allIds)}>
          Keep all remaining
        </Button>
      </div>
      {plan ? (
        <KeepConfirm
          ids={plan.ids}
          plan={plan.plan}
          onDone={() => {
            setPlan(null);
            setPicked(new Set());
          }}
        />
      ) : null}
      {rows.length ? (
        <Card pad={false} as="div">
          <ul className="m-0 list-none divide-y divide-divider p-0" aria-label="Still to decide">
            {rows.map((r) => (
              <li key={r.itemId} className="flex gap-3 px-4 py-3.25">
                <label className="-my-2.5 -ml-3 flex size-11 shrink-0 cursor-pointer items-center justify-center">
                  <input
                    type="checkbox"
                    className={box}
                    checked={picked.has(r.itemId)}
                    onChange={() =>
                      setPicked((s) => {
                        const n = new Set(s);
                        if (n.has(r.itemId)) n.delete(r.itemId);
                        else n.add(r.itemId);
                        return n;
                      })
                    }
                  />
                  <span className="sr-only">Select {r.name}</span>
                </label>
                <div className="flex min-w-0 flex-1 flex-col gap-2 md:flex-row md:items-start md:justify-between">
                  <div className="flex min-w-0 flex-col gap-1">
                    {r.vendor ? <span className="font-medium">{r.name}</span> : <Link href={`/admin/users/${r.userId}`} className="font-medium">{r.name}</Link>}
                    <span className="text-sm break-all text-muted">
                      {r.email}. {r.lastSignIn}
                    </span>
                    <span className="flex flex-wrap items-center gap-1">
                      <Chip tone={r.roleLabel === "Admin" || r.roleLabel === "Coordinator" ? "coordinator" : "neutral"}>{r.roleLabel}</Chip>
                      {r.vendor ? null : <Chip>{r.rankName ?? "No rank"}</Chip>}
                      {r.flags.map((f) => (
                        <Chip key={f.id} tone="info">
                          {f.name}
                        </Chip>
                      ))}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-start gap-2 md:justify-end">
                    <DecideItem itemId={r.itemId} name={r.name} canDeactivate={r.canDeactivate} today={today} access={r.access} />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ) : (
        <p className="m-0 text-muted">Nothing still to decide matches these filters.</p>
      )}
    </div>
  );
}
