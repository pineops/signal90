"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { RequestPerson } from "@/domain/w9/requests";
import { Button } from "@/ui/components/Button";
import { Chip } from "@/ui/components/Chip";
import { FormField, Input } from "@/ui/components/FormField";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { recordW9sReceivedAction } from "../_admin/actions";
import { REQUEST_STATUS } from "./request-status";

/**
 * A request's people while W-9s are kept outside Signal 90: tick each person whose W-9 arrived and record them all as
 * received with one signed date (today unless changed, never later). People on file since the request have no box.
 */
export function ReceivedList({ requestId, people, today }: Readonly<{ requestId: string; people: RequestPerson[]; today: string }>) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [signedOn, setSignedOn] = useState(today);
  const { run, busy } = useCoordAction();
  const formRef = useRef<HTMLFormElement>(null);
  const open = people.filter((p) => p.status !== "done");
  // Only people still listed without a W-9 count, so a person recorded meanwhile (on refresh) drops out of the batch.
  const chosen = open.filter((p) => ticked.has(p.userId)).map((p) => p.userId);
  const toggle = (userId: string, on: boolean) =>
    setTicked((cur) => {
      const next = new Set(cur);
      if (on) next.add(userId);
      else next.delete(userId);
      return next;
    });
  return (
    // Recorded people lose their box and the button waits for a new tick, so after a save focus goes to the list
    // itself, which stays.
    <form
      ref={formRef}
      tabIndex={-1}
      aria-label="Record W-9s received"
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => recordW9sReceivedAction({ requestId, userIds: chosen, signedOn }), () => {
          setTicked(new Set());
          formRef.current?.focus();
        });
      }}
    >
      <ul className="m-0 flex list-none flex-col divide-y divide-divider p-0">
        {people.map((p) => (
          <li key={p.userId} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
            <Link href={`/admin/users/${p.userId}#w9`}>{p.name}</Link>
            {p.status === "done" ? (
              <Chip tone="success">On file</Chip>
            ) : (
              <span className="flex flex-wrap items-center gap-3">
                <Chip tone={REQUEST_STATUS[p.status].tone}>{REQUEST_STATUS[p.status].label}</Chip>
                <label className="flex min-h-11 cursor-pointer items-center gap-2">
                  <input type="checkbox" checked={ticked.has(p.userId)} onChange={(e) => toggle(p.userId, e.target.checked)} disabled={busy} className="size-4.5 shrink-0 accent-accent" />
                  <span>
                    Received<span className="sr-only">, {p.name}</span>
                  </span>
                </label>
              </span>
            )}
          </li>
        ))}
      </ul>
      {open.length ? (
        <div className="flex flex-wrap items-end gap-3">
          <div className="md:max-w-60">
            <FormField label="Signed date" hint="The date on the signature line, for everyone ticked.">
              <Input type="date" value={signedOn} max={today} onChange={(e) => setSignedOn(e.target.value)} disabled={busy} required />
            </FormField>
          </div>
          <Button type="submit" busy={busy} disabled={chosen.length === 0}>
            Record received
          </Button>
        </div>
      ) : null}
    </form>
  );
}
