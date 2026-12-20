import { describe, expect, test } from "vitest";
import { outboxWording } from "@/app/(app)/coordinate/outbox/wording";

/** The Outbox page says who can open it where it is open, and what it holds there. */
describe("the Outbox page's wording", () => {
  test("in training, coordinators and admins", () => {
    const w = outboxWording("training", 100);
    expect(w.sub).toBe("Email the app would have sent in training. Nothing here was sent to anyone. The newest 100 are shown. Coordinators and admins can open it.");
    expect(w.empty).toBe("Invoices, alerts and other email show up here instead of being sent.");
  });

  test("on the staging site, admins only", () => {
    expect(outboxWording("staging", 100).sub).toBe(
      "Email the app would have sent on this site. Nothing here was sent to anyone. The newest 100 are shown. Only admins can open it, because it holds sign-in codes, reset links and invites.",
    );
  });

  test("while outgoing email is paused, admins only, and invoices are never kept", () => {
    const w = outboxWording("paused", 100);
    expect(w.sub).toBe("Email the app kept while outgoing email was paused. Nothing here was sent to anyone. The newest 100 are shown. Only admins can open it.");
    expect(w.empty).toBe("Alerts and other email kept while outgoing email is paused show up here. Invoices are never kept: each one fails with the reason and can be sent again.");
  });
});
