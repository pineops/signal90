import { describe, expect, test } from "vitest";
import { DEFAULT_TAX_RATE, TAX_RATES, TAX_RATE_KEY, isTaxRateChange, parseTaxRate, rateStore, taxEstimateCents } from "@/ui/components/tax-estimate";

describe("estimated tax", () => {
  test("the slider runs from 5% to 50% in 5% steps and starts at 30%", () => {
    expect(TAX_RATES).toEqual([5, 10, 15, 20, 25, 30, 35, 40, 45, 50]);
    expect(DEFAULT_TAX_RATE).toBe(30);
  });

  test("the estimate is the rate's share of the pay, to the nearest cent", () => {
    expect(taxEstimateCents(48000, 30)).toBe(14400);
    expect(taxEstimateCents(1248000, 25)).toBe(312000);
    expect(taxEstimateCents(33333, 15)).toBe(5000);
    expect(taxEstimateCents(0, 50)).toBe(0);
  });

  test("a stored rate reads back only when it is one of the steps; anything else is the default", () => {
    expect(parseTaxRate("25")).toBe(25);
    for (const bad of [null, "", "abc", "7", "55", "0", "-5", "30.5"]) expect(parseTaxRate(bad), String(bad)).toBe(30);
  });

  test("the browser keeps the rate; a rate it refuses to store still shows until another tab stores one", () => {
    const kept = new Map<string, string>();
    let refuse = false;
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (refuse) throw new Error("QuotaExceededError");
        kept.set(k, v);
      },
    };
    const store = rateStore(() => storage);
    expect(store.read()).toBe(30);
    store.write(5);
    expect(store.read()).toBe(5);
    expect(kept.get(TAX_RATE_KEY)).toBe("5");
    refuse = true;
    store.write(25);
    expect(store.read()).toBe(25);
    kept.set(TAX_RATE_KEY, "40");
    store.storedElsewhere();
    expect(store.read()).toBe(40);
  });

  test("blocked storage reads as the default", () => {
    const store = rateStore(() => {
      throw new Error("SecurityError");
    });
    expect(store.read()).toBe(30);
    store.write(15);
    expect(store.read()).toBe(15);
  });

  test("only another tab's change to the rate, or clearing the storage, counts as a rate change", () => {
    const area = {} as Storage;
    const other = {} as Storage;
    expect(isTaxRateChange({ key: TAX_RATE_KEY, storageArea: area }, area)).toBe(true);
    expect(isTaxRateChange({ key: null, storageArea: area }, area)).toBe(true);
    expect(isTaxRateChange({ key: "ed-scroll:/home", storageArea: area }, area)).toBe(false);
    expect(isTaxRateChange({ key: TAX_RATE_KEY, storageArea: other }, area)).toBe(false);
  });
});
