import { deflateSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { PDFParse } from "pdf-parse";
import { pdfLogoBox, renderInvoicePdf, type InvoicePdfData } from "@/lib/pdf/invoice-pdf";
import { agencyInstant } from "@/domain/time/agency-time";
import { runInMode } from "@/db/client";
import { catalog, drawnText, figures, flat, readStructure, type StructNode } from "./structure";

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** A valid 2x2 red RGB PNG. */
function tinyPng(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.from([0, 255, 0, 0, 255, 0, 0]);
  const raw = Buffer.concat([row, row]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function data(over: Partial<InvoicePdfData> = {}): InvoicePdfData {
  return {
    number: "ED-000042",
    revision: 0,
    kind: "detail",
    issuedAt: agencyInstant(2026, 12, 5, 9, 0),
    vendor: { name: "Lakeside Stadium", billingEmails: ["ap@lakeside.example"] },
    job: {
      number: 17,
      title: "Stadium security",
      location: "100 Main St, Cedar Springs",
      startAt: agencyInstant(2026, 12, 4, 17, 30),
      endAt: agencyInstant(2026, 12, 4, 21, 30),
    },
    payee: { name: "Dana Whitaker", mailingAddress: "12 Oak Lane\nCedar Springs, FL 32403", email: "dana@example.test" },
    agency: {
      name: "Bayside County Sheriff's Office",
      sheriffName: "Jane Doe",
      address: "1 Courthouse Sq",
      phone: "555-555-0100",
      website: "https://sheriff.example",
      logo: null,
    },
    workedMinutes: 240,
    minutes: 360,
    minimumMinutes: 240,
    minimumApplied: false,
    rateCents: 7500,
    totalCents: 45000,
    paid: null,
    replyTo: "billing@sheriff.example",
    ...over,
  };
}

async function text(pdf: Buffer): Promise<string> {
  const parser = new PDFParse({ data: new Uint8Array(pdf) });
  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy();
  }
}

describe("renderInvoicePdf", () => {
  test("contains the number, payee, amount and reply-to address", async () => {
    const t = await text(await renderInvoicePdf(data()));
    expect(t).toContain("ED-000042");
    expect(t).toContain("Dana Whitaker");
    expect(t).toContain("$450.00");
    expect(t).toContain("$75.00/hr");
    expect(t).toContain("billing@sheriff.example");
    expect(t).toContain("Make payment to the payee named above.");
    expect(t).toContain("Fri, Dec 4, 2026, 5:30 PM to 9:30 PM");
  });

  test("shows the payee mailing address and email", async () => {
    const t = await text(await renderInvoicePdf(data()));
    expect(t).toContain("12 Oak Lane");
    expect(t).toContain("Cedar Springs, FL 32403");
    expect(t).toContain("dana@example.test");
  });

  test("shows Revised only when the revision is above zero", async () => {
    const zero = await text(await renderInvoicePdf(data({ revision: 0 })));
    expect(zero).not.toContain("Revised");
    expect(zero).not.toContain("Revision");
    const t = await text(await renderInvoicePdf(data({ revision: 2 })));
    expect(t).toContain("Revised");
    expect(t).toContain("Revision 2");
  });

  test("shows the minimum note only when the minimum raised the billed time", async () => {
    const raised = await text(await renderInvoicePdf(data({ workedMinutes: 120, minutes: 240, minimumApplied: true, totalCents: 30000 })));
    expect(raised).toContain("4-hour minimum applied");
    const notRaised = await text(await renderInvoicePdf(data({ workedMinutes: 240, minutes: 240, totalCents: 30000 })));
    expect(notRaised).not.toContain("minimum applied");
  });

  test("the note uses the resolved minimum in hours", async () => {
    const t = await text(await renderInvoicePdf(data({ workedMinutes: 60, minutes: 180, minimumMinutes: 180, minimumApplied: true, totalCents: 22500 })));
    expect(t).toContain("3-hour minimum applied");
  });

  test("contains the agency name and the sheriff's name, only when set", async () => {
    const t = await text(await renderInvoicePdf(data()));
    expect(t).toContain("Bayside County Sheriff's Office");
    expect(t).toContain("Sheriff Jane Doe");
    const none = await text(
      await renderInvoicePdf(data({ agency: { ...data().agency, sheriffName: "" } })),
    );
    expect(none).not.toContain("Sheriff Jane");
    expect(none).not.toMatch(/Sheriff\s*\n/);
  });

  test("embeds the logo when set and renders without one", async () => {
    const without = await renderInvoicePdf(data());
    const withLogo = await renderInvoicePdf(data({ agency: { ...data().agency, logo: { bytes: tinyPng(), mimeType: "image/png" } } }));
    expect(without.includes(Buffer.from("/Subtype /Image"))).toBe(false);
    expect(withLogo.includes(Buffer.from("/Subtype /Image"))).toBe(true);
  });

  test("a wide logo takes the wide header slot and a square or tall one the square slot, contained", () => {
    expect(pdfLogoBox({ width: 512, height: 171 })).toEqual({ width: 150, height: 50 });
    expect(pdfLogoBox({ width: 512, height: 512 })).toEqual({ width: 56, height: 56 });
    expect(pdfLogoBox({ width: 171, height: 512 })).toEqual({ width: 19, height: 56 });
    expect(pdfLogoBox({})).toEqual({ width: 56, height: 56 });
  });

  test("shows PAID with the reference when paid", async () => {
    const t = await text(
      await renderInvoicePdf(data({ paid: { method: "Check", reference: "CHK-9981", paidAt: agencyInstant(2026, 12, 20, 10, 0) } })),
    );
    expect(t).toContain("PAID");
    expect(t).toContain("CHK-9981");
    expect(await text(await renderInvoicePdf(data()))).not.toContain("PAID");
  });

  test("formats thousands with a separator", async () => {
    const t = await text(await renderInvoicePdf(data({ totalCents: 123450 })));
    expect(t).toContain("$1,234.50");
  });

  test("omits empty agency lines, address lines and payment parts", async () => {
    const t = await text(
      await renderInvoicePdf(
        data({
          agency: { ...data().agency, address: "", phone: "", website: "" },
          payee: { ...data().payee, mailingAddress: "" },
          paid: { method: "", reference: "", paidAt: agencyInstant(2026, 12, 20, 10, 0) },
        }),
      ),
    );
    expect(t.split("-- 1 of 1")[0].trim()).not.toMatch(/\n\s*\n/);
    expect(t).not.toContain(", ,");
    expect(t).toMatch(/PAID Sun, Dec 20, 2026\s*\n/);
    const m = await text(await renderInvoicePdf(data({ paid: { method: "Check", reference: "", paidAt: agencyInstant(2026, 12, 20, 10, 0) } })));
    expect(m).toContain("PAID Sun, Dec 20, 2026, Check");
    expect(m).not.toContain("reference");
  });

  test("falls back to a plain sentence when there is no reply-to address", async () => {
    const t = await text(await renderInvoicePdf(data({ replyTo: "" })));
    expect(t).toContain("Payment questions or disputes: contact the agency");
  });

  test("late cancellation invoices have no hours worked line and no minimum note", async () => {
    const t = await text(await renderInvoicePdf(data({ kind: "late_cancel", workedMinutes: 0, minutes: 240, minimumMinutes: 240, minimumApplied: true, totalCents: 30000 })));
    expect(t).toContain("Late cancellation by the vendor");
    expect(t).toContain("Hours billed");
    expect(t).not.toContain("Hours worked");
    expect(t).not.toContain("minimum applied");
    expect(await text(await renderInvoicePdf(data()))).not.toContain("Late cancellation");
  });

  test("the invoice is tagged: title, Pay to and Job as headings, the bill as a table with row headers, the logo described", async () => {
    const withLogo = data({ agency: { ...data().agency, logo: { bytes: tinyPng(), mimeType: "image/png" } }, workedMinutes: 240, minutes: 240, totalCents: 30000 });
    const lines = flat(await readStructure(await renderInvoicePdf(withLogo)));
    expect(lines).toEqual(expect.arrayContaining(["H1 Invoice", "H2 Pay to", "H2 Job", "TH Hours worked", "TD 4", "TH Rate", "TD $75.00/hr", "TH Total due", "TD $300.00"]));
    expect(figures(lines)).toEqual(["Bayside County Sheriff's Office logo"]);
  });

  test("the invoice passes the catalog checks", async () => {
    expect(await catalog(await renderInvoicePdf(data()))).toMatchObject({ lang: "en-US", title: "Invoice ED-000042", pdfua: true });
  });

  test("in training the band is on a one-page invoice and read once", async () => {
    const pdf = await runInMode("training", () => renderInvoicePdf(data()));
    expect(await text(pdf)).toContain("TRAINING");
    expect(flat(await readStructure(pdf)).filter((l) => l.includes("TRAINING"))).toHaveLength(1);
    expect(await text(await renderInvoicePdf(data()))).not.toContain("TRAINING");
  });

  test("a vendor name that runs onto a second page leaves the number and date beside the title on the first", async () => {
    const name = Array.from({ length: 80 }, (_, i) => `Line ${i + 1}`).join("\n");
    const pdf = await renderInvoicePdf(data({ vendor: { name, billingEmails: ["ap@lakeside.example"] } }));
    const first = await drawnText(pdf, 1);
    const title = first.find((t) => t.str === "Invoice")!;
    const number = first.find((t) => t.str === "ED-000042");
    expect(number).toBeDefined();
    // Level with the title: within one line of its top, on page 1.
    expect(Math.abs(number!.y + number!.height - (title.y + title.height))).toBeLessThan(12);
    expect((await drawnText(pdf, 2)).some((t) => t.str === "ED-000042")).toBe(false);
    // Read in the same order as on a short invoice: the title, Billed to, then the number.
    const lines = flat(await readStructure(pdf));
    expect(lines.indexOf("P ED-000042")).toBeGreaterThan(lines.findIndex((l) => l.startsWith("P Billed to Line 1")));
  });

  test("an agency header tall enough to push the title to page 2 takes the number and date with it", async () => {
    // 52 address lines end the header just above the bottom margin, with no room left for the title.
    const address = Array.from({ length: 52 }, (_, i) => `Floor ${i + 1}`).join("\n");
    const pdf = await renderInvoicePdf(data({ agency: { ...data().agency, sheriffName: "", phone: "", website: "", address } }));
    const first = await drawnText(pdf, 1);
    const second = await drawnText(pdf, 2);
    expect(first.some((t) => t.str === "Floor 52")).toBe(true);
    const title = second.find((t) => t.str === "Invoice");
    expect(title).toBeDefined();
    const number = second.find((t) => t.str === "ED-000042");
    expect(number).toBeDefined();
    expect(Math.abs(number!.y + number!.height - (title!.y + title!.height))).toBeLessThan(12);
    expect(second.some((t) => t.str.startsWith("Issued "))).toBe(true);
    expect(first.some((t) => t.str === "ED-000042" || t.str.startsWith("Issued "))).toBe(false);
  });

  test("in training the band's line is drawn once on the first page, so copying or extracting it gives it once", async () => {
    const pdf = await runInMode("training", () => renderInvoicePdf(data()));
    expect((await text(pdf)).match(/TRAINING: practice data only\. This is not a real record\./g)).toHaveLength(1);
    expect((await drawnText(pdf, 1)).filter((t) => t.str.includes("TRAINING"))).toHaveLength(1);
  });

  test("an agency with no logo, address or phone still renders and is tagged", async () => {
    const lines = flat(await readStructure(await renderInvoicePdf(data({ agency: { name: "Bayside County Sheriff's Office", sheriffName: "", address: "", phone: "", website: "", logo: null } }))));
    expect(lines).toContain("H1 Invoice");
    expect(figures(lines)).toEqual([]);
  });

  test("a paid, revised invoice is one page and says so in its structure", async () => {
    const pdf = await renderInvoicePdf(data({ revision: 1, paid: { method: "Check", reference: "CHK-1", paidAt: agencyInstant(2026, 12, 20, 10, 0) } }));
    const parser = new PDFParse({ data: new Uint8Array(pdf) });
    try {
      expect((await parser.getText()).total).toBe(1);
    } finally {
      await parser.destroy();
    }
    expect(flat(await readStructure(pdf))).toEqual(expect.arrayContaining(["TH Total", "TH Amount due", "TD $0.00"]));
  });

  test("the total is the closing row of the bill table, under the hours and the rate", async () => {
    const tables: StructNode[] = [];
    const walk = (n: StructNode) => (n.role === "Table" ? tables.push(n) : n.children.forEach(walk));
    walk(await readStructure(await renderInvoicePdf(data())));
    const bill = tables.find((t) => flat(t).includes("TH Hours worked"))!;
    expect(flat(bill).slice(-4)).toEqual(["TFoot", "TR", "TH Total due", "TD $450.00"]);
    const total = (await drawnText(await renderInvoicePdf(data()), 1)).find((t) => t.str === "Total due")!;
    expect(total.height).toBeCloseTo(13, 0);
  });

  test("a long payment reference stays inside the PAID box", async () => {
    const reference = "R".repeat(20) + " " + "ref".repeat(30);
    const pdf = await renderInvoicePdf(data({ paid: { method: "Check", reference, paidAt: agencyInstant(2026, 12, 20, 10, 0) } }));
    const items = (await drawnText(pdf, 1)).filter((t) => t.str.includes("ref") || t.str.includes("RRR") || t.str.startsWith("PAID"));
    expect(items.length).toBeGreaterThan(1);
    // The box's right edge is the page's right margin (612 - 48), less its 9.5 pt inset.
    for (const t of items) expect(t.x + t.width).toBeLessThanOrEqual(612 - 48 - 9.5 + 0.5);
  });

  test("a long vendor name wraps clear of Revised and the revision number on the right", async () => {
    const pdf = await renderInvoicePdf(data({ revision: 2, vendor: { name: "Alpha ".repeat(20).trim(), billingEmails: [] } }));
    const items = await drawnText(pdf, 1);
    const rightEdge = Math.min(...items.filter((t) => ["Revised", "Revision 2", "ED-000042"].includes(t.str) || t.str.startsWith("Issued")).map((t) => t.x));
    const left = items.filter((t) => t.str.includes("Alpha") || t.str.startsWith("Billed to"));
    expect(left.length).toBeGreaterThan(1);
    for (const t of left) expect(t.x + t.width).toBeLessThanOrEqual(rightEdge);
  });
});
