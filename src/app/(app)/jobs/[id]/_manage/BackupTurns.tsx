"use client";

import { useState } from "react";
import type { BackupTurnRow } from "@/domain/coordinator/views";
import { TURN_PRESETS, turnLabel } from "@/domain/settings/backup-turns";
import { Button } from "@/ui/components/Button";
import { FormField, Input, Select } from "@/ui/components/FormField";
import { dateTime, localInput } from "../../../_personnel/format";
import { changeBackupTurnAction, setDetailTurnAction } from "../../../coordinate/_coordinator/actions";
import { useCoordAction } from "../../../coordinate/_coordinator/status";

type Scope = "turn" | "every";

/** A turn length: a preset, or minutes typed in. */
function LengthField({ value, onChange }: Readonly<{ value: string; onChange: (v: string) => void }>) {
  const preset = (TURN_PRESETS as readonly number[]).includes(Number(value));
  const [custom, setCustom] = useState(!preset);
  return (
    <div className="flex flex-wrap items-end gap-2">
      <FormField label="Turn length">
        <Select
          value={custom ? "custom" : value}
          onChange={(e) => {
            const v = e.target.value;
            setCustom(v === "custom");
            if (v !== "custom") onChange(v);
          }}
        >
          {TURN_PRESETS.map((m) => (
            <option key={m} value={String(m)}>
              {turnLabel(m)}
            </option>
          ))}
          <option value="custom">Other (minutes)</option>
        </Select>
      </FormField>
      {custom ? (
        <FormField label="Minutes">
          <Input inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value)} className="w-28" required />
        </FormField>
      ) : null}
    </div>
  );
}

/** Change one open turn: this turn only (a new deadline, or end it now), or every turn on this detail (a length). */
function ChangeTurn({ jobId, turn, onDone }: Readonly<{ jobId: string; turn: BackupTurnRow; onDone: () => void }>) {
  const [scope, setScope] = useState<Scope>("turn");
  const [endsAt, setEndsAt] = useState(localInput(turn.endsAt));
  const [minutes, setMinutes] = useState("60");
  const { run, busy } = useCoordAction();
  return (
    <form
      className="flex flex-col gap-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => (scope === "turn" ? changeBackupTurnAction({ offerId: turn.offerId, endsAt }) : setDetailTurnAction({ jobId, minutes: Number(minutes) })), onDone);
      }}
    >
      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className="mb-1 text-sm font-semibold">What to change</legend>
        <label className="flex min-h-11 items-center gap-2">
          <input type="radio" name={`scope-${turn.offerId}`} checked={scope === "turn"} onChange={() => setScope("turn")} />
          <span>This turn only</span>
        </label>
        <label className="flex min-h-11 items-center gap-2">
          <input type="radio" name={`scope-${turn.offerId}`} checked={scope === "every"} onChange={() => setScope("every")} />
          <span>Every turn on this detail</span>
        </label>
      </fieldset>
      {scope === "turn" ? (
        <FormField label="New deadline">
          <Input type="datetime-local" step={60} value={endsAt} onChange={(e) => setEndsAt(e.target.value)} required />
        </FormField>
      ) : (
        <LengthField value={minutes} onChange={setMinutes} />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" busy={busy}>
          {scope === "turn" ? "Save deadline" : "Use for every turn"}
        </Button>
        <Button type="button" size="sm" variant="secondary" busy={busy} onClick={() => run(() => changeBackupTurnAction({ offerId: turn.offerId, endNow: true }), onDone)}>
          End this turn now
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}

/**
 * Coordinators and admins: the detail's open backup turns, each with who has it and until when, and the detail's own
 * turn length when one is set (owner decisions 2026-12-01).
 */
export function BackupTurns({ jobId, turns, minutes }: Readonly<{ jobId: string; turns: BackupTurnRow[]; minutes: number | null }>) {
  const [changing, setChanging] = useState<string | null>(null);
  const { run, busy } = useCoordAction();
  return (
    <section className="flex flex-col gap-2" aria-label="Backup turns">
      <h3 className="m-0 text-sm font-semibold text-muted">Backup turns</h3>
      {minutes === null ? null : (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>Every turn on this detail: {turnLabel(minutes)}.</span>
          <Button size="sm" variant="secondary" busy={busy} onClick={() => run(() => setDetailTurnAction({ jobId, minutes: null }))}>
            Use the settings again
          </Button>
        </div>
      )}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {turns.map((t) => (
          <li key={t.offerId} className="flex flex-col gap-2">
            <p className="m-0 text-sm">
              {t.positionName}: {t.backupName ?? "All backups"}, until {dateTime(t.endsAt)}
            </p>
            {changing === t.offerId ? (
              <ChangeTurn jobId={jobId} turn={t} onDone={() => setChanging(null)} />
            ) : (
              <Button size="sm" variant="secondary" className="w-fit" onClick={() => setChanging(t.offerId)}>
                Change this turn
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
