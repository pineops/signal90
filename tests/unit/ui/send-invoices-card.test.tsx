import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { BatchRecipients } from "@/app/(app)/coordinate/send-invoices/BatchRecipients";

const text = (html: string) => html.replace(/<[^<>]+>/g, "").replace(/&#x27;/g, "'");

describe("BatchRecipients", () => {
  test("lists the billing emails the batch goes to", () => {
    const html = renderToStaticMarkup(<BatchRecipients vendorId="v1" vendorName="Acme Parking" emails={["a@example.test", "b@example.test"]} />);
    expect(text(html)).toBe("Emailed to: a@example.test, b@example.test");
  });

  test("warns, in words and with a named link, when there is no billing email", () => {
    const html = renderToStaticMarkup(<BatchRecipients vendorId="v1" vendorName="Acme Parking" emails={[]} />);
    expect(text(html)).toContain("No billing email on file. Add one on the vendor's page.");
    expect(html).toContain('href="/coordinate/vendors/v1"');
    expect(html).toContain("Acme Parking");
  });
});
