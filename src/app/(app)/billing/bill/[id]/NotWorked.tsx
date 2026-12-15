"use client";

import Link from "next/link";
import { createContext, useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { FormField, TextArea } from "@/ui/components/FormField";
import { Notice } from "@/ui/components/Notice";
import { usePanelFocus } from "@/ui/hooks/use-panel-focus";
import { reportNotWorkedAction } from "../../../_personnel/actions";
import { ActionStatus, useAction } from "../../../_personnel/use-action";

/** Called by the bill form inside NotWorked once it has billed the detail: the card is no longer offered. */
export const BilledContext = createContext<(() => void) | null>(null);

/**
 * "I didn't work it" on the person's own sign-up: `children` (the bill form, or when billing opens) and a card to
 * report a no-show with a note, confirmed first. Once recorded, one card replaces both and takes focus; the result
 * shows in the status line under it.
 */
export function NotWorked({ assignmentId, children }: Readonly<{ assignmentId: string; children: ReactNode }>) {
  const titleId = useId();
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState(false);
  const [billed, setBilled] = useState(false);
  const onBilled = useCallback(() => setBilled(true), []);
  const { run, busy, result } = useAction();
  const { panelRef, triggerRef } = usePanelFocus(confirming);
  const doneRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  return (
    <>
      {done ? (
        <Card aria-labelledby={titleId}>
          <h2 id={titleId} ref={doneRef} tabIndex={-1} className="m-0 text-title font-semibold outline-none md:text-base">
            No-show recorded
          </h2>
          <Link href="/billing" className="inline-flex min-h-11 w-fit items-center font-semibold">
            Back to billing
          </Link>
        </Card>
      ) : (
        <>
          <BilledContext.Provider value={onBilled}>{children}</BilledContext.Provider>
          {billed ? null : (
            <Card aria-labelledby={titleId}>
              <CardTitle>
                <span id={titleId}>Didn&apos;t work this detail?</span>
              </CardTitle>
              <p className="m-0">If you were signed up but did not work it, tell the coordinator instead of billing it.</p>
              {/* A real submit, so the browser's required check runs before the confirm step opens. */}
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  setConfirming(true);
                }}
              >
                <FormField label="Note for the coordinator" hint="Say why, such as sick or who covered it.">
                  <TextArea value={note} onChange={(e) => setNote(e.target.value)} required maxLength={500} />
                </FormField>
                {confirming ? (
                  <div ref={panelRef} tabIndex={-1} className="flex flex-col gap-2.5">
                    <Notice tone="warning" as="div">
                      This records a no-show. Only a coordinator can undo it.
                    </Notice>
                    <div className="flex flex-wrap gap-2">
                      {/* No refresh: the page would fall to "Nothing to bill here"; the done card says what happened instead. */}
                      <Button type="button" variant="danger" busy={busy} onClick={() => run(() => reportNotWorkedAction({ assignmentId, note }), () => setDone(true), false)}>
                        Record no-show
                      </Button>
                      <Button type="button" variant="secondary" onClick={() => setConfirming(false)}>
                        Back
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button ref={triggerRef} type="submit" variant="secondary" className="w-fit">
                    I didn&apos;t work it
                  </Button>
                )}
              </form>
            </Card>
          )}
        </>
      )}
      {/* One live region, in the same place in both states, so the result is announced when the card swaps. */}
      <ActionStatus result={result} />
    </>
  );
}
