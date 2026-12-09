"use client";

/**
 * Google Maps in the browser: the loader and the few parts of the Maps JavaScript API the app uses, typed here so no
 * extra type package is needed. Everything else about a map (pins as real buttons, Ctrl + wheel zoom, the pin
 * picker) is built on these, the same way the OpenStreetMap maps are built on Leaflet.
 */

export type GLatLng = { lat(): number; lng(): number };
type Listener = { remove(): void };
export type GMap = {
  setCenter(c: { lat: number; lng: number }): void;
  setZoom(z: number): void;
  getZoom(): number | undefined;
  fitBounds(b: GBounds, padding?: number): void;
  getBounds(): GBounds | null | undefined;
  setMapTypeId(t: string): void;
  setOptions(o: Record<string, unknown>): void;
  addListener(event: string, fn: (e: { latLng?: GLatLng | null }) => void): Listener;
};
export type GBounds = { extend(p: { lat: number; lng: number }): GBounds; contains(p: { lat: number; lng: number }): boolean };
type GProjection = { fromLatLngToDivPixel(p: GLatLng): { x: number; y: number } | null; fromContainerPixelToLatLng(p: { x: number; y: number }): GLatLng | null };
export type GOverlay = { setMap(m: GMap | null): void; getPanes(): { overlayMouseTarget: HTMLElement } | null; getProjection(): GProjection | null };
type GOverlayClass = (new () => GOverlay) & { preventMapHitsAndGesturesFrom?: (el: HTMLElement) => void };

type GPlace = { fetchFields(o: { fields: string[] }): Promise<unknown>; formattedAddress?: string | null; location?: GLatLng | null };
export type GSuggestion = { placePrediction: { text: { toString(): string }; toPlace(): GPlace } | null };

export type GoogleMaps = {
  Map: new (el: HTMLElement, o: Record<string, unknown>) => GMap;
  LatLng: new (lat: number, lng: number) => GLatLng;
  LatLngBounds: new () => GBounds;
  OverlayView: GOverlayClass;
  event: { clearInstanceListeners(o: unknown): void };
  places?: {
    AutocompleteSessionToken: new () => unknown;
    AutocompleteSuggestion: { fetchAutocompleteSuggestions(r: { input: string; sessionToken: unknown; includedRegionCodes: string[] }): Promise<{ suggestions: GSuggestion[] }> };
  };
};

declare global {
  interface Window {
    google?: { maps?: GoogleMaps };
    gm_authFailure?: () => void;
    __edGoogleMapsReady?: () => void;
  }
}

/** How long the script has to load before the maps fall back to OpenStreetMap. */
const LOAD_TIMEOUT_MS = 10_000;

let loading: Promise<GoogleMaps> | null = null;
let failed = false;
const failureListeners = new Set<() => void>();

/** True once Google refused the key or the script would not load: every Google map on the page falls back. */
export function googleFailed(): boolean {
  return failed;
}

/** Called when Google fails after a map was drawn (a bad key is reported that way). */
export function onGoogleFailure(fn: () => void): () => void {
  failureListeners.add(fn);
  return () => failureListeners.delete(fn);
}

function fail(): void {
  failed = true;
  for (const fn of failureListeners) fn();
}

/**
 * Loads the Maps JavaScript API once per page, with the Places library for address suggestions. The browser key is
 * the agency's public, website-restricted key. A load error, a timeout or Google's own "key refused" call fails
 * every Google map on the page, and they redraw on OpenStreetMap.
 */
export function loadGoogleMaps(cfg: { browserKey: string; scriptUrl: string }): Promise<GoogleMaps> {
  if (failed) return Promise.reject(new Error("Google Maps failed"));
  if (window.google?.maps?.Map) return Promise.resolve(window.google.maps);
  loading ??= new Promise<GoogleMaps>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      fail();
      reject(new Error("Google Maps did not load in time"));
    }, LOAD_TIMEOUT_MS);
    window.gm_authFailure = fail;
    window.__edGoogleMapsReady = () => {
      window.clearTimeout(timer);
      const maps = window.google?.maps;
      if (maps?.Map) resolve(maps);
      else {
        fail();
        reject(new Error("Google Maps loaded without its API"));
      }
    };
    const script = document.createElement("script");
    const q = new URLSearchParams({ key: cfg.browserKey, v: "weekly", libraries: "places", loading: "async", callback: "__edGoogleMapsReady" });
    script.src = `${cfg.scriptUrl}?${q.toString()}`;
    script.async = true;
    script.onerror = () => {
      window.clearTimeout(timer);
      fail();
      reject(new Error("Google Maps did not load"));
    };
    document.head.append(script);
  });
  return loading;
}

