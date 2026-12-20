"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/ui/components/Button";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { plural } from "../../_personnel/format";
import type { AgencyAddressPreview } from "@/domain/users/staff-access";
import { agencyAddressPreviewAction, setAllToAgencyAddressAction } from "./user-actions";

/** "5 deputies, 1 assistant coordinator and 2 coordinators.": who the confirmed change covers, by role; "1 account." when no role counted changes. */
function rolesText(roles: AgencyAddressPreview["roles"], total: number): string {
  const parts = [
    roles.personnel ? plural(roles.personnel, "deputy", "deputies") : null,
    roles.assistant_coordinator ? plural(roles.assistant_coordinator, "assistant coordinator", "assistant coordinators") : null,
    roles.coordinator ? plural(roles.coordinator, "coordinator", "coordinators") : null,
    roles.admin ? plural(roles.admin, "admin", "admins") : null,
  ].filter((p): p is string => p !== null);
  if (parts.length === 0) return `${plural(total, "account", "accounts")}.`;
  if (parts.length === 1) return `${parts[0]}.`;
  const head = parts.slice(0, -1).join(", ");
  return `${head} and ${parts.at(-1)}.`;
}

type Viewer = "admin" | "coordinator" | "assistant_coordinator";

/** The button names whom the press covers: the accounts the viewer may change. */
const LABEL: Record<Viewer, string> = {
  assistant_coordinator: "Set deputies and assistant coordinators to the agency address",
  coordinator: "Set deputies, assistant coordinators and coordinators to the agency address",
  admin: "Set deputies, assistant coordinators, coordinators and admins to the agency address",
};

/** What the press leaves alone, for the confirmation. */
const NOT_CHANGED: Record<Viewer, string> = {
  assistant_coordinator: "Coordinator and admin accounts are not changed. ",
  coordinator: "Admin accounts are not changed. ",
  admin: "",
};

/**
 * Sets the mailing addresses of the staff accounts the viewer may change to the agency's (owner decision 2026-12-07):
 * deputies and assistant coordinators, coordinators too unless an assistant coordinator presses it, and admins only
 * when an admin does. Usable any time, so an address set by hand can be put back. The confirmation counts the
 * addresses that change by role. Not shown until the agency has an address.
 */
export function AgencyAddressReset({ agencyAddress, viewer }: Readonly<{ agencyAddress: string; viewer: Viewer }>) {
  const label = LABEL[viewer];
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
      <Button ref={trigger} variant="secondary" className="w-full sm:w-fit whitespace-normal! text-left h-auto! min-h-11 py-2" busy={busy} onClick={() => run(agencyAddressPreviewAction, (r) => setTarget(JSON.parse(r.value ?? "null")), { refresh: false, quiet: true })}>
        {label}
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
      <p id="agency-address-detail" className="m-0 text-sm">
        {rolesText(target.roles, target.toChange)} Addresses set by hand are replaced. {NOT_CHANGED[viewer]}Vendors and deactivated accounts are never changed. Each change is kept in the audit log.
      </p>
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
