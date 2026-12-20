"use client";

import { useEffect, useState, type Ref } from "react";
import { Button } from "@/ui/components/Button";
import { FormField, Input } from "@/ui/components/FormField";
import { usePanelFocus } from "@/ui/hooks/use-panel-focus";
import { turnOnNote } from "@/domain/vendors/vendor-login-copy";
import { EmailChangeForm } from "../../admin/users/[id]/EmailChangeForm";
import { changeVendorLoginEmailAction, renameVendorLoginAction, resendVendorLoginInviteAction, turnOffVendorLoginAction, turnOnVendorLoginAction } from "../_coordinator/actions";
import { useCoordAction } from "../_coordinator/status";

type Login = { userId: string; name: string; email: string; active: boolean };
type Step = "name" | "off" | "on" | "invite";

/**
 * The question before a change, with the button that makes it and Back (disabled while it runs). A group named by
 * `name` (the action and the login) that takes focus when it opens.
 */
function Confirm({ ref, name, text, label, danger, busy, onYes, onBack }: Readonly<{ ref: Ref<HTMLFieldSetElement>; name: string; text: string; label: string; danger?: boolean; busy: boolean; onYes: () => void; onBack: () => void }>) {
  return (
    <fieldset ref={ref} tabIndex={-1} className="flex min-w-0 flex-col gap-2 rounded-md border border-line p-3">
      <legend className="sr-only">{name}</legend>
      <p className="m-0 text-sm">{text}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={danger ? "danger" : "primary"} busy={busy} onClick={onYes}>
          {label}
        </Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={onBack}>
          Back
        </Button>
      </div>
    </fieldset>
  );
}

const FIELD: Record<Exclude<Step, "invite">, { label: string; hint?: string }> = {
  name: { label: "Name" },
  off: { label: "Reason", hint: "Staff only. Kept in the audit log." },
  on: { label: "Reason", hint: "Kept in the audit log." },
};

/**
 * One login's tools on a vendor's Vendor logins card (spec section 8): Edit name, Change email (coordinators and
 * admins), Turn off or Turn on with a reason, and Resend invite while the login never set a password. Each asks once
 * before it runs: focus moves into the step, and back to the button that opened it when it closes. `labelledBy` is the
 * id of the login's name on the card.
 */
export function VendorLoginTools({ vendorId, login, labelledBy, canChangeEmail, hasPassword, vendorActive }: Readonly<{ vendorId: string; login: Login; labelledBy: string; canChangeEmail: boolean; hasPassword: boolean; vendorActive: boolean }>) {
  const [step, setStep] = useState<Step | null>(null);
  // The step last opened: its button gets focus back when the step closes.
  const [last, setLast] = useState<Step | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [value, setValue] = useState("");
  const { run, busy } = useCoordAction();
  const { panelRef, triggerRef } = usePanelFocus<HTMLFieldSetElement>(step !== null);
  // usePanelFocus moves focus only when the step opens; the confirm after a form step takes it here.
  useEffect(() => {
    if (confirming) panelRef.current?.focus();
  }, [confirming, step, panelRef]);
  const ids = { vendorId, userId: login.userId };
  const trigger = (...steps: Step[]) => (last && steps.includes(last) ? triggerRef : undefined);
  const open = (s: Step) => {
    setStep(s);
    setLast(s);
    setConfirming(s === "invite");
    setValue(s === "name" ? login.name : "");
  };
  const close = () => {
    setStep(null);
    setConfirming(false);
    setValue("");
  };

  if (step === null)
    return (
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="sr-only">{login.name}</legend>
        <div className="flex flex-wrap gap-2">
          <Button ref={trigger("name")} size="sm" variant="secondary" onClick={() => open("name")}>
            Edit name
          </Button>
          {login.active && !hasPassword && vendorActive ? (
            <Button ref={trigger("invite")} size="sm" variant="secondary" onClick={() => open("invite")}>
              Resend invite
            </Button>
          ) : null}
          <Button ref={trigger("off", "on")} size="sm" variant="secondary" onClick={() => open(login.active ? "off" : "on")}>
            {login.active ? "Turn off" : "Turn on"}
          </Button>
        </div>
        {login.active && canChangeEmail ? (
          <EmailChangeForm userId={login.userId} name={login.name} email={login.email} hasPassword={hasPassword} save={(input) => changeVendorLoginEmailAction({ ...ids, ...input })} />
        ) : null}
      </fieldset>
    );

  if (confirming) {
    const confirms: Record<Step, { name: string; text: string; label: string; danger?: boolean; call: () => ReturnType<typeof renameVendorLoginAction> }> = {
      name: { name: `Confirm the new name for ${login.name}`, text: `Change the name from ${login.name} to ${value.trim()}?`, label: "Save name", call: () => renameVendorLoginAction({ ...ids, name: value }) },
      off: {
        name: `Confirm turning off ${login.name}'s login`,
        text: `Turn off ${login.name}'s login? They are signed out and cannot sign in. The vendor and its other logins are not affected.`,
        label: "Turn off login",
        danger: true,
        call: () => turnOffVendorLoginAction({ ...ids, reason: value }),
      },
      on: { name: `Confirm turning on ${login.name}'s login`, text: `Turn ${login.name}'s login back on? ${turnOnNote({ vendorActive, hasPassword })}`, label: "Turn on login", call: () => turnOnVendorLoginAction({ ...ids, reason: value }) },
      invite: { name: `Confirm sending ${login.name} a new invite`, text: `Send ${login.name} a new invite at ${login.email}? Any earlier link still works until it expires.`, label: "Send invite", call: () => resendVendorLoginInviteAction(ids) },
    };
    const c = confirms[step];
    return <Confirm ref={panelRef} name={c.name} text={c.text} label={c.label} danger={c.danger} busy={busy} onYes={() => run(c.call, close)} onBack={() => (step === "invite" ? close() : setConfirming(false))} />;
  }

  const field = FIELD[step as Exclude<Step, "invite">];
  return (
    <form
      aria-labelledby={labelledBy}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        setConfirming(true);
      }}
    >
      <FormField label={field.label} hint={field.hint}>
        <Input value={value} onChange={(e) => setValue(e.target.value)} required maxLength={step === "name" ? 200 : 500} autoFocus />
      </FormField>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm">
          Continue
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={close}>
          Close
        </Button>
      </div>
    </form>
  );
}
