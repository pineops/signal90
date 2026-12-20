import { describe, expect, test } from "vitest";
import { desktopSiteSuspected, layoutCookie, offersLayoutSwitch, parseLayout, viewportFor } from "@/ui/layout-mode";

describe("layout on this device", () => {
  test("only desktop is a stored choice", () => {
    expect(parseLayout("desktop")).toBe("desktop");
    expect(parseLayout("phone")).toBeNull();
    expect(parseLayout(undefined)).toBeNull();
  });

  test("the cookie stores desktop for a year and clears for automatic", () => {
    expect(layoutCookie("desktop")).toBe("ed-layout=desktop; Path=/; Max-Age=31536000; SameSite=Lax");
    expect(layoutCookie(null)).toBe("ed-layout=; Path=/; Max-Age=0; SameSite=Lax");
  });

  test("desktop lays the page out 1280 wide, automatic at the device width", () => {
    // initialScale is set to undefined, not left out: Next keeps its default of 1 for a key that is missing, and a
    // phone would then open the desktop page zoomed in instead of fitting it to the screen.
    expect(viewportFor("desktop")).toStrictEqual({ width: 1280, initialScale: undefined });
    expect(viewportFor(null)).toEqual({ width: "device-width", initialScale: 1 });
  });

  test("the switch is offered on touch screens narrower than a laptop", () => {
    expect(offersLayoutSwitch({ coarse: true, screenWidth: 412 })).toBe(true);
    expect(offersLayoutSwitch({ coarse: false, screenWidth: 412 })).toBe(false);
    expect(offersLayoutSwitch({ coarse: true, screenWidth: 1280 })).toBe(false);
  });

  test("a phone laid out at desktop width without choosing it suggests the browser's desktop site setting", () => {
    expect(desktopSiteSuspected({ coarse: true, screenWidth: 412, innerWidth: 980, layout: null })).toBe(true);
    expect(desktopSiteSuspected({ coarse: true, screenWidth: 412, innerWidth: 980, layout: "desktop" })).toBe(false);
    expect(desktopSiteSuspected({ coarse: true, screenWidth: 412, innerWidth: 412, layout: null })).toBe(false);
    expect(desktopSiteSuspected({ coarse: false, screenWidth: 412, innerWidth: 980, layout: null })).toBe(false);
  });
});
