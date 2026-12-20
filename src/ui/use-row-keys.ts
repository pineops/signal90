import { useState } from "react";
import { carryRowKeys } from "@/lib/list-keys";

type Keyed<T> = { rows: readonly T[]; keys: string[]; made: number };

function keyRows<T>(rows: readonly T[], last: Keyed<T>): Keyed<T> {
  let made = last.made;
  const keys = carryRowKeys(rows, last, () => `row-${++made}`);
  return { rows, keys, made };
}

/**
 * Stable keys for the rows of an editable list with no ids (positions, addresses of concern), so a removed row takes
 * its own field state with it instead of passing it to the row below. `rows` is the list's state: the same array until
 * the list changes.
 */
export function useRowKeys<T>(rows: readonly T[]): string[] {
  const [last, setLast] = useState(() => keyRows(rows, { rows: [], keys: [], made: 0 }));
  if (last.rows === rows) return last.keys;
  // New rows: key them now and keep the result for the next render.
  const next = keyRows(rows, last);
  setLast(next);
  return next.keys;
}
