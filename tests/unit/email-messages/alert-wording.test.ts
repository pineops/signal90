import { describe, expect, test } from "vitest";
import { ALERT_DEFAULTS, DETAIL_FACTS, INVOICE_FACTS } from "@/domain/email-messages/alert-defaults";
import { MESSAGES, type MessageKey } from "@/domain/email-messages/catalog";
import { placeholdersIn, renderMessage } from "@/domain/email-messages/render";
import { sampleValues } from "@/domain/email-messages/placeholders";
import { senderAddress } from "@/lib/email/provider";

/** Every alert email the Email messages list shows. */
const listed = (Object.entries(MESSAGES) as Array<[MessageKey, (typeof MESSAGES)[MessageKey]]>).filter(([k, d]) => !d.hidden && k in ALERT_DEFAULTS);

describe("real wording for every alert email (owner request 2026-11-28)", () => {
  test("every listed alert type has its own subject, body and sample, not the alert's title and text", () => {
    const generic = (Object.entries(MESSAGES) as Array<[string, (typeof MESSAGES)[MessageKey]]>).filter(([, d]) => !d.hidden && d.subject === "{{alert.title}}" && !d.sample).map(([k]) => k);
    expect(generic).toEqual(["settings.email_replaced"]);
    const subjects = new Set(listed.map(([, d]) => d.subject));
    expect(subjects.size).toBeGreaterThan(listed.length - 5);
  });

  test.each(listed)("%s: its placeholders carry the facts of its kind", (_key, d) => {
    const kinds = { invoice: INVOICE_FACTS, detail: DETAIL_FACTS, none: [] };
    const facts = kinds[d.facts ?? "none"];
    for (const f of facts) expect(d.placeholders).toContain(f);
    for (const used of [...placeholdersIn(d.subject), ...placeholdersIn(d.body)]) expect(d.placeholders, used).toContain(used);
  });

  test.each(listed)("%s: the default renders with its own sample and no empty placeholder", (_key, d) => {
    const values = { ...sampleValues(), "alert.title": d.sample!.title, "alert.body": d.sample!.body };
    for (const used of [...placeholdersIn(d.subject), ...placeholdersIn(d.body)]) expect(values[used as keyof typeof values], used).toBeTruthy();
    const r = renderMessage({ subject: d.subject, body: d.body }, values);
    expect(r.subject).not.toMatch(/\{\{|\}\}/);
    expect(r.text).not.toMatch(/\{\{|\}\}/);
    expect(r.text).not.toMatch(/[\u2014\u2013]/);
  });

  test("the invoice review email names who billed, the vendor, the detail, the hours, the amount and the numbered link", () => {
    const d = MESSAGES["invoice.review_waiting"];
    const r = renderMessage({ subject: d.subject, body: d.body }, { ...sampleValues(), "alert.title": d.sample!.title, "alert.body": d.sample!.body });
    expect(r.subject).toBe("Invoice ED-000004 from Jordan Example is waiting for review");
    for (const fact of ["Jordan Example", "Springfield Stadium", "Detail #1042 Stadium security", "6 hours", "$420.00", "/jobs/1042"]) expect(r.text).toContain(fact);
  });

  test("each preview sample is the type's own, never another type's", () => {
    const changed = MESSAGES["job.changed"].sample!;
    const review = MESSAGES["invoice.review_waiting"].sample!;
    expect(changed.title).toMatch(/^Detail changed/);
    expect(review.title).toMatch(/^Invoice ED-000004 from/);
    const titles = listed.map(([, d]) => d.sample!.title);
    // Two types that are one and the same alert share a sample; nothing else does.
    expect(new Set(titles).size).toBe(titles.length - 1);
  });

  test("the email about the client secret says when it expires", () => {
    const d = MESSAGES["server.email_secret_expiring"];
    const r = renderMessage({ subject: d.subject, body: d.body }, { ...sampleValues(), "alert.title": d.sample!.title, "alert.body": d.sample!.body });
    expect(r.subject).toBe("Email secret expires Mar 31, 2027: replace the Microsoft 365 client secret");
  });

  test("confidential messages keep their generic wording with only the date and time", () => {
    for (const k of ["confidential.assigned", "confidential.update", "job.reminder.confidential"] as const) {
      expect(MESSAGES[k].placeholders).not.toContain("detail.title");
      expect(MESSAGES[k].sample).toBeUndefined();
    }
  });
});

describe("sender name", () => {
  test("the setting, else the agency name, else Signal 90, with the From address", () => {
    expect(senderAddress("noreply@agency.example", "Dispatch Office", "Bayside County Sheriff's Office")).toBe('"Dispatch Office" <noreply@agency.example>');
    expect(senderAddress("Extra Duty <noreply@agency.example>", "", "Bayside County Sheriff's Office")).toBe('"Bayside County Sheriff\'s Office" <noreply@agency.example>');
    expect(senderAddress("noreply@agency.example", " ", " ")).toBe('"Signal 90" <noreply@agency.example>');
    expect(senderAddress("", "x", "y")).toBe("");
  });
});
