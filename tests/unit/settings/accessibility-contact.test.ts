import { expect, test } from "vitest";
import { DEFAULT_SETTINGS } from "@/domain/settings/defaults";
import { accessibilityContact, agencySettingsSchema } from "@/domain/settings/settings";

const with_ = (contact: string, agencyEmail: string, replyTo: string) => ({
  ...DEFAULT_SETTINGS,
  accessibilityContactEmail: contact,
  agency: { ...DEFAULT_SETTINGS.agency, email: agencyEmail },
  billingReplyToEmail: replyTo,
});

test("the accessibility contact is the one set, else the agency email, else the billing reply-to", () => {
  expect(accessibilityContact(with_("access@agency.test", "office@agency.test", "billing@agency.test"))).toBe("access@agency.test");
  expect(accessibilityContact(with_("", "office@agency.test", "billing@agency.test"))).toBe("office@agency.test");
  expect(accessibilityContact(with_("", "", "billing@agency.test"))).toBe("billing@agency.test");
  expect(accessibilityContact(with_("", "", ""))).toBe("");
});

test("settings saved before the contact existed read it as blank", () => {
  const old: Partial<typeof DEFAULT_SETTINGS> = { ...DEFAULT_SETTINGS };
  delete old.accessibilityContactEmail;
  expect(agencySettingsSchema.parse(old).accessibilityContactEmail).toBe("");
});
