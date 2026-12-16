import { describe, expect, test } from "vitest";
import { MAX_EMAIL_ATTACHMENT_BYTES, packW9s, type W9File } from "@/domain/invoices/email-parts";

const MB = 1024 * 1024;
const w9 = (name: string, mb: number): W9File => ({ name, invoiceIds: [name], attachment: { filename: `W-9 ${name}.pdf`, content: Buffer.alloc(Math.round(mb * MB)), contentType: "application/pdf" } });
const names = (files: W9File[]) => files.map((f) => f.name);

describe("packing W-9s under the email size cap", () => {
  test("the cap is 7,000,000 bytes of attachments, about 9.6 million once encoded for mail", () => {
    expect(MAX_EMAIL_ATTACHMENT_BYTES).toBe(7_000_000);
    // Base64 with a line break every 76 characters.
    expect(Math.ceil(MAX_EMAIL_ATTACHMENT_BYTES / 3) * 4 * (78 / 76)).toBeLessThan(9_700_000);
  });

  test("W-9s that fit beside the invoices go in the first email, in order", () => {
    const r = packW9s(1 * MB, [w9("A", 2), w9("B", 3)]);
    expect(names(r.first)).toEqual(["A", "B"]);
    expect(r.later).toEqual([]);
    expect(r.tooLarge).toEqual([]);
  });

  test("the rest follow in later emails, each under the cap, keeping their order", () => {
    const r = packW9s(1 * MB, [w9("A", 4), w9("B", 3), w9("C", 5), w9("D", 1)]);
    expect(names(r.first)).toEqual(["A"]);
    expect(r.later.map(names)).toEqual([["B"], ["C", "D"]]);
    for (const part of r.later) expect(part.reduce((n, f) => n + f.attachment.content.length, 0)).toBeLessThanOrEqual(MAX_EMAIL_ATTACHMENT_BYTES);
  });

  test("a W-9 exactly at the room left still fits", () => {
    const r = packW9s(MAX_EMAIL_ATTACHMENT_BYTES - 5 * MB, [w9("A", 5)]);
    expect(names(r.first)).toEqual(["A"]);
  });

  test("a W-9 over the cap on its own is not emailed, and the others still go", () => {
    const r = packW9s(1 * MB, [w9("A", 2), w9("Big", 6.7), w9("B", 1)]);
    expect(names(r.tooLarge)).toEqual(["Big"]);
    expect(names(r.first)).toEqual(["A", "B"]);
  });

  test("invoices over the cap on their own still go first, and every W-9 follows", () => {
    const r = packW9s(8 * MB, [w9("A", 1)]);
    expect(r.first).toEqual([]);
    expect(r.later.map(names)).toEqual([["A"]]);
  });

  test("no W-9s: one email", () => {
    expect(packW9s(1 * MB, [])).toEqual({ first: [], later: [], tooLarge: [] });
  });
});
