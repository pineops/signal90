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

/**
 * What sticks out of the viewport sideways: [] when main fits, else the innermost elements past the right edge (outside
 * scroll regions, which may scroll), so a failure names the culprit.
 */
const overflow = (page: Page) =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth + 1;
    const main = document.querySelector("main");
    if (!main || main.scrollWidth <= width) return [];
    const scrolls = (el: Element) => ["auto", "scroll"].includes(getComputedStyle(el).overflowX);
    function* ancestors(el: Element) {
      for (let p = el.parentElement; p && p !== main; p = p.parentElement) yield p;
    }
    // An absolutely placed element (such as screen reader text) escapes a scroll region that is not its containing block.
    const escapes = (el: Element) => ["absolute", "fixed"].includes(getComputedStyle(el).position);
    const pastEdge = (edge: number) => {
      const past = [...main.querySelectorAll("*")].filter((el) => el.getBoundingClientRect().right > edge && (escapes(el) || ![...ancestors(el)].some(scrolls)));
      const innermost = past.filter((el) => !past.some((o) => o !== el && el.contains(o)));
      return innermost.slice(0, 5).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)} "${(el.textContent ?? "").trim().slice(0, 30)}" right ${Math.round(el.getBoundingClientRect().right)}`);
    };
    // Text that spills out of a box too narrow for it, which no element's own box shows. Clipped text (screen reader text) never shows.
    const clips = (el: Element) => ["auto", "scroll", "hidden", "clip"].includes(getComputedStyle(el).overflowX);
    const textPast = (edge: number) => {
      const out: string[] = [];
      const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n && out.length < 5; n = walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(n);
        const right = range.getBoundingClientRect().right;
        const parent = n.parentElement;
        if (parent && right > edge && ![parent, ...ancestors(parent)].some(clips)) {
          out.push(`text in ${parent.tagName.toLowerCase()}.${String(parent.className).slice(0, 60)} "${(n.textContent ?? "").trim().slice(0, 30)}" right ${Math.round(right)}`);
        }
      }
      return out;
    };
    const named = [...pastEdge(width), ...textPast(width)];
    if (named.length) return named;
    // Nothing passes the screen edge, so something reaches into main's own padding: name what passes its content edge.
    const contentEdge = main.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(main).paddingRight) + 1;
    return [`main is ${main.scrollWidth} px wide`, ...pastEdge(contentEdge), ...textPast(contentEdge)];
  });
/** True when main fits the viewport sideways, else what sticks out (see overflow). */
export const fits = async (page: Page) => {
  const out = await overflow(page);
  return out.length === 0 || out;
};
