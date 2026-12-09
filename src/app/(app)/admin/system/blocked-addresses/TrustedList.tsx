"use client";

import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { FormField, Input } from "@/ui/components/FormField";
import { useCoordAction } from "../../../coordinate/_coordinator/status";
import { addTrustedAddressAction, removeTrustedAddressAction } from "../_system/actions";

export type TrustedRow = { id: string; network: string; label: string; added: string };

const MONO = "[font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace]";

function Remove({ row }: Readonly<{ row: TrustedRow }>) {
  const { run, busy } = useCoordAction();
  return (
    <Button type="button" size="sm" variant="secondary" busy={busy} onClick={() => run(() => removeTrustedAddressAction(row.id))} aria-label={`Stop trusting ${row.label}, ${row.network}`}>
      Remove
    </Button>
  );
}

/**
 * Office addresses the sign-in block skips, with a form to add one. `mine` is the admin's own address when the block
 * would count it, offered as Use my address for an admin signed in at the office.
 */
export function TrustedList({ rows, mine }: Readonly<{ rows: TrustedRow[]; mine: string | null }>) {
  const { run, busy } = useCoordAction();
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  return (
    <Card aria-labelledby="trusted-title" className="flex max-w-240 flex-col gap-3">
      <CardTitle>
        <span id="trusted-title">Trusted office addresses</span>
      </CardTitle>
      <p className="m-0 text-sm text-muted">
        Many people signing in from one office share one address. The block never counts or blocks these addresses; each account still has its own limit on failed sign-ins.
      </p>
      {rows.length > 0 ? (
        <ul className="m-0 list-none divide-y divide-divider border-y border-divider p-0">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="font-semibold text-ink">{r.label}</span>
                <span className="text-sm text-muted">
                  <span className={MONO}>{r.network}</span>, added {r.added}
                </span>
              </div>
              <Remove row={r} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-sm">No address is trusted.</p>
      )}
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => addTrustedAddressAction({ address, label }), () => {
            setAddress("");
            setLabel("");
          });
        }}
      >
        <div className="grid gap-3 md:grid-cols-2">
          <FormField label="Address or range" hint="Such as 203.0.113.7, or 203.0.113.0/24 for a range.">
            <Input value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" spellCheck={false} required />
          </FormField>
          <FormField label="Name" hint="Such as Main office.">
            <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} required />
          </FormField>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" busy={busy}>
            Add trusted address
          </Button>
          {mine ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => setAddress(mine)}>
              Use my address
            </Button>
          ) : null}
        </div>
      </form>
    </Card>
  );
}
