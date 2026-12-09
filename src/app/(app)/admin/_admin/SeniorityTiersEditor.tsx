"use client";

import { useId } from "react";
import { MAX_TIER_ROWS, tierOpeningTexts } from "@/domain/settings/seniority-tiers";
import { Button } from "@/ui/components/Button";
import { FormField, Input } from "@/ui/components/FormField";
import { useRowKeys } from "@/ui/use-row-keys";

type Row = { years: string; minutes: string };

const parse = (text: string): Row => {
  const [years = "", minutes = ""] = text.split("|");
  return { years, minutes };
};
const text = (r: Row) => `${r.years.trim()}|${r.minutes.trim()}`;
const whole = (s: string) => (s.trim() === "" ? Number.NaN : Number(s));

function TierRow({
  row,
  index,
  error,
  onChange,
  onRemove,
}: Readonly<{ row: Row; index: number; error: string | undefined; onChange: (r: Row) => void; onRemove: () => void }>) {
  const first = index === 0;
  // A refused row marks its first control, so a refused save can focus it, and that control reads the message.
  const errorId = useId();
  const invalid = error ? { "aria-invalid": true, "aria-describedby": errorId } : {};
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border border-divider p-3" aria-label={`Range ${index + 1}`}>
      <div className="flex flex-wrap items-end gap-3">
        {first ? (
          <p className="m-0 min-h-11 content-center text-sm font-semibold">From 0 years</p>
        ) : (
          <FormField label="From (years of service)">
            <Input {...invalid} inputMode="numeric" value={row.years} onChange={(e) => onChange({ ...row, years: e.target.value })} className="w-28" />
          </FormField>
        )}
        <FormField label="Minutes before the release time">
          <Input {...(first ? invalid : {})} inputMode="numeric" value={row.minutes} onChange={(e) => onChange({ ...row, minutes: e.target.value })} className="w-28" />
        </FormField>
        {first ? null : (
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
 * The years of service ranges (owner decision 2026-12-03): "from N years: details open M minutes before the release
 * time". The first range always starts at 0 years. Rows are checked as typed: years go up, minutes never go down.
 * Below them, when each range opens at the release time entered above ("HH:MM").
 */
export function SeniorityTiersEditor({
  label,
  hint,
  value,
  error,
  rowErrors,
  onChange,
  releaseTime,
}: Readonly<{ label: string; hint?: string; value: string[]; error: string | undefined; rowErrors: Record<string, string>; onChange: (v: string[]) => void; releaseTime: string }>) {
  const rows = value.length ? value.map(parse) : [{ years: "0", minutes: "0" }];
  const openings = tierOpeningTexts(
    rows.map((r) => ({ fromYears: whole(r.years), minutesEarly: whole(r.minutes) })),
    releaseTime,
  );
  const keys = useRowKeys(value);
  const set = (next: Row[]) => onChange(next.map(text));
  const last = rows.at(-1)!;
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
          <TierRow
            key={keys[i] ?? i}
            row={r}
            index={i}
            error={rowErrors[`seniorityTiers.${i}`]}
            onChange={(nr) => set(rows.map((x, j) => (j === i ? nr : x)))}
            onRemove={() => set(rows.filter((_, j) => j !== i))}
          />
        ))}
      </ul>
      {rows.length < MAX_TIER_ROWS ? (
        <Button type="button" size="sm" variant="secondary" className="w-fit" onClick={() => set([...rows, { years: "", minutes: last.minutes }])}>
          Add a range
        </Button>
      ) : null}
      {openings.length ? (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-sm text-muted" aria-label="When each range opens">
          {openings.map((o) => (
            <li key={o}>{o}</li>
          ))}
        </ul>
      ) : null}
    </fieldset>
  );
}
