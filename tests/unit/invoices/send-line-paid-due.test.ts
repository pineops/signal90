import { describe, expect, test } from "vitest";
import { DEFAULT_SETTINGS } from "@/domain/settings/defaults";
import { sendLine, type SendLineInvoice } from "@/domain/invoices/send-line";

// Thursday, Dec 3, 2026, noon agency time; weekly sends go on Fridays.
const NOW = new Date("2026-12-03T18:00:00Z");
const s = { ...DEFAULT_SETTINGS, invoiceSendDayOfWeek: 5 };
const paidQueued = (readyAt: Date): SendLineInvoice => ({
  status: "paid",
  sentAt: null,
  readyAt,
  paidSendQueued: true,
  batched: false,
  sentByPayee: false,
  vendorName: "Harborview Bank",
  vendorSchedule: "weekly",
  sendByDefault: true,
  hoursChanged: false,
});

describe("a paid invoice queued to go marked paid", () => {
  test("says it is due once its batch day has passed unsent", () => {
    // Queued Mon Nov 23: the batch day was Fri Nov 27.
    expect(sendLine(paidQueued(new Date("2026-11-23T18:00:00Z")), s, NOW)).toBe("Paid; due to go marked Paid with the weekly send, since Fri, Nov 27");
  });

  test("keeps the waiting wording for a day still ahead", () => {
    expect(sendLine(paidQueued(NOW), s, NOW)).toBe("Paid; goes marked Paid with the weekly send on Fri, Dec 4");
  });

  test("keeps the waiting wording on the send day itself", () => {
    const friday = new Date("2026-12-04T18:00:00Z");
    expect(sendLine(paidQueued(friday), s, friday)).toBe("Paid; goes marked Paid with the weekly send on Fri, Dec 4");
  });
});
