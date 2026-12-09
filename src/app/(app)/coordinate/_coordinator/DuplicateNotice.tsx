"use client";

import type { ActionResult } from "../../_personnel/result";
import { Button } from "@/ui/components/Button";
import { Notice } from "@/ui/components/Notice";

/** True when a save was refused only because it repeats a live detail (same vendor, place, start and end). */
export function isDuplicate(r: ActionResult | null): r is ActionResult & { ok: false } {
  return r !== null && !r.ok && Boolean(r.checks?.some((c) => c.check === "job.duplicate"));
}

/** After a refused duplicate: the detail it repeats, and a way to save it anyway when the second detail is meant. */
export function DuplicateNotice({ result, busy, label, onSave }: Readonly<{ result: ActionResult | null; busy: boolean; label: string; onSave: () => void }>) {
  if (!isDuplicate(result)) return null;
  return (
    <Notice tone="warning">
      <span className="flex flex-col gap-2">
        <span>{result.error}. Nothing was saved. If the second detail is meant, save it anyway.</span>
        <Button type="button" variant="secondary" size="sm" busy={busy} className="w-fit" onClick={onSave}>
          {label}
        </Button>
      </span>
    </Notice>
  );
}
