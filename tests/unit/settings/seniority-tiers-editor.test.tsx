import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SeniorityTiersEditor } from "@/app/(app)/admin/_admin/SeniorityTiersEditor";

const render = (value: string[], releaseTime: string) =>
  renderToStaticMarkup(<SeniorityTiersEditor label="Ranges" value={value} error={undefined} rowErrors={{}} onChange={() => {}} releaseTime={releaseTime} />);

test("the Release page shows when each range opens at the release time entered", () => {
  const html = render(["0|0", "4|10", "10|30"], "16:00");
  expect(html).toContain('aria-label="When each range opens"');
  expect(html).toContain("4 to 9 years open at 3:50 PM");
  expect(html).toContain("10 years and up open at 3:30 PM");
});

test("no preview while a range is half typed", () => {
  expect(render(["0|0", "|10"], "16:00")).not.toContain("When each range opens");
});
