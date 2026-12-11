"use client";

import { plural } from "../_personnel/format";

/** One detail a several-detail cancel can include, with the late cancellation pay a cancel now would owe either way. */
export type CancelItem = {
  id: string;
  /** For example "#1234 Stadium security, Mar 3, 2035, 5:00 PM". */
  label: string;
  signedUp: number;
  latePay: { agency: boolean; vendor: boolean };
  /** Set when this person cannot cancel the detail; it is shown and cannot be ticked. */
  blocked?: string;
  /** A word on what canceling it does instead, such as going to the coordinators as a request. */
  note?: string;
  /** Coordinators and admins: billed invoices on it that the cancel could send back. */
  invoices?: number;
  /** An assistant coordinator: one of those invoices is their own, which someone else sends back. */
  ownInvoice?: boolean;
  /** An assistant coordinator signed up on it: a cancel that pays late cancellation would pay them. */
  ownSignup?: boolean;
};

/**
 * The ticked ids that are still listed and can be ticked: a page refreshed after an edit or a save can drop a row the
 * form's own state still holds, and that row must not be counted or sent.
 */
export function stillPicked(picked: ReadonlySet<string>, items: readonly CancelItem[]): Set<string> {
  return new Set(items.filter((i) => !i.blocked && picked.has(i.id)).map((i) => i.id));
}

const check = "size-4.5 shrink-0 accent-accent";

/** What canceling the detail does for the people signed up, as the vendor's cancel or the agency's own. */
function payNote(item: CancelItem, forVendor: boolean): string | null {
  if (item.signedUp === 0) return null;
  const people = plural(item.signedUp, "person", "people");
  const late = forVendor ? item.latePay.vendor : item.latePay.agency;
  return late ? `Late cancellation pay for ${people}` : `${people} released, no pay`;
}

/**
 * A checklist of details to cancel together (a series from one date on, or a vendor's upcoming details). Each ticked
 * detail says whether its people are owed late cancellation pay, judged by its own start.
 */
export function CancelChecklist({
  legend,
  items,
  picked,
  onChange,
  forVendor,
}: Readonly<{ legend: string; items: CancelItem[]; picked: ReadonlySet<string>; onChange: (next: Set<string>) => void; forVendor: boolean }>) {
  const open = items.filter((i) => !i.blocked);
  const all = open.length > 0 && open.every((i) => picked.has(i.id));
  const owed = items.filter((i) => picked.has(i.id) && i.signedUp > 0 && (forVendor ? i.latePay.vendor : i.latePay.agency)).length;
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    onChange(next);
  };
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1 text-sm font-semibold">{legend}</legend>
      {open.length > 1 ? (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" className={check} checked={all} onChange={(e) => onChange(new Set(e.target.checked ? open.map((i) => i.id) : []))} />
          All {open.length}
        </label>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {items.map((i) => {
          const note = picked.has(i.id) ? payNote(i, forVendor) : null;
          return (
            <li key={i.id}>
              <label className="flex min-h-11 items-start gap-2 py-1 text-sm">
                <input type="checkbox" className={`${check} mt-0.5`} checked={picked.has(i.id)} disabled={!!i.blocked} onChange={(e) => toggle(i.id, e.target.checked)} />
                <span className="flex flex-col">
                  <span>{i.label}</span>
                  {i.blocked ? <span className="text-muted">{i.blocked}</span> : null}
                  {i.note && !i.blocked ? <span className="text-muted">{i.note}</span> : null}
                  {note ? <span className="text-muted">{note}</span> : null}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <p className="m-0 text-sm" aria-live="polite">
        {picked.size === 0 ? "No details ticked." : `${plural(picked.size, "detail")} ticked. Late cancellation pay is owed on ${owed}.`}
      </p>
    </fieldset>
  );
}
