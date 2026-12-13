"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { FormField, Input } from "@/ui/components/FormField";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { plural } from "../../_personnel/format";
import { applyHoldByDateAction, previewHoldByDateAction, type HoldByDateRow } from "./hold-by-date-actions";

const check = "size-4.5 shrink-0 accent-accent";
const radio = "mt-0.5 size-4.5 shrink-0 accent-accent";

type Choice = { action: "hold" | "release"; from: string; to: string; openNow: boolean | null };

function Option({ name, checked, onChange, children }: Readonly<{ name: string; checked: boolean; onChange: () => void; children: React.ReactNode }>) {
  return (
    <label className="flex min-h-11 items-start gap-2 py-1 text-sm">
      <input type="radio" name={name} checked={checked} onChange={onChange} className={radio} />
      <span>{children}</span>
    </label>
  );
}

/** Step 1: Hold or Release, the dates, and for Release when the details open. */
function ChoiceForm({ c, change, busy, onShow, showRef }: Readonly<{ c: Choice; change: (next: Partial<Choice>) => void; busy: boolean; onShow: () => void; showRef: RefObject<HTMLButtonElement | null> }>) {
  const ready = c.from !== "" && c.to !== "" && (c.action === "hold" || c.openNow !== null);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onShow();
      }}
    >
      <fieldset className="m-0 flex flex-col border-0 p-0" disabled={busy}>
        <legend className="mb-1 text-sm font-medium">Action</legend>
        <Option name="hbd-action" checked={c.action === "hold"} onChange={() => change({ action: "hold" })}>
          Hold
        </Option>
        <Option name="hbd-action" checked={c.action === "release"} onChange={() => change({ action: "release" })}>
          Release
        </Option>
      </fieldset>
      <fieldset className="m-0 flex flex-col border-0 p-0" disabled={busy}>
        <legend className="mb-1 text-sm font-medium">Details starting on these dates</legend>
        <div className="flex flex-wrap gap-3">
          <FormField label="From">
            <Input type="date" value={c.from} onChange={(e) => change({ from: e.target.value })} required />
          </FormField>
          <FormField label="To">
            <Input type="date" value={c.to} min={c.from || undefined} onChange={(e) => change({ to: e.target.value })} required />
          </FormField>
        </div>
      </fieldset>
      {c.action === "release" ? (
        <fieldset className="m-0 flex flex-col border-0 p-0" disabled={busy}>
          <legend className="mb-1 text-sm font-medium">When they open</legend>
          <Option name="hbd-open" checked={c.openNow === true} onChange={() => change({ openNow: true })}>
            Open now, even before the normal release time
          </Option>
          <Option name="hbd-open" checked={c.openNow === false} onChange={() => change({ openNow: false })}>
            At the normal release time
          </Option>
        </fieldset>
      ) : null}
      <div>
        <Button ref={showRef} type="submit" variant="secondary" busy={busy} disabled={!ready}>
          Show details
        </Button>
      </div>
    </form>
  );
}

/** Step 2: every detail the action would change, each ticked; untick any, then confirm. */
function ConfirmList({ action, rows, busy, onApply, onCancel }: Readonly<{ action: Choice["action"]; rows: HoldByDateRow[]; busy: boolean; onApply: (ids: string[]) => void; onCancel: () => void }>) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(rows.map((r) => r.id)));
  const verb = action === "hold" ? "Hold" : "Release";
  const all = rows.every((r) => picked.has(r.id));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  // The list takes focus when it appears, so a keyboard or screen reader user lands on it.
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.focus(), []);
  return (
    <form
      ref={form}
      tabIndex={-1}
      className="flex flex-col gap-3"
      aria-label={`Details to ${verb.toLowerCase()}`}
      onSubmit={(e) => {
        e.preventDefault();
        onApply(rows.filter((r) => picked.has(r.id)).map((r) => r.id));
      }}
    >
      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className="mb-1 text-sm font-semibold">{`${plural(rows.length, "detail")}. Untick any to leave as they are.`}</legend>
        {rows.length > 1 ? (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className={check} checked={all} onChange={(e) => setPicked(new Set(e.target.checked ? rows.map((r) => r.id) : []))} />
            All {rows.length}
          </label>
        ) : null}
        <ul className="m-0 flex max-h-120 list-none flex-col gap-1 overflow-y-auto p-0">
          {rows.map((r) => (
            <li key={r.id}>
              <label className="flex min-h-11 items-start gap-2 py-1 text-sm">
                <input type="checkbox" className={`${check} mt-0.5`} checked={picked.has(r.id)} onChange={(e) => toggle(r.id, e.target.checked)} />
                <span className="flex flex-col">
                  {r.title}, {r.vendorName}
                  <span className="text-muted">{r.when}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={busy} disabled={picked.size === 0}>
          {`${verb} ${plural(picked.size, "detail")}`}
        </Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/**
 * Hold or release by date (owner, 2026-12-12): choose Hold or Release and the dates, see every detail it would change
 * with each one ticked, untick any to leave alone, then confirm. Coordinators and admins only.
 */
export function HoldByDate() {
  const [c, setC] = useState<Choice>({ action: "hold", from: "", to: "", openNow: null });
  const [rows, setRows] = useState<HoldByDateRow[] | null>(null);
  // Counts the lists shown, so each Show details ticks every detail again, even for the same dates.
  const [shown, setShown] = useState(0);
  const { run, busy } = useCoordAction();
  const showRef = useRef<HTMLButtonElement>(null);
  // After a hold, a release or Cancel the list goes away; focus goes back to Show details. After a hold or release that
  // waits until the page has refreshed, because a busy button is disabled and cannot take focus.
  const refocus = useRef(false);
  const closeList = () => {
    setRows(null);
    refocus.current = true;
  };
  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    showRef.current?.focus();
  }, [busy, rows]);
  // Any change to the choice clears a list made for the old one.
  const change = (next: Partial<Choice>) => {
    setC({ ...c, ...next });
    setRows(null);
  };
  const show = () =>
    run(
      () => previewHoldByDateAction({ action: c.action, from: c.from, to: c.to }),
      (r) => {
        setRows(JSON.parse(r.value ?? "[]") as HoldByDateRow[]);
        setShown((n) => n + 1);
      },
      { refresh: false },
    );
  const apply = (ids: string[]) => {
    const versions = Object.fromEntries((rows ?? []).map((r) => [r.id, r.version]));
    run(() => applyHoldByDateAction({ action: c.action, ids, versions, openNow: c.openNow === true, from: c.from, to: c.to }), closeList);
  };

  return (
    <Card className="max-w-240">
      <CardTitle>Hold or release by date</CardTitle>
      <p className="m-0 text-sm text-muted">
        A held detail is off the open lists and takes no new sign-ups. People already on it keep their spots. You see every detail before anything changes.
      </p>
      <ChoiceForm c={c} change={change} busy={busy} onShow={show} showRef={showRef} />
      {rows?.length === 0 ? <output className="block text-sm">{`No details to ${c.action} on those dates.`}</output> : null}
      {rows?.length ? <ConfirmList key={shown} action={c.action} rows={rows} busy={busy} onApply={apply} onCancel={closeList} /> : null}
    </Card>
  );
}
