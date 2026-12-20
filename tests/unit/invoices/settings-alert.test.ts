import { expect, test } from "vitest";
import { settingsAlertFor } from "@/domain/invoices/email";

test("an assistant is told to ask a coordinator or admin about billing settings, not sent to the page", () => {
  const r = settingsAlertFor({ code: "reply_to_missing", what: "the billing reply-to address", adminOnly: false }, "assistant_coordinator");
  expect(r.body).toBe("Ask a coordinator or admin to set the billing reply-to address in Management, Settings, Billing and invoices before sending invoices.");
  expect(r.link).toBe("/messages/new");
});

test("an assistant is told to ask an admin about the email server", () => {
  const r = settingsAlertFor({ code: "from_missing", what: "the sender address", adminOnly: true }, "assistant_coordinator");
  expect(r.body).toBe("Ask an admin to set the sender address in Management, System, Email before sending invoices.");
  expect(r.link).toBe("/messages/new");
});
