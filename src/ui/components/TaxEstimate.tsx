"use client";

import { useSyncExternalStore } from "react";
import type { Cents } from "@/domain/types";
import { dollars } from "./PayLabel";
import { DEFAULT_TAX_RATE, TAX_RATES, isTaxRateChange, parseTaxRate, rateStore, taxEstimateCents } from "./tax-estimate";

const CHANGED = "ed-tax-rate-change";
const store = rateStore(() => localStorage);
const readRate = () => store.read();

function writeRate(rate: number): void {
  store.write(rate);
  globalThis.dispatchEvent(new Event(CHANGED));
}

function subscribe(changed: () => void): () => void {
  // Another tab's change arrives as a storage event; this page's own as CHANGED.
  const fromOtherTab = (e: StorageEvent) => {
    // Only another tab's change to this rate (or clearing this site's storage) counts; other keys are ignored.
    if (!isTaxRateChange(e, localStorage)) return;
    store.storedElsewhere();
    changed();
  };
  globalThis.addEventListener("storage", fromOtherTab);
  globalThis.addEventListener(CHANGED, changed);
  return () => {
    globalThis.removeEventListener("storage", fromOtherTab);
    globalThis.removeEventListener(CHANGED, changed);
  };
}

/** The rate this browser keeps: the default on the server and until the page reads storage. */
function useTaxRate(): number {
  return useSyncExternalStore(subscribe, readRate, () => DEFAULT_TAX_RATE);
}

const NOTE = "Estimate only. Includes self-employment tax. Check with a tax preparer.";

/** Billing, Earnings: the all-in rate slider and the year's estimated federal tax on what was earned. */
export function TaxRateSlider({ earnedCents, year }: Readonly<{ earnedCents: Cents; year: number }>) {
  const rate = useTaxRate();
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="tax-rate" className="flex flex-wrap items-baseline justify-between gap-2 text-sm font-semibold">
        <span>Your all-in tax rate</span>
        <span data-numeric>{rate}%</span>
      </label>
      <input
        id="tax-rate"
        type="range"
        min={TAX_RATES[0]}
        max={TAX_RATES.at(-1)}
        step={5}
        value={rate}
        aria-valuetext={`${rate}%`}
        aria-describedby="tax-rate-help"
        onChange={(e) => writeRate(parseTaxRate(e.target.value))}
        className="h-11 w-full accent-accent"
      />
      <p id="tax-rate-help" className="m-0 text-xs text-muted">
        Use all-in: about 14% self-employment tax plus your income tax bracket. Kept only in this browser, never saved by the app.
      </p>
      <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1" data-numeric>
        <dt>Earned in {year}</dt>
        <dd className="m-0 text-right">{dollars(earnedCents)}</dd>
        <dt className="border-t border-divider pt-1 font-semibold">Estimated federal tax at {rate}%</dt>
        <dd className="m-0 border-t border-divider pt-1 text-right font-bold">{dollars(taxEstimateCents(earnedCents, rate))}</dd>
      </dl>
      <p className="m-0 text-xs text-muted">{NOTE}</p>
    </div>
  );
}

/** A detail's pay: one line of estimated tax at the rate this browser keeps. */
export function TaxEstimateLine({ payCents }: Readonly<{ payCents: Cents }>) {
  const rate = useTaxRate();
  return (
    <span className="text-sm text-muted" data-numeric title={NOTE}>
      Estimated tax at {rate}%: {dollars(taxEstimateCents(payCents, rate))}
    </span>
  );
}
