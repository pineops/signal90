"use client";

import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { Card } from "@/ui/components/Card";
import { FormField, Input, Select } from "@/ui/components/FormField";
import { usePanelFocus } from "@/ui/hooks/use-panel-focus";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { PATTERNS } from "../../profile/patterns";
import type { ActionResult } from "../../_personnel/result";
import { addOppositeTeamAction, removeShiftTeamAction, removeShiftTimeAction, saveShiftTeamAction, saveShiftTimeAction } from "./actions";

export type TeamFields = { name: string; cycle: string; anchorDate: string };
export type TimeFields = { label: string; startTime: string; endTime: string };

function TeamForm({ id, initial, submit, onDone }: Readonly<{ id?: string; initial: TeamFields; submit: string; onDone: () => void }>) {
  const [v, setV] = useState(initial);
  const [pattern, setPattern] = useState(PATTERNS.some((p) => p.value === initial.cycle) ? initial.cycle : "custom");
  const { run, busy } = useCoordAction();
  return (
    <form
      aria-label={submit}
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveShiftTeamAction({ ...v, id }), onDone);
      }}
    >
      <div className="grid gap-3 md:grid-cols-3">
        <FormField label="Name">
          <Input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} required maxLength={60} />
        </FormField>
        <FormField label="Pattern">
          <Select
            value={pattern}
            onChange={(e) => {
              setPattern(e.target.value);
              if (e.target.value !== "custom") setV({ ...v, cycle: e.target.value });
            }}
          >
            {PATTERNS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="First work day" hint={pattern === "1111100" ? "Day 1 of the pattern: pick a Monday." : "Day 1 of the pattern."}>
          <Input type="date" value={v.anchorDate} onChange={(e) => setV({ ...v, anchorDate: e.target.value })} required />
        </FormField>
      </div>
      {pattern === "custom" ? (
        <FormField label="Custom pattern" hint="One digit per day from the first work day: 1 works, 0 off. Example 11001110011000.">
          <Input value={v.cycle} onChange={(e) => setV({ ...v, cycle: e.target.value.replace(/[^01]/g, "") })} inputMode="numeric" maxLength={60} required />
        </FormField>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={busy}>
          {submit}
        </Button>
        <Button type="button" variant="secondary" onClick={onDone}>
          Close
        </Button>
      </div>
    </form>
  );
}

export function AddTeam() {
  const [open, setOpen] = useState(false);
  const { panelRef, triggerRef } = usePanelFocus(open);
  if (!open)
    return (
      <Button ref={triggerRef} onClick={() => setOpen(true)} className="w-fit">
        Add team
      </Button>
    );
  return (
    <div ref={panelRef} tabIndex={-1}>
      <Card tone="accent" as="div">
        <h3 className="m-0 text-title font-semibold md:text-base">New team</h3>
        <TeamForm submit="Add team" onDone={() => setOpen(false)} initial={{ name: "", cycle: PATTERNS[0].value, anchorDate: "" }} />
      </Card>
    </div>
  );
}

/** "Add the opposite team": the same pattern, starting on this team's first day off, under a name the coordinator types. */
function OppositeTeam({ team }: Readonly<{ team: TeamFields }>) {
  const [name, setName] = useState<string | null>(null);
  const { run, busy } = useCoordAction();
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(name !== null);
  if (name === null)
    return (
      <Button ref={triggerRef} size="sm" variant="secondary" aria-label={`Add the opposite team to ${team.name}`} onClick={() => setName("")}>
        Add the opposite team
      </Button>
    );
  return (
    <form
      ref={panelRef}
      tabIndex={-1}
      aria-label={`Opposite team to ${team.name}`}
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addOppositeTeamAction({ ...team, name }), () => setName(null));
      }}
    >
      <FormField label="Opposite team name">
        <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} />
      </FormField>
      <Button size="sm" type="submit" busy={busy}>
        Add team
      </Button>
      <Button size="sm" type="button" variant="secondary" onClick={() => setName(null)}>
        Close
      </Button>
    </form>
  );
}

