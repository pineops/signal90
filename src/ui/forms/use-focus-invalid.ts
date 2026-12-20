"use client";

import { useEffect, useRef } from "react";
import { focusFirstInvalid } from "./invalid-fields";

/** A form ref that moves focus to the first invalid field each time a save comes back refused over its fields. */
export function useFocusFirstInvalid(error: { ok: boolean; fields?: Record<string, string> } | null | undefined) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (error && !error.ok && error.fields && Object.keys(error.fields).length) focusFirstInvalid(ref.current);
  }, [error]);
  return ref;
}
