"use client";

import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { FormField, Input } from "@/ui/components/FormField";
import { useCoordAction } from "../../../coordinate/_coordinator/status";
import { changeEmailAction } from "../../_admin/actions";
import { Check } from "../../_admin/forms";
import type { ActionResult } from "../../../_personnel/result";

/** What happens to the person's links and who is emailed, in the confirm step. */
function outcome(hasPassword: boolean, sendInvite: boolean): string {
  if (hasPassword) return "They are signed out everywhere and sign in again with the new address and their password. The old and the new address are both told.";
  return sendInvite ? "Invite links already sent stop working, and a new invite goes to the new address." : "Invite links already sent stop working. No invite is sent.";
}

/**
 * Change email, for coordinators and admins on someone else's account: the new address, a new invite for someone who
 * never set a password (ticked to start), then a confirm step naming both addresses. `save` replaces the Users page's
 * action (a vendor's Vendor logins card names the vendor too).
 */
export function EmailChangeForm({
  userId,
  name,
  email,
  hasPassword,
  save = (input) => changeEmailAction({ id: userId, ...input }),
}: Readonly<{ userId: string; name: string; email: string; hasPassword: boolean; save?: (input: { email: string; sendInvite: boolean }) => Promise<ActionResult> }>) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [sendInvite, setSendInvite] = useState(!hasPassword);
  const [confirming, setConfirming] = useState(false);
  const { run, busy } = useCoordAction();
  const close = () => {
    setOpen(false);
    setConfirming(false);
    setValue("");
    setSendInvite(!hasPassword);
  };
  if (!open)
    return (
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)} className="w-fit">
        Change email
      </Button>
    );
  if (confirming)
    return (
      <fieldset className="flex min-w-0 flex-col gap-2 rounded-md border border-line p-3">
        <legend className="sr-only">Confirm the new email</legend>
        <p className="m-0 text-sm">
          Change {name}&apos;s sign-in email from {email} to {value.trim().toLowerCase()}? {outcome(hasPassword, sendInvite)}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" busy={busy} onClick={() => run(() => save({ email: value, sendInvite: !hasPassword && sendInvite }), close)}>
            Change email
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setConfirming(false)}>
            Back
          </Button>
        </div>
      </fieldset>
    );
  return (
    <form
      aria-label="Change email"
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        setConfirming(true);
      }}
    >
      <FormField label="New email" hint={hasPassword ? "They sign in with it. They are signed out everywhere." : "They sign in with it."}>
        <Input type="email" value={value} onChange={(e) => setValue(e.target.value)} required maxLength={320} autoComplete="off" autoFocus />
      </FormField>
      {hasPassword ? null : <Check label="Send a new invite" hint="To the new address. Invite links already sent stop working either way." checked={sendInvite} onChange={setSendInvite} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit">Continue</Button>
        <Button type="button" variant="secondary" onClick={close}>
          Close
        </Button>
      </div>
    </form>
  );
}
