/**
 * The layout a phone or tablet shows: Automatic (fits the screen) or Desktop (the full layout, zoomed out). Saved in a
 * cookie on the device only, so the server sends the right page width from the first load.
 */
export const LAYOUT_COOKIE = "ed-layout";
export const DESKTOP_WIDTH = 1280;
export type LayoutMode = "desktop" | null;

const ONE_YEAR_S = 31_536_000;

export function parseLayout(value: string | null | undefined): LayoutMode {
  return value === "desktop" ? "desktop" : null;
}

/** The document.cookie assignment that stores (or clears) the choice. */
export function layoutCookie(mode: LayoutMode): string {
  return mode ? `${LAYOUT_COOKIE}=${mode}; Path=/; Max-Age=${ONE_YEAR_S}; SameSite=Lax` : `${LAYOUT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
}

/**
 * The page width: desktop lets the phone zoom out to show it all, automatic follows the device. Desktop sets
 * initialScale to undefined rather than leaving it out, since Next keeps its default scale of 1 for a missing key.
 */
export function viewportFor(mode: LayoutMode): { width: "device-width" | number; initialScale: number | undefined } {
  return mode === "desktop" ? { width: DESKTOP_WIDTH, initialScale: undefined } : { width: "device-width", initialScale: 1 };
}

/** Phones and tablets: a touch screen narrower than a laptop. */
export function offersLayoutSwitch(d: { coarse: boolean; screenWidth: number }): boolean {
  return d.coarse && d.screenWidth < 1024;
}

/**
 * A phone laid out at desktop width that did not choose it: the browser's own desktop site setting is on, which the
 * app cannot override, so the app points to it.
 */
export function desktopSiteSuspected(d: { coarse: boolean; screenWidth: number; innerWidth: number; layout: LayoutMode }): boolean {
  return d.coarse && d.screenWidth < 768 && d.innerWidth >= 900 && d.layout === null;
}
