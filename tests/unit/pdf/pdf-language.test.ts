import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { renderInvoicePdf } from "@/lib/pdf/invoice-pdf";
import { agencyInstant } from "@/domain/time/agency-time";

const PDF_DIR = join(__dirname, "../../../src/lib/pdf");

test("every PDF document Signal 90 makes states its language as US English", () => {
  for (const file of readdirSync(PDF_DIR).filter((f) => f.endsWith(".tsx"))) {
    const source = readFileSync(join(PDF_DIR, file), "utf8");
    for (const tag of source.match(/<Document\b[^>]*>/g) ?? []) expect(tag, file).toContain('language="en-US"');
  }
});

test("a rendered PDF carries the language in its catalog", async () => {
  const pdf = await renderInvoicePdf({
    number: "ED-000042",
    revision: 0,
    kind: "detail",
    issuedAt: agencyInstant(2026, 12, 5, 9, 0),
    vendor: { name: "Lakeside Stadium", billingEmails: ["ap@lakeside.example"] },
    job: { number: 17, title: "Stadium security", location: "", startAt: agencyInstant(2026, 12, 4, 17, 30), endAt: agencyInstant(2026, 12, 4, 21, 30) },
    payee: { name: "Dana Whitaker", mailingAddress: "12 Oak Lane", email: "dana@example.test" },
    agency: { name: "Bayside County Sheriff's Office", sheriffName: "", address: "", phone: "", website: "", logo: null },
    workedMinutes: 240,
    minutes: 240,
    minimumMinutes: 0,
    minimumApplied: false,
    rateCents: 7500,
    totalCents: 30000,
    paid: null,
    replyTo: "billing@sheriff.example",
  });
  expect(pdf.toString("latin1")).toMatch(/\/Lang\s*\(en-US\)/);
});
