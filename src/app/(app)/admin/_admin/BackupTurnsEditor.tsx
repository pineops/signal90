"use client";

import { useId, useState } from "react";
import { TURN_PRESETS, turnLabel } from "@/domain/settings/backup-turns";
import { Button } from "@/ui/components/Button";
import { FormField, Input, Select } from "@/ui/components/FormField";
import { useRowKeys } from "@/ui/use-row-keys";

type Row = { hours: string; minutes: string };

const FIRST = "first";
const OTHER = "other";
const PRESETS = TURN_PRESETS.map(String);

const parse = (text: string): Row => {
  const [hours = "", minutes = ""] = text.split("|");
  return { hours, minutes };
};
const text = (r: Row) => `${r.hours.trim()}|${r.minutes.trim()}`;

/** What a row's choice shows: a preset, first come, or "other" with the minutes typed in. */
const choiceOf = (r: Row) => (r.minutes === FIRST || PRESETS.includes(r.minutes) ? r.minutes : OTHER);

function TurnRow({
  row,
  index,
  last,
  error,
  onChange,
  onRemove,
}: Readonly<{ row: Row; index: number; last: boolean; error: string | undefined; onChange: (r: Row) => void; onRemove: () => void }>) {
  const choice = choiceOf(row);
  const [other, setOther] = useState(choice === OTHER);
  const shown = other ? OTHER : choice;
  // A refused row marks its first control, so a refused save can focus it, and that control reads the message.
  const errorId = useId();
  const invalid = error ? { "aria-invalid": true, "aria-describedby": errorId } : {};
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border border-divider p-3" aria-label={last ? "Less than that" : `Range ${index + 1}`}>
      <div className="flex flex-wrap items-end gap-3">
        {last ? (
          <p className="m-0 min-h-11 content-center text-sm font-semibold">Less than that</p>
        ) : (
          <FormField label="Spot opens at least (hours before)">
            <Input {...invalid} inputMode="numeric" value={row.hours} onChange={(e) => onChange({ ...row, hours: e.target.value })} className="w-28" />
          </FormField>
        )}
        <FormField label="Backup gets">
          <Select
            {...(last ? invalid : {})}
            value={shown}
            onChange={(e) => {
              const v = e.target.value;
              setOther(v === OTHER);
              onChange({ ...row, minutes: v === OTHER ? "" : v });
            }}
          >
            {PRESETS.map((m) => (
              <option key={m} value={m}>
                {turnLabel(Number(m))}
              </option>
            ))}
            <option value={OTHER}>Other (minutes)</option>
            <option value={FIRST}>First come, first served</option>
          </Select>
        </FormField>
        {shown === OTHER ? (
          <FormField label="Minutes">
            <Input inputMode="numeric" value={row.minutes} onChange={(e) => onChange({ ...row, minutes: e.target.value })} className="w-28" />
          </FormField>
        ) : null}
        {last ? null : (
          <Button type="button" size="sm" variant="secondary" onClick={onRemove}>
            Remove
          </Button>
        )}
      </div>
      {error ? (
        <p id={errorId} className="m-0 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

/**
 * The backup turn ranges (owner decisions 2026-12-01): "spot opens at least N hours before: backup gets T", farthest
 * first once saved, ending with the fixed "Less than that" row. Rows stay where they are typed (the server sorts them
 * and returns each message by the row as typed).
 */
export function BackupTurnsEditor({
  label,
  hint,
  value,
  error,
  rowErrors,
  onChange,
}: Readonly<{ label: string; hint?: string; value: string[]; error: string | undefined; rowErrors: Record<string, string>; onChange: (v: string[]) => void }>) {
  const rows = value.map(parse);
  const keys = useRowKeys(value);
  const set = (next: Row[]) => onChange(next.map(text));
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1 text-sm font-semibold">{label}</legend>
      {hint ? <p className="m-0 text-xs text-muted">{hint}</p> : null}
      {error ? (
        <p className="m-0 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {rows.map((r, i) => (
          <TurnRow
            key={keys[i]}
            row={r}
            index={i}
            last={i === rows.length - 1}
            error={rowErrors[`backupTurns.${i}`]}
            onChange={(nr) => set(rows.map((x, j) => (j === i ? nr : x)))}
            onRemove={() => set(rows.filter((_, j) => j !== i))}
          />
        ))}
      </ul>
      <Button type="button" size="sm" variant="secondary" className="w-fit" onClick={() => set([...rows.slice(0, -1), { hours: "", minutes: "60" }, ...rows.slice(-1)])}>
        Add a range
      </Button>
    </fieldset>
  );
}
