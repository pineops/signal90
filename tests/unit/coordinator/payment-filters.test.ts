import { describe, expect, test } from "vitest";
import { activePaymentFilters, invoiceNumberSearch, matchesBoardRow, matchesNotBilledRow, matchesNotConfirmedRow, matchesQueuedRow, parsePaymentFilters, type PaymentFilterRow } from "@/domain/coordinator/payment-filters";

const row = (o: Partial<PaymentFilterRow> = {}): PaymentFilterRow => ({
  party: "vendor",
  overdue: false,
  vendorReportsPaid: false,
  vendorOnHold: false,
  day: 3,
  vendorId: "v1",
  payeeUserId: "d1",
  issuedAt: new Date("2026-11-10T18:00:00Z"),
  totalCents: 28000,
  sent: true,
  ...o,
});

describe("Payments filters", () => {
  test("nothing chosen matches every unpaid invoice and no deputy-confirmed one", () => {
    const f = parsePaymentFilters({});
    expect(activePaymentFilters(f)).toBe(0);
    expect(matchesBoardRow(row(), f)).toBe(true);
    expect(matchesNotConfirmedRow(row(), f)).toBe(false);
  });

  test("status: any checked turn or flag matches; Vendor not confirmed brings in only those invoices", () => {
    const f = parsePaymentFilters({ status: ["deputy", "overdue"] });
    expect(matchesBoardRow(row({ party: "deputy" }), f)).toBe(true);
    expect(matchesBoardRow(row({ party: "vendor", overdue: true }), f)).toBe(true);
    expect(matchesBoardRow(row({ party: "vendor" }), f)).toBe(false);
    expect(matchesBoardRow(row({ vendorReportsPaid: true }), parsePaymentFilters({ status: "vendor_paid" }))).toBe(true);
    expect(matchesBoardRow(row({ vendorOnHold: true }), parsePaymentFilters({ status: "hold" }))).toBe(true);
    const nc = parsePaymentFilters({ status: "not_confirmed" });
    expect(matchesBoardRow(row(), nc)).toBe(false);
    expect(matchesNotConfirmedRow(row(), nc)).toBe(true);
    expect(parsePaymentFilters({ status: ["bogus"] }).statuses).toEqual([]);
  });

  test("days waiting: presets and a custom range", () => {
    expect(matchesBoardRow(row({ day: 7 }), parsePaymentFilters({ days: "0-7" }))).toBe(true);
    expect(matchesBoardRow(row({ day: 8 }), parsePaymentFilters({ days: "0-7" }))).toBe(false);
    expect(matchesBoardRow(row({ day: 30 }), parsePaymentFilters({ days: "8-30" }))).toBe(true);
    expect(matchesBoardRow(row({ day: 31 }), parsePaymentFilters({ days: "31-" }))).toBe(true);
    expect(matchesBoardRow(row({ day: 30 }), parsePaymentFilters({ days: "31-" }))).toBe(false);
    const custom = parsePaymentFilters({ days: "custom", dmin: "10", dmax: "12" });
    expect(custom.days).toEqual({ min: 10, max: 12 });
    expect(matchesBoardRow(row({ day: 11 }), custom)).toBe(true);
    expect(matchesBoardRow(row({ day: 13 }), custom)).toBe(false);
    expect(parsePaymentFilters({ days: "custom", dmin: "x" }).days).toEqual({ min: null, max: null });
  });

  test("vendors and deputies: any of the chosen", () => {
    const f = parsePaymentFilters({ vendor: ["v1", "v2"], deputy: "d2" });
    expect(matchesBoardRow(row({ vendorId: "v2", payeeUserId: "d2" }), f)).toBe(true);
    expect(matchesBoardRow(row({ vendorId: "v3", payeeUserId: "d2" }), f)).toBe(false);
    expect(matchesBoardRow(row({ vendorId: "v1", payeeUserId: "d1" }), f)).toBe(false);
    expect(activePaymentFilters(f)).toBe(2);
  });

  test("invoice date range, in agency days, inclusive", () => {
    const f = parsePaymentFilters({ from: "2026-11-10", to: "2026-11-12" });
    expect(matchesBoardRow(row({ issuedAt: new Date("2026-11-10T06:30:00Z") }), f)).toBe(true);
    expect(matchesBoardRow(row({ issuedAt: new Date("2026-11-13T05:30:00Z") }), f)).toBe(true);
    expect(matchesBoardRow(row({ issuedAt: new Date("2026-11-13T06:30:00Z") }), f)).toBe(false);
    expect(parsePaymentFilters({ from: "not a date" }).from).toBeNull();
  });

  test("amount range in dollars", () => {
    const f = parsePaymentFilters({ amin: "200", amax: "$300.50" });
    expect(f).toMatchObject({ amountMin: 20000, amountMax: 30050 });
    expect(matchesBoardRow(row({ totalCents: 28000 }), f)).toBe(true);
    expect(matchesBoardRow(row({ totalCents: 30051 }), f)).toBe(false);
    expect(matchesBoardRow(row({ totalCents: 19999 }), f)).toBe(false);
  });

  test("sent or unsent", () => {
    expect(matchesBoardRow(row({ sent: false }), parsePaymentFilters({ sent: "sent" }))).toBe(false);
    expect(matchesBoardRow(row({ sent: false }), parsePaymentFilters({ sent: "unsent" }))).toBe(true);
    expect(matchesBoardRow(row({ sent: true }), parsePaymentFilters({ sent: "unsent" }))).toBe(false);
    expect(parsePaymentFilters({ sent: "maybe" }).sent).toBeNull();
  });

  test("Scheduled to send: queued and approved-not-sent invoices, alone or beside other statuses; never a board row", () => {
    const queued = row({ party: null, sent: false, day: 0 });
    expect(matchesQueuedRow(queued, parsePaymentFilters({}))).toBe(true);
    const f = parsePaymentFilters({ status: "scheduled" });
    expect(f.statuses).toEqual(["scheduled"]);
    expect(activePaymentFilters(f)).toBe(1);
    expect(matchesQueuedRow(queued, f)).toBe(true);
    expect(matchesBoardRow(row(), f)).toBe(false);
    expect(matchesNotConfirmedRow(row(), f)).toBe(false);
    // Another status alone leaves the queued list out; with Scheduled to send beside it, both show.
    expect(matchesQueuedRow(queued, parsePaymentFilters({ status: "vendor" }))).toBe(false);
    const both = parsePaymentFilters({ status: ["vendor", "scheduled"] });
    expect(matchesQueuedRow(queued, both)).toBe(true);
    expect(matchesBoardRow(row({ party: "vendor" }), both)).toBe(true);
    // Not sent yet, and no turn has started: Sent and a days-waiting range leave it out; the common filters apply.
    expect(matchesQueuedRow(queued, parsePaymentFilters({ sent: "sent" }))).toBe(false);
    expect(matchesQueuedRow(queued, parsePaymentFilters({ sent: "unsent" }))).toBe(true);
    expect(matchesQueuedRow(queued, parsePaymentFilters({ days: "0-7" }))).toBe(false);
    expect(matchesQueuedRow(queued, parsePaymentFilters({ vendor: "v2" }))).toBe(false);
    expect(matchesQueuedRow(queued, parsePaymentFilters({ vendor: "v1", status: "scheduled" }))).toBe(true);
  });

  test("the Paid view: chosen by view=paid, with an invoice number search and a page from 1", () => {
    expect(parsePaymentFilters({})).toMatchObject({ view: "unpaid", number: null, page: 1 });
    const f = parsePaymentFilters({ view: "paid", number: " ED-000123 ", page: "3" });
    expect(f).toMatchObject({ view: "paid", number: "ED-000123", page: 3 });
    expect(activePaymentFilters(f)).toBe(1);
    // Only the filters the Paid view offers count there; the number search is the Paid view's alone.
    expect(activePaymentFilters(parsePaymentFilters({ view: "paid", status: "vendor", sent: "sent", vendor: "v1" }))).toBe(1);
    expect(activePaymentFilters(parsePaymentFilters({ number: "123" }))).toBe(0);
    for (const page of ["0", "-1", "x", "1.5", "9999999"]) expect(parsePaymentFilters({ view: "paid", page }).page).toBe(1);
    expect(parsePaymentFilters({ view: "other" }).view).toBe("unpaid");
  });

  test("an invoice number is found written out in any case or bare, never by other text", () => {
    expect(invoiceNumberSearch("ED-000123", "ED-")).toBe(123);
    expect(invoiceNumberSearch("ed-000123", "ED-")).toBe(123);
    expect(invoiceNumberSearch("123", "ED-")).toBe(123);
    expect(invoiceNumberSearch("000123", "")).toBe(123);
    // A prefix with digits in it is not read as part of the number.
    expect(invoiceNumberSearch("S90-000123", "S90-")).toBe(123);
    for (const t of ["", "ED-", "XX-000123", "ED-12a", "Avery"]) expect(invoiceNumberSearch(t, "ED-")).toBeNull();
  });

  test("a detail not billed yet: vendor, person, date and amount narrow it; an invoice status, days waiting or sent hides it", () => {
    const r = { vendorId: "v1", payeeUserId: "d1", issuedAt: new Date("2026-11-10T18:00:00Z"), totalCents: 28000 };
    expect(matchesNotBilledRow(r, parsePaymentFilters({}))).toBe(true);
    expect(matchesNotBilledRow(r, parsePaymentFilters({ vendor: "v1", deputy: "d1", amin: "200" }))).toBe(true);
    expect(matchesNotBilledRow(r, parsePaymentFilters({ vendor: "v2" }))).toBe(false);
    expect(matchesNotBilledRow(r, parsePaymentFilters({ deputy: "d2" }))).toBe(false);
    expect(matchesNotBilledRow(r, parsePaymentFilters({ to: "2026-11-09" }))).toBe(false);
    for (const sp of [{ status: "coordinator" }, { status: "scheduled" }, { days: "0-7" }, { sent: "sent" }, { sent: "unsent" }]) expect(matchesNotBilledRow(r, parsePaymentFilters(sp))).toBe(false);
  });
});
