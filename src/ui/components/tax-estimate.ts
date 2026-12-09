import type { Cents } from "@/domain/types";

/**
 * The estimated federal tax a deputy sees (owner decision 2026-11-29): an all-in rate they pick, kept only in their
 * browser, never sent to the server.
 */
export const TAX_RATES = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50] as const;
export const DEFAULT_TAX_RATE = 30;
export const TAX_RATE_KEY = "ed-tax-rate";

/** The tax on `cents` at `rate` percent, to the nearest cent. */
export function taxEstimateCents(cents: Cents, rate: number): Cents {
  return Math.round((cents * rate) / 100);
}

/** A stored rate read back: one of the slider's steps, or the default for anything else (missing, edited, old). */
export function parseTaxRate(stored: string | null): number {
  const n = Number(stored);
  return (TAX_RATES as readonly number[]).includes(n) ? n : DEFAULT_TAX_RATE;
}

export type RateStorage = Pick<Storage, "getItem" | "setItem">;

/**
 * The rate kept in the browser. A rate the browser would not store (private window, blocked site data, full
 * storage) is kept in memory and wins over whatever storage still holds, until another tab stores a rate.
 */
export function rateStore(storage: () => RateStorage) {
  let unsaved: number | null = null;
  return {
    read(): number {
      if (unsaved !== null) return unsaved;
      try {
        const stored = storage().getItem(TAX_RATE_KEY);
        if (stored !== null) return parseTaxRate(stored);
      } catch {
        // Storage blocked: the default until a rate is picked.
      }
      return DEFAULT_TAX_RATE;
    },
    write(rate: number): void {
      try {
        storage().setItem(TAX_RATE_KEY, String(rate));
        unsaved = null;
      } catch {
        unsaved = rate;
      }
    },
    /** Another tab stored a rate: the stored rate counts again. */
    storedElsewhere(): void {
      unsaved = null;
    },
  };
}

/** A storage event that changes the kept rate: its key in the given storage area, or that area cleared (key null). */
export function isTaxRateChange(e: Pick<StorageEvent, "key" | "storageArea">, area: Storage | null): boolean {
  return e.storageArea === area && (e.key === null || e.key === TAX_RATE_KEY);
}
