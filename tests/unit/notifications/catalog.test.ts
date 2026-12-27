import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";
import { agencyChannelOn, agencyChannelsProblem, CATALOG, channelsFor, expandLegacyStaff, GROUP_LABEL, groupFor, groupOfRole, legacyStaffOnSave, listedTypes, RECIPIENT_GROUPS, STAFF_GROUPS, withLegacyStaff, withoutW9Alerts, type AgencyChannels, type CatalogKey } from "@/domain/notifications/catalog";
import { NOTIFICATION_TYPES } from "@/domain/notifications/types";
import { isMessageKey } from "@/domain/email-messages/catalog";
import { byText } from "@/lib/sort";

const ROOT = join(__dirname, "../../..");
/** A path from the repo root with forward slashes, as written in SEND_SITES, on Windows too. */
const fromRoot = (path: string) => relative(ROOT, path).replaceAll("\\", "/");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

/**
 * Every place the app hands an email to a sender or the email queues, and the catalog entry it sends. The notify
 * path (inbox, email and push per type) is "notify"; the queue workers deliver what was queued elsewhere.
 */
const SEND_SITES: Array<{ file: string; call: string; key: CatalogKey | "notify" | "queue worker" | "auth wrapper" | "message test" }> = [
  // Send me a test, on the Email messages editor: the draft, to the editor's own address.
  { file: "src/domain/email-messages/store.ts", call: "getEmailSender().send(", key: "message test" },
  { file: "src/domain/auth/invites.ts", call: "queueEmail(", key: "auth.invite" },
  // Reset password on a person's page (staff): the standard reset email.
  { file: "src/domain/users/staff-access.ts", call: "queueEmail(", key: "auth.password_reset" },
  // A staff change of someone's sign-in email: the notice to the old and the new address.
  { file: "src/domain/users/email-change.ts", call: "queueEmail(", key: "auth.email_changed" },
  { file: "src/domain/invoices/batch.ts", call: "queueInvoiceBatchJob(", key: "invoice.delivery" },
  { file: "src/domain/invoices/batch.ts", call: "getEmailSender().send(", key: "invoice.delivery" },
  // The later emails of W-9s that did not fit in an invoice email under the size cap.
  { file: "src/domain/invoices/batch.ts", call: "getEmailSender().send(", key: "invoice.delivery" },
  { file: "src/domain/invoices/email.ts", call: "getEmailSender().send(", key: "invoice.delivery" },
  { file: "src/domain/invoices/email.ts", call: "queueInvoiceJob(", key: "invoice.delivery" },
  // A staff resend of an invoice already sent: the same invoice email.
  { file: "src/domain/invoices/email.ts", call: "queueInvoiceJob(", key: "invoice.delivery" },
  { file: "src/domain/invoices/email.ts", call: "getEmailSender().send(", key: "invoice.delivery" },
  // Cancelling a billed detail and its invoices: the vendor of an invoice already sent is told it is canceled.
  { file: "src/domain/invoices/review.ts", call: "vendorEmail(", key: "invoice.vendor_canceled" },
  { file: "src/domain/payment-issues/issues.ts", call: "queueEmail(", key: "payment_issue.waiting_on" },
  { file: "src/domain/payment-issues/issues.ts", call: "vendorEmail(", key: "payment_issue.waiting_on" },
  { file: "src/domain/settings/test-email.ts", call: "makeSender(s.email).send(", key: "settings.test_email" },
  { file: "src/jobs/email-worker.ts", call: "getEmailSender().send(", key: "queue worker" },
  { file: "src/jobs/notification-worker.ts", call: "getEmailSender().send(", key: "notify" },
  { file: "src/jobs/vendor-reminders.ts", call: "vendorEmail(", key: "invoice.vendor_payment_reminder" },
  { file: "src/lib/auth.ts", call: "emailSender.send(", key: "auth.password_reset" },
  { file: "src/lib/auth.ts", call: "emailSender.send(", key: "auth.sign_in_code" },
  { file: "src/lib/auth.ts", call: "getEmailSender().send(", key: "auth wrapper" },
];

