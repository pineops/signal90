"use client";

import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { FormField, Input, Select } from "@/ui/components/FormField";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { usePanelFocus } from "@/ui/hooks/use-panel-focus";
import { decideReviewItemAction, reviewChangeAction, startReviewAction } from "../_admin/actions";
import { CheckGroup } from "../_admin/forms";

type Option = { id: string; name: string };
type StaffRole = "personnel" | "coordinator" | "admin" | "assistant_coordinator";
/** What the editor starts from, for a person (not a vendor login). */
export type EditableAccess = { role: StaffRole; rankId: string; flagIds: string[]; ranks: Option[]; flags: Option[]; canAdmin: boolean };

/**
 * Needs change for a person: change the role, rank and special flags right here, with a reason, under the same rules
 * as the profile and bulk edit. Saving records the decision as Changed, with the before and after in the report.
 */
function ChangeEditor({ itemId, access, onClose }: Readonly<{ itemId: string; access: EditableAccess; onClose: () => void }>) {
  const [role, setRole] = useState<StaffRole>(access.role);
  const [rankId, setRankId] = useState(access.rankId);
  const [flagIds, setFlagIds] = useState(access.flagIds);
  const [reason, setReason] = useState("");
  const { run, busy } = useCoordAction();
  const flagOptions = access.flags;
  return (
    <form
      className="flex w-full flex-col gap-3 rounded-md border border-line p-3 md:w-96"
      onSubmit={(e) => {
        e.preventDefault();
        run(() =>
          reviewChangeAction(itemId, {
            ...(role === access.role ? {} : { role }),
            ...(rankId === access.rankId ? {} : { rankId: rankId || null }),
            addFlagIds: flagIds.filter((id) => !access.flagIds.includes(id)),
            removeFlagIds: access.flagIds.filter((id) => !flagIds.includes(id)),
            reason,
          }),
        );
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="Role">
          <Select value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
            <option value="personnel">Personnel</option>
            <option value="assistant_coordinator">Assistant coordinator</option>
            <option value="coordinator">Coordinator</option>
            {access.canAdmin || access.role === "admin" ? <option value="admin">Admin</option> : null}
          </Select>
        </FormField>
        <FormField label="Rank">
          <Select value={rankId} onChange={(e) => setRankId(e.target.value)}>
            <option value="">No rank</option>
            {access.ranks.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </FormField>
      </div>
      {flagOptions.length ? <CheckGroup legend="Special flags" options={flagOptions} value={flagIds} onChange={setFlagIds} /> : null}
      <FormField label="Reason" hint="Kept in the audit log and the review report.">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} />
      </FormField>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" busy={busy}>
          Save change
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onClose}>
          Close
        </Button>
      </div>
    </form>
  );
}

export function StartReview() {
  const { run, busy } = useCoordAction();
  return (
    <Button busy={busy} onClick={() => run(() => startReviewAction())} className="w-full md:w-fit">
      Start access review
    </Button>
  );
}

/**
 * Keep, needs change (with a note) or turn off one account. Turning off is the same departure flow as on the
 * person's page: it asks for the last day, and the reason is "Access review".
 */
export function DecideItem({ itemId, name, canDeactivate, today, access }: Readonly<{ itemId: string; name: string; canDeactivate: boolean; today: string; access?: EditableAccess }>) {
  const [mode, setMode] = useState<"idle" | "change" | "deactivate">("idle");
  const [note, setNote] = useState("");
  const [lastDay, setLastDay] = useState(today);
  const { run, busy } = useCoordAction();
  const { panelRef: changePanel, triggerRef: changeTrigger } = usePanelFocus(mode === "change");
  const { panelRef: offPanel, triggerRef: offTrigger } = usePanelFocus<HTMLFormElement>(mode === "deactivate");
  if (mode === "change" && access)
    return (
      <div ref={changePanel} tabIndex={-1}>
        <ChangeEditor itemId={itemId} access={access} onClose={() => setMode("idle")} />
      </div>
    );
  if (mode === "change")
    return (
      <div ref={changePanel} tabIndex={-1}>
        <form
          className="flex w-full flex-col gap-2 md:w-80"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => decideReviewItemAction({ itemId, decision: "change", note }));
          }}
        >
          <FormField label="What needs to change">
            <Input value={note} onChange={(e) => setNote(e.target.value)} required maxLength={500} />
          </FormField>
          <div className="flex gap-2">
            <Button type="submit" size="sm" busy={busy}>
              Record change
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={() => setMode("idle")}>
              Close
            </Button>
          </div>
        </form>
      </div>
    );
  if (mode === "deactivate")
    return (
      <form
        ref={offPanel}
        tabIndex={-1}
        className="flex w-full flex-col gap-2 rounded-md border border-danger-line bg-danger-soft p-3 md:w-80"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => decideReviewItemAction({ itemId, decision: "deactivate", note: "", lastDay }));
        }}
      >
        <p className="m-0 text-sm text-danger-ink">Turn off {name}&apos;s account? They are signed out and cannot sign in. Their sign-ups after the last day are removed.</p>
        <FormField label="Last day" hint="Today or earlier.">
          <Input type="date" value={lastDay} max={today} onChange={(e) => setLastDay(e.target.value)} required />
        </FormField>
        <div className="flex gap-2">
          <Button type="submit" size="sm" variant="danger" busy={busy}>
            Turn off account
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setMode("idle")}>
            Close
          </Button>
        </div>
      </form>
    );
  return (
    <>
      <Button size="sm" busy={busy} aria-label={`Keep ${name}`} onClick={() => run(() => decideReviewItemAction({ itemId, decision: "keep", note: "" }))}>
        Keep
      </Button>
      <Button ref={changeTrigger} size="sm" variant="secondary" aria-label={`Needs change: ${name}`} onClick={() => setMode("change")}>
        Needs change
      </Button>
      {canDeactivate ? (
        <Button ref={offTrigger} size="sm" variant="secondary" aria-label={`Turn off ${name}`} onClick={() => setMode("deactivate")}>
          Turn off
        </Button>
      ) : null}
    </>
  );
}
