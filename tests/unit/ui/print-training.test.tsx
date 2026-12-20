import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { TrainingBanner } from "@/ui/shell/TrainingSwitch";

// A page made for paper prints without the bars around it, but a training printout must still say TRAINING, so it
// cannot pass for a real record (final review, 2026-12-07).
test("a printed page keeps the training banner", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  expect(css).toContain('[data-shell="app"]:has([data-print-page]) > :not(main, [data-training-banner])');
  const html = renderToStaticMarkup(<TrainingBanner roleLabel="Personnel" backToLive={() => Promise.resolve({ ok: true })} />);
  expect(html).toContain("data-training-banner");
});
