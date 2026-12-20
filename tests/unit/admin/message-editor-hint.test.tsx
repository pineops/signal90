import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { MESSAGES } from "@/domain/email-messages/catalog";

vi.mock("@/app/(app)/admin/_admin/message-actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { MessageEditor } = await import("@/app/(app)/admin/_admin/MessageEditor");

const def = MESSAGES["invoice.vendor_payment_reminder"];
const editor = (body: string, custom: boolean) =>
  renderToStaticMarkup(<MessageEditor messageKey="invoice.vendor_payment_reminder" def={def} initial={{ subject: def.subject, body }} custom={custom} changed={null} editable samples={{}} />);
const HINT = "The default message now includes: Where to say it is already paid. Add it with its Insert placeholder button, or choose Reset to default.";

test("an edited message missing a line the default has names it, with the ways to add it", () => {
  expect(editor(def.body.replace("{{invoice.alreadyPaidLine}}", ""), true)).toContain(HINT);
});

test("no hint for the default message or an edited one that keeps every placeholder", () => {
  expect(editor(def.body, false)).not.toContain("The default message now includes");
  expect(editor(`Hello.\n\n${def.body}`, true)).not.toContain("The default message now includes");
});
