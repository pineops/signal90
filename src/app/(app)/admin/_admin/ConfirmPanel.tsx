"use client";

import type { ReactNode, Ref } from "react";
import { Button } from "@/ui/components/Button";

/**
 * A confirmation for something that cannot be undone, drawn in place of the button that opened it: the question, any
 * fields, then the confirm button and Cancel. Give it the panel ref from usePanelFocus so focus moves into it.
 */
export function ConfirmPanel({
  ref,
  label,
  message,
  confirm,
  busy,
  onConfirm,
  onCancel,
  children,
}: Readonly<{ ref: Ref<HTMLFormElement>; label: string; message: ReactNode; confirm: string; busy: boolean; onConfirm: () => void; onCancel: () => void; children?: ReactNode }>) {
  return (
    <form
      ref={ref}
      tabIndex={-1}
      aria-label={label}
      className="flex flex-col gap-2 rounded-md border border-danger-line bg-danger-soft p-3 md:max-w-120"
      onSubmit={(e) => {
        e.preventDefault();
        onConfirm();
      }}
    >
      <p className="m-0 text-sm text-danger-ink">{message}</p>
      {children}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant="danger" busy={busy}>
          {confirm}
        </Button>
        <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
