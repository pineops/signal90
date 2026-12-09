import { describe, expect, test } from "vitest";
import { invoiceHref, parseInvoiceRef } from "@/domain/links";

const refOf = (n: number, prefix: string) => decodeURIComponent(invoiceHref({ number: n }, prefix).slice("/invoices/".length));

describe("invoice addresses made under an earlier prefix", () => {
  test("a prefix ending in a digit reads back to the same invoice once it is an earlier prefix", () => {
    expect(parseInvoiceRef(refOf(4, "INV2"), "ED-")).toBe(2000004);
    expect(parseInvoiceRef(refOf(4, "INV2"), "ED-", ["INV2"])).toBe(4);
    expect(parseInvoiceRef(refOf(1234567, "INV2"), "ED-", ["INV2"])).toBe(1234567);
  });

  test("overlapping earlier prefixes read back to the invoice the longer one made", () => {
    // INV2 came first, then INV, then ED-: settings keep ["INV", "INV2"].
    expect(parseInvoiceRef(refOf(4, "INV2"), "ED-", ["INV", "INV2"])).toBe(4);
    expect(parseInvoiceRef(refOf(4, "INV"), "ED-", ["INV", "INV2"])).toBe(4);
  });

  test("a current address keeps its invoice when an earlier prefix could also have made it", () => {
    // The prefix went from "1" to "": /invoices/1000004 is invoice 1000004 now, not invoice 4.
    expect(parseInvoiceRef(refOf(1000004, ""), "", ["1"])).toBe(1000004);
    expect(parseInvoiceRef(refOf(4, ""), "", ["1"])).toBe(4);
    expect(parseInvoiceRef(refOf(1000004, "ED-"), "ED-", ["ED-1"])).toBe(1000004);
  });

  test("any earlier prefix the settings accept reads back", () => {
    for (const prefix of ["2026-", "#", "A b/", "INV-2026-", "INV2"]) expect(parseInvoiceRef(refOf(4, prefix), "ED-", ["X1", prefix]), prefix).toBe(4);
  });

  test("the current prefix still comes first, and a ref no earlier prefix made falls back to the general form", () => {
    expect(parseInvoiceRef(refOf(4, "ED-"), "ED-", ["INV2"])).toBe(4);
    expect(parseInvoiceRef("INV000123", "ED-", ["INV2"])).toBe(123);
    // Not how INV2 writes a number (it pads to six digits), so INV2 did not make it.
    expect(parseInvoiceRef("INV24", "ED-", ["INV2"])).toBe(24);
    expect(parseInvoiceRef("01a22321-0000-4000-8000-000000000000", "ED-", ["INV2"])).toBeNull();
  });
});
