import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import { DEFAULT_SETTINGS } from "@/domain/settings/defaults";
import { attributionHtml } from "@/ui/components/map-attribution";

/** What a browser shows for the escaped HTML: numeric entities back to their characters. */
const shown = (html: string) => html.replaceAll(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)));

describe("the map attribution", () => {
  test("markup in the saved attribution is shown as text, never run", () => {
    const planted = `<img src=x onerror="alert('x')"> & <script>alert(1)</script>`;
    const html = attributionHtml(planted);
    expect(html).not.toMatch(/[<>"']/);
    expect(shown(html)).toBe(planted);
  });

  test("the usual credit is unchanged", () => {
    expect(attributionHtml(DEFAULT_SETTINGS.mapAttribution)).toBe(DEFAULT_SETTINGS.mapAttribution);
  });

  test("both Leaflet maps pass the attribution through the escape", async () => {
    for (const file of ["src/ui/components/PinPicker.tsx", "src/app/(app)/_personnel/LeafletMap.tsx"]) {
      const src = await readFile(file, "utf8");
      const layers = src.match(/L\.tileLayer\([^)]*\)/g) ?? [];
      expect(layers, file).toHaveLength(1);
      expect(layers[0], file).toMatch(/attribution: attributionHtml\(/);
    }
  });
});
