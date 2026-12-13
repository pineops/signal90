import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CAL_STATUSES, type CalEntry } from "@/domain/calendar/calendar";
import { SHAPE, StatusShape } from "@/ui/components/StatusShape";
import { CompactEntry, Legend } from "@/app/(app)/calendar/entries";

const entry = (over: Partial<CalEntry> = {}): CalEntry => ({
  id: "j1",
  number: 181,
  title: "Dune Rd paving",
  vendorId: "v1",
  vendorName: "Coastal Paving",
  locationName: null,
  address: null,
  lat: null,
  lng: null,
  typeId: "t1",
  startAt: new Date("2026-12-14T13:00:00Z"),
  endAt: new Date("2026-12-14T19:00:00Z"),
  state: "open",
  status: "open",
  held: false,
  confidential: false,
  mine: false,
  myStatus: null,
  needed: 2,
  filled: 0,
  seriesId: null,
  pay: { totalCents: 0, rateCents: 0, maxTotalCents: 0, maxRateCents: 0 },
  ...over,
} as CalEntry);

test("every calendar status has its own shape, drawn in the text colour and hidden from screen readers", () => {
  expect(new Set(CAL_STATUSES.map((s) => SHAPE[s])).size).toBe(CAL_STATUSES.length);
  expect(SHAPE).toMatchObject({ open: "ring", filled: "dot", not_released: "lock", past: "dash", requested: "mail", canceled: "cross" });
  for (const s of CAL_STATUSES) {
    const svg = renderToStaticMarkup(<StatusShape status={s} />);
    expect(svg, s).toContain(`data-shape="${SHAPE[s]}"`);
    expect(svg, s).toContain('aria-hidden="true"');
    expect(svg, s).toContain("currentColor");
  }
});

test("a month entry shows its status shape before the time", () => {
  const html = renderToStaticMarkup(<CompactEntry e={entry({ status: "filled" })} />);
  expect(html).toContain('data-shape="dot"');
  expect(html.indexOf('data-shape="dot"')).toBeLessThan(html.indexOf("Coastal Paving"));
});

test("the key is called Key and shows each status's shape", () => {
  const html = renderToStaticMarkup(<Legend staff />);
  expect(html).toContain('aria-label="Key"');
  for (const s of CAL_STATUSES) expect(html, s).toContain(`data-shape="${SHAPE[s]}"`);
  expect(renderToStaticMarkup(<Legend staff={false} />)).not.toContain('data-shape="mail"');
});

test("a month entry's spoken name starts with the short time it shows, so voice control can say it (WCAG 2.5.3)", () => {
  // 13:00 UTC is 7:00 AM agency time.
  const html = renderToStaticMarkup(<CompactEntry e={entry()} />);
  const time = /<span[^>]*data-short-time[^>]*>([^<]*)<\/span>/.exec(html);
  expect(time?.[1]).toBe("7:00a");
  expect(time?.[0]).not.toContain("aria-hidden");
  expect(html).not.toContain("7:00 AM");
});
