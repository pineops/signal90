import type { Page } from "@playwright/test";

/**
 * Tick boxes whose wrapping label has no text of its own, and groups of controls with no legend. A screen reader still
 * reads an aria-label, but checkers such as WAVE report an empty label and a fieldset without a legend as errors, so
 * the name goes inside the label (screen reader text where it is not shown) and each group gets a real legend.
 */
export async function controlsWithoutText(page: Page): Promise<string[]> {
  return page.evaluate(() => [
    ...[...document.querySelectorAll("label")]
      .filter((l) => l.querySelector("input[type=checkbox], input[type=radio]") && !(l.textContent ?? "").trim())
      .map((l) => `empty label: ${l.querySelector("input")?.getAttribute("aria-label") ?? l.outerHTML.slice(0, 80)}`),
    ...[...document.querySelectorAll("fieldset")]
      .filter((f) => !(f.querySelector(":scope > legend")?.textContent ?? "").trim())
      .map((f) => `fieldset without a legend: ${f.getAttribute("aria-label") ?? f.outerHTML.slice(0, 80)}`),
  ]);
}
