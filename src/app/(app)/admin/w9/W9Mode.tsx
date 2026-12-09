"use client";

import { useId, useState } from "react";
import type { W9Mode as Mode } from "@/domain/w9/in-use";
import { Button } from "@/ui/components/Button";
import { Card } from "@/ui/components/Card";
import { FormField, Input } from "@/ui/components/FormField";
import { useFocusFirstInvalid } from "@/ui/forms/use-focus-invalid";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { saveW9EmailAction, setW9ModeAction } from "../_admin/actions";
import { W9_MODE_UPLOADED_WARNING } from "@/domain/w9/email-warning";
import { w9ModeInput } from "./w9-mode-input";

const OPTIONS: Array<{ value: Mode; title: string; text: string; warning?: string }> = [
  { value: "off", title: "Off", text: "W-9s are hidden everywhere. Stored W-9s are kept." },
  { value: "uploaded", title: "Uploaded in Signal 90", text: "Deputies upload their W-9 on Profile and a coordinator reviews it. They need an approved W-9 to sign up.", warning: W9_MODE_UPLOADED_WARNING },
  {
    value: "outside",
    title: "Kept outside Signal 90",
    text: "Deputies send their W-9 to the address below and a coordinator records it as received. They need one on file to sign up.",
  },
];

/**
 * The agency's W-9 choice (Off, uploaded in Signal 90, or kept outside it) and where people send their W-9: the same
 * settings as Settings, Reminders and locks. A choice is saved with Save choice, so arrow keys moving through the
 * options save nothing; only Kept outside sends the address with it. Save address saves the address alone.
 */
export function W9Mode({ mode, email }: Readonly<{ mode: Mode; email: string }>) {
  const id = useId();
  // Each box follows the stored setting (after a save, or another admin's change) unless the person has changed it
  // since their last save; then their choice or draft stays.
  const [picked, setPicked] = useState(mode);
  const [storedMode, setStoredMode] = useState(mode);
  const [picking, setPicking] = useState(false);
  if (storedMode !== mode) {
    setStoredMode(mode);
    if (!picking) setPicked(mode);
  }
  const [draft, setDraft] = useState(email);
  const [stored, setStored] = useState(email);
  const [edited, setEdited] = useState(false);
  if (stored !== email) {
    setStored(email);
    if (!edited) setDraft(email);
  }
  const { run, busy, error } = useCoordAction();
  const emailRef = useFocusFirstInvalid(error);
  const save = (next: Mode) => {
    const input = w9ModeInput(next, draft);
    setPicking(false);
    // The box counts as submitted only when its address is sent.
    if (input.email !== undefined) setEdited(false);
    run(() => setW9ModeAction(input));
  };
  return (
    <Card>
      <form
        aria-labelledby={`${id}-legend`}
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save(picked);
        }}
      >
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend id={`${id}-legend`} className="mb-2 p-0 font-semibold">
            W-9s
          </legend>
          {OPTIONS.map((o) => (
            <div key={o.value} className="flex flex-col gap-0.5 rounded-md border border-line p-3 has-checked:border-2 has-checked:border-accent">
              <label className="flex min-h-11 cursor-pointer items-center gap-3 font-semibold">
                <input
                  type="radio"
                  name={`${id}-mode`}
                  value={o.value}
                  checked={picked === o.value}
                  aria-describedby={o.warning ? `${id}-${o.value} ${id}-${o.value}-warning` : `${id}-${o.value}`}
                  onChange={() => {
                    setPicked(o.value);
                    setPicking(true);
                  }}
                  className="size-4.5 shrink-0 accent-accent"
                />
                {o.title}
              </label>
              <p id={`${id}-${o.value}`} className="m-0 pl-7.5 text-sm text-muted">
                {o.text}
              </p>
              {o.warning ? (
                <p id={`${id}-${o.value}-warning`} className="m-0 pl-7.5 text-sm text-muted">
                  {o.warning}
                </p>
              ) : null}
            </div>
          ))}
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" busy={busy} className="w-fit">
            Save choice
          </Button>
          {/* Always present, so a screen reader announces the note when a choice is picked and not saved. */}
          <output className="text-sm text-muted">{picked === mode ? "" : "Not saved yet."}</output>
        </div>
      </form>
      <form
        ref={emailRef}
        noValidate
        aria-label="W-9 address"
        className="flex flex-col gap-2 border-t border-divider pt-3 md:max-w-120"
        onSubmit={(e) => {
          e.preventDefault();
          setEdited(false);
          run(() => saveW9EmailAction({ email: draft }));
        }}
      >
        <FormField label="Where people send their W-9" hint="Needed when W-9s are kept outside Signal 90. Requests and invoice emails name it." error={error && !error.ok ? error.fields?.email : undefined}>
          <Input
            type="email"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setEdited(true);
            }}
            autoComplete="off"
            spellCheck={false}
            maxLength={254}
          />
        </FormField>
        <Button type="submit" variant="secondary" busy={busy} className="w-fit">
          Save address
        </Button>
      </form>
    </Card>
  );
}
