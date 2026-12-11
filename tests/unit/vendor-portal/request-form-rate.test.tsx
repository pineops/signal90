import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/vendor/_vendor/actions", () => ({ expandRequestDatesAction: vi.fn() }));

const { RequestForm } = await import("@/app/(app)/vendor/request/RequestForm");

/** The vendor is told plainly who sets the rate: a field when vendors may set it, a sentence when the agency does. */
describe("the hourly rate on the vendor's request form", () => {
  const form = (canSetRate: boolean) =>
    renderToStaticMarkup(
      <RequestForm
        locations={[]}
        contacts={[]}
        jobTypes={[{ id: "t-1", name: "Traffic" }]}
        positionTypes={[{ id: "p-1", name: "Deputy Sheriff" }]}
        defaultPositionTypeId="p-1"
        canSetRate={canSetRate}
        rules={[]}
        today="2035-01-01"
        weekStartsOn={0}
      />,
    );

  test("when the agency sets the rate, the form says so and has no rate field", () => {
    const html = form(false);
    expect(html).toContain("Your agency sets the hourly rate.");
    expect(html).not.toContain("Hourly rate</");
  });

  test("when vendors may set it, the field is there", () => {
    const html = form(true);
    expect(html).toContain("Hourly rate");
    expect(html).not.toContain("Your agency sets the hourly rate.");
  });
});
