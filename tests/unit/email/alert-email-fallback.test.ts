import { describe, expect, test } from "vitest";
import { alertEmail } from "@/lib/email/alert-email";

/** An alert email with no rendered message (kept for retry before rendering, or queued long ago) uses neutral words. */
describe("an alert email with no rendered message", () => {
  test("uses the alert's own title and text, never another alert's wording", () => {
    const mail = alertEmail("a@example.test", { userId: "u", notificationId: "n", title: "Invoice ED-7 could not be emailed", body: "The provider refused it.", link: "/invoices/ED-7" }, "https://app.example/invoices/ED-7");
    expect(mail.subject).toBe("Invoice ED-7 could not be emailed");
    expect(mail.text).toContain("The provider refused it.");
    expect(mail.text).not.toMatch(/What changed|Detail/);
  });
});