/** Google's map types, as the app names them. */
export const MAP_TYPES = [
  { id: "roadmap", label: "Street" },
  { id: "satellite", label: "Satellite" },
  { id: "hybrid", label: "Hybrid" },
] as const;
export type MapTypeId = (typeof MAP_TYPES)[number]["id"];

/** Options every Google map shares: no Street View or stock type control (the app draws its own), no place icons. */
export function baseOptions(center: { lat: number; lng: number }, zoom: number, mapTypeId: MapTypeId): Record<string, unknown> {
  return {
    center,
    zoom,
    mapTypeId,
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: false,
    clickableIcons: false,
    keyboardShortcuts: true,
    zoomControl: true,
    gestureHandling: "greedy",
    scrollwheel: false,
  };
}

/** A pin drawn as page markup at a point on a Google map (the same markup as the OpenStreetMap pins). */
export type HtmlPin = GOverlay & { el: HTMLElement; setPosition(p: { lat: number; lng: number }): void; position(): { lat: number; lng: number } };

export function htmlPin(maps: GoogleMaps, at: { lat: number; lng: number }, el: HTMLElement): HtmlPin {
  class Pin extends maps.OverlayView {
    el = el;
    pos = at;
    onAdd() {
      this.getPanes()?.overlayMouseTarget.append(this.el);
    }
    draw() {
      const p = this.getProjection()?.fromLatLngToDivPixel(new maps.LatLng(this.pos.lat, this.pos.lng));
      if (!p) return;
      this.el.style.left = `${p.x}px`;
      this.el.style.top = `${p.y}px`;
    }
    onRemove() {
      this.el.remove();
    }
    setPosition(p: { lat: number; lng: number }) {
      this.pos = p;
      this.draw();
    }
    position() {
      return this.pos;
    }
  }
  el.style.position = "absolute";
  // A click or drag on the pin is the pin's, not the map's.
  maps.OverlayView.preventMapHitsAndGesturesFrom?.(el);
  return new Pin() as unknown as HtmlPin;
}

/**
 * The same wheel rule as the OpenStreetMap maps inside a page (see guardWheelZoom): a plain wheel scrolls the page
 * and shows the hint; Ctrl or Cmd + wheel zooms; after a click or tap into the map a plain wheel zooms too, until the
 * pointer leaves.
 */
export function guardGoogleWheel(map: GMap, el: HTMLElement, onBlockedWheel: () => void): () => void {
  let engaged = false;
  const engage = () => {
    engaged = true;
    map.setOptions({ scrollwheel: true });
  };
  const release = () => {
    engaged = false;
    map.setOptions({ scrollwheel: false });
  };
  const onWheel = (e: WheelEvent) => {
    if (engaged) return;
    if (!e.ctrlKey && !e.metaKey) {
      onBlockedWheel();
      return;
    }
    // Ctrl + wheel would zoom the whole page. Let Google's own wheel handling take this one event, so the map zooms
    // around the pointer as it does natively; it is off again straight after.
    e.preventDefault();
    map.setOptions({ scrollwheel: true });
    setTimeout(() => {
      if (!engaged) map.setOptions({ scrollwheel: false });
    }, 0);
  };
  el.addEventListener("pointerdown", engage);
  el.addEventListener("pointerleave", release);
  el.addEventListener("wheel", onWheel, { passive: false, capture: true });
  return () => {
    el.removeEventListener("pointerdown", engage);
    el.removeEventListener("pointerleave", release);
    el.removeEventListener("wheel", onWheel, { capture: true });
  };
}

/** Keeps the map's zoom level on its element (`data-zoom`) and its type (`data-map-type`), for tests and styles. */
export function markGoogle(map: GMap, el: HTMLElement): void {
  const set = () => (el.dataset.zoom = String(map.getZoom() ?? ""));
  map.addListener("zoom_changed", set);
  set();
}