const SEND = /\b(?:queueEmail|queueInvoiceJob|queueInvoiceBatchJob|vendorEmail)\(|(?:getEmailSender\(\)|emailSender|makeSender\([^)]*\))\.send\(/g;

describe("notification catalog", () => {
  test("lists every notification type", () => {
    for (const t of NOTIFICATION_TYPES) expect(CATALOG[t], t).toBeDefined();
  });

  test("every email the app sends outside the notify path is listed", () => {
    const found: string[] = [];
    for (const path of files(join(ROOT, "src"))) {
      const src = readFileSync(path, "utf8");
      for (const m of src.matchAll(SEND)) {
        // The definitions themselves are not sends.
        if (/function\s+\w+\($/.test(src.slice(Math.max(0, (m.index ?? 0) - 30), (m.index ?? 0) + m[0].length))) continue;
        found.push(`${fromRoot(path)} ${m[0]}`);
      }
    }
    expect(found.toSorted(byText)).toEqual(SEND_SITES.map((s) => `${s.file} ${s.call}`).sort(byText));
    for (const s of SEND_SITES) if (!["notify", "queue worker", "auth wrapper", "message test"].includes(s.key)) expect(CATALOG[s.key as CatalogKey], s.key).toBeDefined();
  });

  test("every email is built from an editable message, never written out in code", () => {
    // Only the message renderer builds email bodies; the rest only pass them along (queue, outbox, mail adapters).
    const CARRIERS = new Set([
      "src/domain/email-messages/render.ts",
      "src/domain/email-messages/store.ts",
      "src/lib/email/alert-email.ts",
      "src/lib/email/types.ts",
      "src/lib/email/outbox.ts",
      "src/lib/email/adapters.ts",
      "src/jobs/boss.ts",
      "src/db/schema/training.ts",
    ]);
    const builders = files(join(ROOT, "src"))
      .filter((path) => path.endsWith(".ts") && /\bhtml\s*[:,]/.test(readFileSync(path, "utf8")))
      .map(fromRoot)
      .filter((path) => !CARRIERS.has(path));
    expect(builders).toEqual([]);
    // Each place that sends builds its email from a message.
    for (const site of new Set(SEND_SITES.filter((x) => x.key !== "queue worker" && x.key !== "auth wrapper").map((x) => x.file))) {
      expect(readFileSync(join(ROOT, site), "utf8"), site).toMatch(/\b(buildEmail|alertEmail|vendorEmail|renderMessage)\(/);
    }
    // Every email-only entry and every alert type has a message to edit.
    for (const [key, entry] of Object.entries(CATALOG)) if (!entry.unused && !entry.inAppOnly && key !== "invoice.delivery" && key !== "invoice.vendor_payment_reminder") expect(isMessageKey(key), key).toBe(true);
    expect(isMessageKey("invoice.delivery") && isMessageKey("invoice.revised") && isMessageKey("invoice.batch") && isMessageKey("payment_issue.vendor")).toBe(true);
    expect(readFileSync(join(ROOT, "src/domain/notifications/notify.ts"), "utf8")).toMatch(/renderMessage\(message/);
  });

  test("with nothing stored every switch is on", () => {
    for (const [key, entry] of Object.entries(CATALOG)) {
      for (const group of entry.groups) {
        for (const channel of channelsFor(entry, group)) expect(agencyChannelOn({}, key as CatalogKey, group, channel), `${key} ${group} ${channel}`).toBe(true);
      }
    }
  });

  test("locked types are sign-in codes, invites, password reset, the invoice to the vendor, the test email, a replaced email server and the server health alerts", () => {
    const locked = Object.entries(CATALOG)
      .filter(([, e]) => e.locked)
      .map(([k]) => k)
      .sort(byText);
    expect(locked).toEqual(["auth.email_changed", "auth.invite", "auth.password_reset", "auth.sign_in_code", "invoice.delivery", "server.backup_overdue", "server.disk_low", "server.email_secret_expiring", "settings.email_replaced", "settings.test_email"]);
    expect(agencyChannelsProblem({ "auth.sign_in_code": { personnel: { email: false } } })).toMatch(/cannot be turned off/);
    expect(agencyChannelsProblem({ "invoice.delivery": { vendor: { email: false } } })).toMatch(/This email is the invoice/);
    // Even a stored off is ignored for a locked type.
    expect(agencyChannelOn({ "auth.invite": { vendor: { email: false } } }, "auth.invite", "vendor", "email")).toBe(true);
  });

  test("refuses unknown types, groups that do not get the type, and push to vendors", () => {
    expect(agencyChannelsProblem({ "job.nope": { personnel: { email: false } } })).toMatch(/Unknown notification type/);
    expect(agencyChannelsProblem({ "job.changed": { vendor: { email: false } } })).toMatch(/has no email for Vendors/);
    expect(agencyChannelsProblem({ "job.reactivated": { vendor: { push: false } } })).toMatch(/has no push/);
    expect(agencyChannelsProblem({ "job.reactivated": { vendor: { email: false }, personnel: { push: false } } })).toBeNull();
  });

  test("three staff groups with their labels", () => {
    expect(RECIPIENT_GROUPS).toEqual(["vendor", "personnel", "assistant", "coordinator", "admin"]);
    expect(STAFF_GROUPS).toEqual(["assistant", "coordinator", "admin"]);
    expect(GROUP_LABEL).toEqual({ vendor: "Vendors", personnel: "Deputies and personnel", assistant: "Assistant coordinators", coordinator: "Coordinators", admin: "Admins" });
  });

  test("staff alerts go to all three groups, except the access review reminder and the admin alerts", () => {
    expect(CATALOG["invoice.review_waiting"].groups).toEqual(["assistant", "coordinator", "admin"]);
    expect(CATALOG["invoice.email_failed"].groups).toEqual(["personnel", "assistant", "coordinator", "admin"]);
    expect(CATALOG["payment_issue.waiting_on"].groups).toEqual(["vendor", "personnel", "assistant", "coordinator", "admin"]);
    expect(CATALOG["access_review.reminder"].groups).toEqual(["coordinator", "admin"]);
    for (const k of ["server.backup_overdue", "server.disk_low", "settings.email_replaced", "settings.test_email"] as const) expect(CATALOG[k].groups).toEqual(["admin"]);
  });

  test("each staff role counts in its own group; detail alerts as personnel", () => {
    expect(groupOfRole("assistant_coordinator")).toBe("assistant");
    expect(groupOfRole("coordinator")).toBe("coordinator");
    expect(groupOfRole("personnel")).toBe("personnel");
    expect(groupFor("assistant_coordinator", CATALOG["invoice.review_waiting"])).toBe("assistant");
    expect(groupFor("coordinator", CATALOG["invoice.review_waiting"])).toBe("coordinator");
    expect(groupFor("admin", CATALOG["invoice.email_failed"])).toBe("admin");
    expect(groupFor("coordinator", CATALOG["job.changed"])).toBe("personnel");
    expect(groupFor("assistant_coordinator", CATALOG["job.changed"])).toBe("personnel");
    expect(groupFor("personnel", CATALOG["invoice.email_failed"])).toBe("personnel");
    expect(groupFor("vendor", CATALOG["job.reactivated"])).toBe("vendor");
    // A deputy who manages a vendor gets the staff-only vendor request alerts under the Coordinators switches.
    expect(groupFor("personnel", CATALOG["vendor.request_submitted"])).toBe("coordinator");
    // An assistant is not in the access review reminder's groups: their own group, which gets nothing.
    expect(groupFor("assistant_coordinator", CATALOG["access_review.reminder"])).toBe("assistant");
    expect(channelsFor(CATALOG["access_review.reminder"], "assistant")).toEqual([]);
  });

  test("no stored group named staff is valid any more", () => {
    expect(agencyChannelsProblem({ "invoice.review_waiting": { staff: { email: false } } } as AgencyChannels)).toMatch(/has no email for staff/);
    expect(agencyChannelsProblem({ "access_review.reminder": { assistant: { email: false } } })).toMatch(/has no email for Assistant coordinators/);
  });

  test("a legacy staff switch applies to every staff group the type lists", () => {
    const legacy = (v: unknown) => v as AgencyChannels;
    expect(expandLegacyStaff(legacy({ "invoice.review_waiting": { staff: { email: false } } }))).toEqual({
      "invoice.review_waiting": { assistant: { email: false }, coordinator: { email: false }, admin: { email: false } },
    });
    expect(expandLegacyStaff(legacy({ "access_review.reminder": { staff: { email: false } } }))).toEqual({ "access_review.reminder": { coordinator: { email: false }, admin: { email: false } } });
    expect(expandLegacyStaff(legacy({ "server.disk_low": { staff: { email: true } } }))).toEqual({ "server.disk_low": { admin: { email: true } } });
    expect(expandLegacyStaff(legacy({ "ops_plan.overdue": { staff: { push: false }, personnel: { email: false } } }))).toEqual({
      "ops_plan.overdue": { personnel: { email: false }, assistant: { push: false }, coordinator: { push: false }, admin: { push: false } },
    });
    // Sent next to a named staff group it is the read-only value from a read, so it is ignored.
    expect(expandLegacyStaff(legacy({ "invoice.batch_due": { staff: { email: false }, admin: { push: false } } }))).toEqual({ "invoice.batch_due": { admin: { push: false } } });
    // An empty staff group (0.18.0 stored one as sent) holds no switch, so `staff` still applies.
    expect(expandLegacyStaff(legacy({ "invoice.review_waiting": { staff: { email: false }, assistant: {} } }))).toEqual({
      "invoice.review_waiting": { assistant: { email: false }, coordinator: { email: false }, admin: { email: false } },
    });
    // A type with no staff group drops it; anything else is left for the checks to refuse.
    expect(expandLegacyStaff(legacy({ "job.changed": { staff: { email: false } } }))).toEqual({ "job.changed": {} });
    expect(expandLegacyStaff(legacy({ "job.nope": { staff: { email: false } } }))).toEqual({ "job.nope": { staff: { email: false } } });
    expect(expandLegacyStaff(legacy({ "job.changed": "off" }))).toEqual({ "job.changed": "off" });
    const stored = { "job.changed": { personnel: { push: false } } };
    expect(expandLegacyStaff(stored)).toEqual(stored);
  });

  describe("a staff switch sent on save (0.18.0 callers)", () => {
    const legacy = (v: unknown) => v as AgencyChannels;
    const ALL_ON = { assistant: { email: true }, coordinator: { email: true }, admin: { email: true } };

    test("a read with only staff changed, sent back whole, applies staff to every staff group", () => {
      const stored: AgencyChannels = { "deputyNote.submitted": ALL_ON };
      const read = withLegacyStaff(stored)["deputyNote.submitted"]!;
      expect(legacyStaffOnSave(legacy({ "deputyNote.submitted": { ...read, staff: { email: false } } }), stored)).toEqual({
        patch: { "deputyNote.submitted": { assistant: { email: false }, coordinator: { email: false }, admin: { email: false } } },
      });
      // Nothing stored is on, the same as a read.
      expect(legacyStaffOnSave(legacy({ "deputyNote.submitted": { coordinator: { email: true }, staff: { email: false } } }), {})).toEqual({
        patch: { "deputyNote.submitted": { assistant: { email: false }, coordinator: { email: false }, admin: { email: false } } },
      });
    });

    test("a read sent back unchanged changes nothing, even with the staff groups mixed", () => {
      const stored: AgencyChannels = { "invoice.review_waiting": { assistant: { push: true }, coordinator: { push: true }, admin: { push: false } } };
      const read = withLegacyStaff(stored);
      expect(legacyStaffOnSave(read, stored)).toEqual({ patch: stored });
      // A staff group changed next to the unchanged read-only value is the change.
      const changed = legacy({ "invoice.review_waiting": { ...read["invoice.review_waiting"], admin: { push: true } } });
      expect(legacyStaffOnSave(changed, stored)).toEqual({ patch: { "invoice.review_waiting": { assistant: { push: true }, coordinator: { push: true }, admin: { push: true } } } });
    });

    test("staff sent alone applies to every staff group, even when it equals the read-only value", () => {
      const stored: AgencyChannels = { "invoice.review_waiting": { assistant: { email: true }, coordinator: { email: true }, admin: { email: false } } };
      expect(legacy(withLegacyStaff(stored))).toMatchObject({ "invoice.review_waiting": { staff: { email: false } } });
      expect(legacyStaffOnSave(legacy({ "invoice.review_waiting": { staff: { email: false } } }), stored)).toEqual({
        patch: { "invoice.review_waiting": { assistant: { email: false }, coordinator: { email: false }, admin: { email: false } } },
      });
    });

    test("an older read sent back after another save changes only the staff groups sent, not every staff group", () => {
      // Read while only admin email was off, so the read-only staff value is off too.
      const read = withLegacyStaff({ "invoice.review_waiting": { admin: { email: false } } });
      expect(read).toEqual({ "invoice.review_waiting": { admin: { email: false }, staff: { email: false } } });
      // Another save turned admin email back on before this one.
      const stored: AgencyChannels = { "invoice.review_waiting": { admin: { email: true } } };
      expect(legacyStaffOnSave(read, stored)).toEqual({ patch: { "invoice.review_waiting": { admin: { email: false } } } });
      // The same with every staff group in the read.
      const whole = legacy({ "deputyNote.submitted": { ...ALL_ON, admin: { email: false }, staff: { email: false } } });
      expect(legacyStaffOnSave(whole, { "deputyNote.submitted": ALL_ON })).toEqual({ patch: { "deputyNote.submitted": { ...ALL_ON, admin: { email: false } } } });
    });

    test("a staff group sent changed to a value other than staff is refused, naming the type", () => {
      // Changed to the staff value next to an unchanged group that is off: staff is the change and applies to all.
      const agree = legacy({ "deputyNote.submitted": { assistant: { email: true }, coordinator: { email: false }, staff: { email: true } } });
      expect(legacyStaffOnSave(agree, { "deputyNote.submitted": { assistant: { email: false }, coordinator: { email: false } } })).toEqual({ patch: { "deputyNote.submitted": ALL_ON } });
      const clash = legacy({ "deputyNote.submitted": { coordinator: { email: false }, staff: { email: true } } });
      expect(legacyStaffOnSave(clash, { "deputyNote.submitted": { assistant: { email: false }, coordinator: { email: true }, admin: { email: true } } })).toEqual({
        problem: "Deputy note submitted: the email switch sent for Coordinators does not match the one sent for Coordinators and admins. Send one of them.",
      });
    });

    test("staff on a type no staff group gets, or on a channel none has, is refused as in 0.18.0", () => {
      expect(legacyStaffOnSave(legacy({ "job.changed": { staff: { push: false } } }), {})).toEqual({ problem: "Detail changed has no push for Coordinators and admins." });
      expect(legacyStaffOnSave(legacy({ "job.changed": { staff: {} } }), {})).toEqual({ patch: { "job.changed": {} } });
      // Anything else is left as it is, for the checks to refuse.
      const other = legacy({ "job.nope": { staff: { email: false } }, "job.changed": { personnel: { push: false } } });
      expect(legacyStaffOnSave(other, {})).toEqual({ patch: other });
    });
  });

  test("the read-only staff value is on only when every staff group that has the type is on, and sending it back changes nothing", () => {
    expect(withLegacyStaff({ "invoice.review_waiting": { coordinator: { email: false } } })).toEqual({
      "invoice.review_waiting": { coordinator: { email: false }, staff: { email: false } },
    });
    expect(withLegacyStaff({ "invoice.review_waiting": { assistant: { email: true }, coordinator: { email: true }, admin: { push: false } } })).toEqual({
      "invoice.review_waiting": { assistant: { email: true }, coordinator: { email: true }, admin: { push: false }, staff: { email: true, push: false } },
    });
    // Nothing stored for a staff group: nothing added, so missing still means on.
    expect(withLegacyStaff({ "job.changed": { personnel: { push: false } } })).toEqual({ "job.changed": { personnel: { push: false } } });
    const stored: AgencyChannels = { "ops_plan.overdue": { admin: { email: false }, personnel: { push: false } } };
    expect(expandLegacyStaff(withLegacyStaff(stored))).toEqual(stored);
  });

  test("W-9 alerts are listed only while the agency uses W-9s", () => {
    const W9 = ["w9.approved", "w9.rejected", "w9.renewal_reminder", "w9.renewal_requested"];
    const keys = (w9s: boolean) => listedTypes(w9s).map(([k]) => k);
    expect(keys(true)).toEqual(expect.arrayContaining(W9));
    expect(keys(false).filter((k) => k.startsWith("w9."))).toEqual([]);
    // Nothing else changes: the same rows less the W-9 ones, and unused types are never listed.
    expect(keys(false)).toEqual(keys(true).filter((k) => !W9.includes(k)));
    expect(keys(true).every((k) => !CATALOG[k].unused)).toBe(true);
  });

  test("stored W-9 switches can be left out of a list without changing what is stored", () => {
    const stored = { "w9.approved": { personnel: { email: false } }, "job.changed": { personnel: { push: false } } };
    expect(withoutW9Alerts(stored)).toEqual({ "job.changed": { personnel: { push: false } } });
    expect(stored["w9.approved"]).toEqual({ personnel: { email: false } });
  });
});