function Remove({ label, onRemove }: Readonly<{ label: string; onRemove: () => Promise<ActionResult> }>) {
  const [sure, setSure] = useState(false);
  const { run, busy } = useCoordAction();
  const { panelRef, triggerRef } = usePanelFocus<HTMLSpanElement>(sure);
  if (!sure)
    return (
      <Button ref={triggerRef} size="sm" variant="secondary" aria-label={`Remove ${label}`} onClick={() => setSure(true)}>
        Remove
      </Button>
    );
  return (
    <span ref={panelRef} tabIndex={-1} className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="danger" busy={busy} onClick={() => run(onRemove)}>
        Remove {label}
      </Button>
      <Button size="sm" variant="secondary" onClick={() => setSure(false)}>
        Keep
      </Button>
    </span>
  );
}

export function TeamRowActions({ id, team }: Readonly<{ id: string; team: TeamFields }>) {
  const [editing, setEditing] = useState(false);
  const { panelRef, triggerRef } = usePanelFocus(editing);
  if (editing)
    return (
      <div ref={panelRef} tabIndex={-1} className="w-full">
        <TeamForm id={id} initial={team} submit="Save team" onDone={() => setEditing(false)} />
      </div>
    );
  return (
    <div className="flex flex-wrap gap-2">
      <Button ref={triggerRef} size="sm" variant="secondary" aria-label={`Edit ${team.name}`} onClick={() => setEditing(true)}>
        Edit
      </Button>
      <OppositeTeam team={team} />
      <Remove label={team.name} onRemove={() => removeShiftTeamAction(id)} />
    </div>
  );
}

function TimeForm({ id, initial, submit, onDone }: Readonly<{ id?: string; initial: TimeFields; submit: string; onDone: () => void }>) {
  const [v, setV] = useState(initial);
  const { run, busy } = useCoordAction();
  return (
    <form
      aria-label={submit}
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveShiftTimeAction({ ...v, id }), onDone);
      }}
    >
      <div className="grid gap-3 md:grid-cols-3">
        <FormField label="Start">
          <Input type="time" value={v.startTime} onChange={(e) => setV({ ...v, startTime: e.target.value })} required />
        </FormField>
        <FormField label="End" hint="An end before the start ends the next day.">
          <Input type="time" value={v.endTime} onChange={(e) => setV({ ...v, endTime: e.target.value })} required />
        </FormField>
        <FormField label="Label" hint="Blank to use the times, such as 6 AM to 6 PM.">
          <Input value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} maxLength={60} />
        </FormField>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={busy}>
          {submit}
        </Button>
        <Button type="button" variant="secondary" onClick={onDone}>
          Close
        </Button>
      </div>
    </form>
  );
}

export function AddTime() {
  const [open, setOpen] = useState(false);
  const { panelRef, triggerRef } = usePanelFocus(open);
  if (!open)
    return (
      <Button ref={triggerRef} onClick={() => setOpen(true)} className="w-fit">
        Add shift time
      </Button>
    );
  return (
    <div ref={panelRef} tabIndex={-1}>
      <Card tone="accent" as="div">
        <h3 className="m-0 text-title font-semibold md:text-base">New shift time</h3>
        <TimeForm submit="Add shift time" onDone={() => setOpen(false)} initial={{ label: "", startTime: "", endTime: "" }} />
      </Card>
    </div>
  );
}

export function TimeRowActions({ id, time }: Readonly<{ id: string; time: TimeFields }>) {
  const [editing, setEditing] = useState(false);
  const { panelRef, triggerRef } = usePanelFocus(editing);
  if (editing)
    return (
      <div ref={panelRef} tabIndex={-1} className="w-full">
        <TimeForm id={id} initial={time} submit="Save shift time" onDone={() => setEditing(false)} />
      </div>
    );
  return (
    <div className="flex flex-wrap gap-2">
      <Button ref={triggerRef} size="sm" variant="secondary" aria-label={`Edit ${time.label}`} onClick={() => setEditing(true)}>
        Edit
      </Button>
      <Remove label={time.label} onRemove={() => removeShiftTimeAction(id)} />
    </div>
  );
}
