"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/ui/components/Button";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { plural } from "../../_personnel/format";
import type { AgencyAddressPreview } from "@/domain/users/staff-access";
import { agencyAddressPreviewAction, setAllToAgencyAddressAction } from "./user-actions";

/**
 * "Set every deputy to the agency address" (owner decision 2026-12-07): usable any time, so an address set by hand
 * can be put back. The confirmation names how many addresses change. Not shown until the agency has an address.
 */
export function AgencyAddressReset({ agencyAddress }: Readonly<{ agencyAddress: string }>) {
  // What the confirmation shows; the set is refused if the address or the accounts have changed since.
  const [target, setTarget] = useState<AgencyAddressPreview | null>(null);
  const count = target?.toChange ?? null;
  const { run, busy } = useCoordAction();
  const trigger = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);
  // The confirmation replaces the button: focus moves into it, and back to the button when it closes. Both wait
  // until the action is done, as the buttons are disabled while it runs.
  useEffect(() => {
    if (busy) return;
    if (count !== null) first.current?.focus();
    else if (closed.current) {
      closed.current = false;
      trigger.current?.focus();
    }
  }, [count, busy]);
  const close = () => {
    closed.current = true;
    setTarget(null);
  };
  if (!agencyAddress) return null;
  if (target === null)
    return (
      <Button ref={trigger} variant="secondary" className="w-fit" busy={busy} onClick={() => run(agencyAddressPreviewAction, (r) => setTarget(JSON.parse(r.value ?? "null")), { refresh: false, quiet: true })}>
        Set every deputy to the agency address
      </Button>
    );
  if (target.toChange === 0)
    return (
      <output className="m-0 block text-sm">
        Every account already has the agency address.{" "}
        <button type="button" className="font-semibold underline" ref={first} onClick={close}>
          Close
        </button>
      </output>
    );
  return (
    <div role="alertdialog" aria-labelledby="agency-address-title" aria-describedby="agency-address-detail" className="flex flex-col gap-2 rounded-md border border-line bg-subtle p-3">
      <p id="agency-address-title" className="m-0 font-semibold">
        Set {plural(target.toChange, "mailing address", "mailing addresses")} to the agency address?
      </p>
      <p id="agency-address-detail" className="m-0 text-sm">Addresses set by hand are replaced. Each change is kept in the audit log.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" busy={busy} ref={first} onClick={() => run(() => setAllToAgencyAddressAction(target.key), close)}>
          Set addresses
        </Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={close}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
